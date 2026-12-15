import { Component, Mount } from "@effect/ui";
import { Effect, Schema } from "effect";

import { editorText } from "../../domain/markdown.ts";
import type { Store } from "../state/store.ts";
import {
  bufferInput,
  placeInput,
  prepareInput,
} from "./forms/selectionInput.ts";
import { sourceRange } from "./sourceRange.ts";

export const Drafts = Schema.Array(
  Schema.Struct({
    id: Schema.String,
    source: Schema.String,
    text: Schema.String,

    unmatched: Schema.optional(Schema.String),
  })
);
export type Drafts = typeof Drafts.Type;

// Native dialogs focus the first field. Keep typing where the replacement
// began, even when there is unselected Markdown on both sides of the caret.
export const ReviewCaret = Mount.make(
  "ReviewCaret",
  {},
  (node: HTMLTextAreaElement) =>
    Effect.sync(() => {
      placeInput(node, null);
      return Component.noop;
    })
);

const prose = (node: Node) =>
  (node instanceof Element ? node : node.parentElement)?.closest(".text");

// Only map Markdown on an edit gesture. A drag, copy or Ask stays entirely
// in rendered text, including when it spans thousands of characters.
export function directEdit(
  page: HTMLElement,
  store: Store,
  review: (drafts: Drafts) => void,
  selectedBlocks: () => string[]
) {
  const open = (clicked?: Element, input?: string) => {
    const selection = getSelection();
    const range = selection?.rangeCount ? selection.getRangeAt(0) : undefined;
    if (input !== undefined && range) {
      const ids = selectedBlocks();
      if (ids.length && input === "") {
        selection?.removeAllRanges();
        store.actions.removeBlocks(ids);
        return true;
      }
      if (ids.length) {
        const { blocks } = store.view();
        if (ids.some((id) => !blocks[id] || blocks[id].state === "running"))
          return true;
        selection?.removeAllRanges();
        const source = editorText(blocks[ids[0]]);
        prepareInput(page, {
          id: ids[0],
          source,
          start: 0,
          end: source.length,
          input,
        });
        store.actions.replaceSelection(ids);
        return true;
      }
    }
    const first = clicked ?? (range && prose(range.startContainer));
    const last = clicked ?? (range && prose(range.endContainer));
    if (!first || !last || !page.contains(first) || !page.contains(last))
      return false;
    const { blocks } = store.view();
    const texts =
      first === last
        ? [first]
        : [...page.querySelectorAll(".text")].filter((el) =>
            range?.intersectsNode(el)
          );
    const parts = [];
    for (const text of texts) {
      const owner = text.closest<HTMLElement>("[data-block],[data-focus]");
      const id = owner?.dataset.block ?? owner?.dataset.focus;
      if (!id || !blocks[id] || blocks[id].state === "running") return false;
      const source = editorText(blocks[id]);
      const section = range?.cloneRange();
      if (section && first !== last) {
        if (text !== first) section.setStart(text, 0);
        if (text !== last) section.setEnd(text, text.childNodes.length);
      }
      const span =
        section &&
        sourceRange(
          text,
          source,
          section,
          input === "" || (input !== undefined && text !== first)
        );
      parts.push({ id, source, span });
    }
    if (!parts.length) return false;
    selection?.removeAllRanges();
    if (first === last && (parts[0].span || input === undefined)) {
      const { id, source, span } = parts[0];
      const start = () => {
        if (
          !page.isConnected ||
          !page.contains(first) ||
          !store.view().blocks[id]
        )
          return;
        if (span) prepareInput(page, { id, source, ...span, input });
        store.actions.edit(id);
      };
      // A blur reaches the store via the Editor stream. Replacing that
      // component before it reports the commit would discard its draft.
      const previous = store.view().editing;
      if (previous && previous !== id) {
        const stop = store.subscribe(() => {
          const { editing } = store.view();
          if (editing === previous) return;
          stop();
          if (!editing) queueMicrotask(start);
        });
        page.querySelector<HTMLTextAreaElement>("textarea.edit")?.blur();
        requestAnimationFrame(() => requestAnimationFrame(stop));
      } else start();
    } else {
      // Never distribute a replacement over an ambiguous Markdown boundary.
      // Review every affected block together before making one store change.
      const replace = input !== undefined && parts.every((part) => part.span);
      const drafts = parts.map(({ id, source, span }, i) => ({
        id,
        source,
        unmatched: i === 0 && !replace ? input : undefined,

        text:
          replace && span
            ? source.slice(0, span.start) +
              (i === 0 ? input : "") +
              source.slice(span.end)
            : source,
      }));
      if (input !== undefined) {
        const at = (replace ? parts[0].span!.start : 0) + input.length;
        prepareInput(page, {
          id: null,
          source: drafts[0].unmatched ?? drafts[0].text,
          start: at,
          end: at,
        });
      }
      review(drafts);
    }
    return true;
  };
  const replace = (e: Event, input: string) => {
    if (
      e.defaultPrevented ||
      !(e.target instanceof Element) ||
      e.target.closest(
        "textarea,input,select,button,dialog,[contenteditable=true]"
      )
    )
      return;
    if (
      bufferInput(page, input) ||
      (getSelection()?.isCollapsed === false && open(undefined, input))
    )
      e.preventDefault();
  };
  return {
    click: (e: MouseEvent) => {
      if (!(e.target instanceof Element)) return false;
      if (
        e.metaKey ||
        e.ctrlKey ||
        e.shiftKey ||
        e.altKey ||
        e.target.closest(
          "a,button,details,.playground,iframe,textarea,input,select,label"
        ) ||
        getSelection()?.isCollapsed === false
      )
        return false;
      const text = prose(e.target);
      return !!text && open(text);
    },
    key: (e: KeyboardEvent) => {
      if (e.isComposing || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "Backspace" || e.key === "Delete") replace(e, "");
      else if (/^.$/u.test(e.key)) replace(e, e.key);
    },
    paste: (e: ClipboardEvent) => {
      const input = e.clipboardData?.getData("text/plain");
      if (input) replace(e, input);
    },
  };
}
