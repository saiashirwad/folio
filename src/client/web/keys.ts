import { editorText } from "../../domain/markdown.ts";
import type { Store } from "../state/store.ts";
import { prepareInput } from "./forms/selectionInput.ts";
import { blockRow } from "./helpers.ts";

// The keys that act on the block under the cursor.
const commands = new Set([
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "Enter",
  "Tab",
  " ",
  "a",
  "e",
  "Delete",
  "Backspace",
]);

// Outline shortcuts. Returns the unsubscribe.
export function bindKeys(store: Store) {
  const { actions, history } = store;
  // Once native undo reaches the saved text, the next undo belongs to
  // the outline. Keep the draft for redo if that unmounts the textarea.
  const typed = new WeakMap<HTMLTextAreaElement, string>();
  function input(e: Event) {
    const field = e.target;
    if (!(field instanceof HTMLTextAreaElement) || !field.matches(".edit"))
      return;
    const undo = e instanceof InputEvent && e.inputType === "historyUndo";
    if (!undo) {
      typed.set(field, field.value);
      history.draft = undefined;
    }
  }
  function keys(e: KeyboardEvent) {
    if (e.defaultPrevented || e.isComposing || !(e.target instanceof Element))
      return;
    const mod = e.metaKey || e.ctrlKey;
    const tree = store.view();
    const { focus, active, parent } = tree;
    const busy = tree.composer || tree.editing;
    // Leave selection, composition and movement within a multiline draft
    // to the textarea. At its boundaries, keep editing in outline order.
    if (
      tree.editing &&
      e.target instanceof HTMLTextAreaElement &&
      e.target.matches(".edit") &&
      !mod &&
      !e.altKey &&
      !e.shiftKey &&
      (e.key === "ArrowUp" || e.key === "ArrowDown")
    ) {
      const { value, selectionStart, selectionEnd } = e.target;
      const up = e.key === "ArrowUp";
      if (
        selectionStart !== selectionEnd ||
        (up
          ? value.slice(0, selectionStart)
          : value.slice(selectionEnd)
        ).includes("\n")
      )
        return;
      e.preventDefault();
      actions.step(up, value);
      return;
    }
    // A focused button or link owns the keys that press it or leave it.
    const control = e.target.closest("a[href],button");
    if (
      control &&
      ["Enter", " ", "Tab"].includes(e.key) &&
      (!mod || control.matches("a"))
    )
      return;
    if (
      e.target.closest(
        ".crumbs,.reading-map,.side,dialog,select,summary,.status,.play-actions,.prompt-bubble,.snapshot,.ask-options,.ask-menu,.respond"
      )
    )
      return;
    const key = e.key.toLowerCase();
    if (mod && !e.altKey && (key === "z" || (key === "y" && !e.shiftKey))) {
      if (
        tree.composer ||
        e.target.closest("input,select,[contenteditable=true]")
      )
        return;
      const redo = e.shiftKey || key === "y";
      if (tree.editing || e.target instanceof HTMLTextAreaElement) {
        const field = e.target;
        if (
          !tree.editing ||
          !(field instanceof HTMLTextAreaElement) ||
          !field.matches(".edit") ||
          field.value !== editorText(tree.blocks[tree.editing])
        )
          return;
        const text = typed.get(field);
        if (text !== undefined) {
          if (redo || !history.past.length || text === field.value) return;
          history.draft = { id: tree.editing, source: field.value, text };
        }
      }
      e.preventDefault();
      if (redo && !history.future.length && history.draft) {
        const { id, source, text } = history.draft;
        history.draft = undefined;
        const block = tree.blocks[id];
        if (
          block &&
          !block.state &&
          editorText(block) === source &&
          blockRow(id)
        ) {
          prepareInput(document.documentElement, {
            id,
            source,
            start: 0,
            end: source.length,
            input: text,
          });
          actions.edit(id);
        }
        return;
      }
      if (redo) actions.redo();
      else actions.undo();
      return;
    }
    // A text selection owns navigation and editing keys until dismissed.
    if (!busy && !control) {
      const selection = document.getSelection();
      if (selection && !selection.isCollapsed) {
        if (e.key === "Escape") {
          selection.removeAllRanges();
          e.preventDefault();
        }
        return;
      }
    }
    if (e.key === "Escape") {
      if (busy) actions.cancel();
      else if (tree.selected.length) actions.clearSelection();
      else {
        const p = parent.get(focus);
        if (p) actions.zoom(p);
      }
      return;
    }
    if (
      e.target.closest(".section-nav") ||
      busy ||
      e.target.closest("textarea,input,select,[contenteditable=true]")
    )
      return;
    if (mod && e.key !== "Enter" && e.key !== " ") return;
    const single = tree.layout === "Focus";
    const b = tree.blocks[active];
    if (!b || !commands.has(e.key)) return;
    // A compact prompt shows only its bubble. Open it before a key can act on it.
    const step = (e.key === "ArrowUp" || e.key === "ArrowDown") && !e.altKey;
    if (!step && blockRow(active)?.classList.contains("compact-prompt")) {
      e.preventDefault();
      actions.keyboard(true);
      return;
    }
    if (
      single &&
      active !== focus &&
      b.kind === "question" &&
      ["ArrowRight", "Enter", " "].includes(e.key) &&
      !mod
    ) {
      e.preventDefault();
      actions.zoom(active);
      return;
    }
    switch (e.key) {
      case "ArrowUp":
      case "ArrowDown": {
        const up = e.key === "ArrowUp";
        if (e.altKey) actions.move(active, up ? "up" : "down");
        else actions.step(up);
        break;
      }
      case "ArrowLeft":
        if (active !== focus && b.children.length && !b.collapsed)
          actions.toggle(active);
        else {
          const p = parent.get(active);
          if (p) {
            if (active === focus) actions.zoom(p);
            else actions.cursor(p);
          }
        }
        break;
      case "ArrowRight": {
        const child = b.children.find((k) => tree.blocks[k]);
        if (b.collapsed && active !== focus) actions.toggle(active);
        else if (child) actions.cursor(child);
        break;
      }
      case "Enter":
        if (mod && !e.shiftKey) actions.zoom(active);
        else actions.add(active, e.shiftKey ? "first" : "sibling");
        break;
      case "Tab":
        actions.move(active, e.shiftKey ? "out" : "in");
        break;
      case " ":
        if (mod || e.shiftKey) actions.select(active);
        else actions.toggle(active);
        break;
      case "a":
        actions.ask(active);
        break;
      case "e":
        actions.edit(active);
        break;
      case "Delete":
      case "Backspace":
        if (tree.selected.length) actions.removeBlocks(tree.selected);
        else actions.remove(active);
        break;
    }
    actions.keyboard(true);
    e.preventDefault();
  }
  window.addEventListener("keydown", keys);
  window.addEventListener("input", input, true);
  return () => {
    window.removeEventListener("keydown", keys);
    window.removeEventListener("input", input, true);
  };
}
