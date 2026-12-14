import { parents, visible } from "../../domain/tree.ts";
import {
  layoutAtom,
  activeAtom,
  composerAtom,
  editingAtom,
  focusAtom,
  keyboardAtom,
  selectedAtom,
  treeAtom,
} from "../state/atoms.ts";
import type { Store } from "../state/store.ts";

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
export function bindKeys({ registry, actions }: Store) {
  function keys(e: KeyboardEvent) {
    if (e.defaultPrevented || e.isComposing) return;
    const mod = e.metaKey || e.ctrlKey;
    const tree = registry.get(treeAtom);
    const focus = registry.get(focusAtom);
    const active = registry.get(activeAtom);
    const busy = registry.get(composerAtom) || registry.get(editingAtom);
    // A focused button or link owns the keys that press it or leave it.
    const control = (e.target as HTMLElement)?.closest("a[href],button");
    if (
      control &&
      ["Enter", " ", "Tab"].includes(e.key) &&
      (!mod || control.matches("a"))
    )
      return;
    if (
      (e.target as HTMLElement)?.closest(
        ".crumbs,.reading-map,.side,dialog,select,summary,.status,.play-actions,.prompt-bubble,.snapshot,.ask-options,.ask-menu,.respond"
      )
    )
      return;
    if (e.key === "Escape") {
      if (busy) actions.cancel();
      else if (registry.get(selectedAtom).length) actions.clearSelection();
      else {
        const p = parents(tree).get(focus);
        if (p) actions.zoom(p);
      }
      return;
    }
    if (
      (e.target as HTMLElement)?.closest(".section-nav") ||
      busy ||
      (e.target as HTMLElement)?.closest(
        "textarea,input,select,[contenteditable=true]"
      )
    )
      return;
    if (mod && e.key !== "Enter" && e.key !== " ") return;
    const single = registry.get(layoutAtom) === "Focus";
    const list = visible(tree, focus, false, single),
      i = list.indexOf(active),
      b = tree.blocks[active];
    if (!b) return;
    if (!commands.has(e.key)) return;
    // A compact prompt shows only its bubble. Open it before a key can act on it.
    const step = (e.key === "ArrowUp" || e.key === "ArrowDown") && !e.altKey;
    if (
      !step &&
      document.querySelector(
        `.compact-prompt[data-block="${CSS.escape(active)}"]`
      )
    ) {
      e.preventDefault();
      registry.set(keyboardAtom, true);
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
        else actions.cursor(list[i + (up ? -1 : 1)] || active);
        break;
      }
      case "ArrowLeft":
        if (active !== focus && b.children.length && !b.collapsed)
          actions.toggle(active);
        else if (active !== focus) actions.cursor(parents(tree).get(active)!);
        else {
          const p = parents(tree).get(active);
          if (p) actions.zoom(p);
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
        else actions.add(active, e.shiftKey);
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
        actions.remove(active);
        break;
    }
    registry.set(keyboardAtom, true);
    e.preventDefault();
  }
  window.addEventListener("keydown", keys);
  return () => window.removeEventListener("keydown", keys);
}
