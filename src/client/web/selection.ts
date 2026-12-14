import { Mount } from "@effect/ui";
import { Effect, Queue, Schema, Stream } from "effect";

import { Folio } from "./folio.ts";
import { control } from "./helpers.ts";

// A passage belongs to its first block in reading order, in either drag direction.
export const Pick = Schema.Struct({
  id: Schema.String,
  quote: Schema.String,
  multiple: Schema.Boolean,
  offset: Schema.optional(Schema.Finite),
  x: Schema.Finite,
  y: Schema.Finite,
});
export type Pick = typeof Pick.Type;

const closest = (node: Node, selector: string) =>
  (node instanceof Element ? node : node.parentElement)?.closest(selector);

function blockId(text: Element) {
  const owner = text.closest<HTMLElement>("[data-block],[data-focus]");
  return owner?.dataset.block || owner?.dataset.focus;
}

// Read only the selected prose. Cloning a range spanning rows would also
// clone their tools, images and playground frames.
function passage(range: Range, first: Element, last: Element) {
  let value = "";
  function append(node: Node) {
    if (!range.intersectsNode(node)) return;
    if (node instanceof Text) {
      value += node.data.slice(
        node === range.startContainer ? range.startOffset : 0,
        node === range.endContainer ? range.endOffset : undefined
      );
      return;
    }
    if (
      !(node instanceof Element) ||
      node.matches("button,.playground,iframe,.blank")
    )
      return;
    if (node.matches(".katex")) {
      // KaTeX exposes both MathML and visual glyphs. Quote one complete formula.
      value += node.querySelector("annotation")?.textContent ?? "";
      return;
    }
    if (node.matches("br")) {
      value += "\n";
      return;
    }
    for (const child of node.childNodes) append(child);
    if (node.matches("p,li,pre,tr,h1,h2,h3,h4,h5,h6") && !value.endsWith("\n"))
      value += "\n";
    if (node.matches("td,th") && node.nextElementSibling) value += "\t";
  }

  // Start at the first selected row, even in a very long article.
  const walker = document.createTreeWalker(
    range.commonAncestorContainer,
    NodeFilter.SHOW_ELEMENT
  );
  walker.currentNode = first;
  const parts: string[] = [];
  do {
    const text = walker.currentNode;
    if (!(text instanceof Element) || !text.matches(".text")) continue;
    value = "";
    append(text);
    if (value.trim()) parts.push(value.trimEnd());
    if (text === last) break;
  } while (walker.nextNode());
  return parts.join("\n\n");
}

function readPick(page: HTMLElement): Pick | null {
  const s = getSelection();
  if (!s || s.isCollapsed || !s.rangeCount) return null;
  const range = s.getRangeAt(0);
  if (!page.contains(range.commonAncestorContainer)) return null;
  const first = closest(range.startContainer, ".text");
  const last = closest(range.endContainer, ".text");
  if (!first || !last) return null;
  const id = blockId(first);
  if (!id) return null;
  const multiple = first !== last;
  const raw =
    multiple || first.querySelector(".katex")
      ? passage(range, first, last)
      : s.toString();
  const quote = raw.trim();
  if (!quote) return null;
  let offset: number | undefined;
  if (!multiple) {
    const before = range.cloneRange();
    before.selectNodeContents(first);
    before.setEnd(range.startContainer, range.startOffset);
    offset = before.toString().length + (raw.length - raw.trimStart().length);
  }
  // Keep the menu by the moving end even for selections taller than the screen.
  const caret = range.cloneRange();
  caret.collapse(
    s.focusNode === range.startContainer && s.focusOffset === range.startOffset
  );
  const r = caret.getBoundingClientRect();
  const edge = r.height ? r : range.getBoundingClientRect();
  return {
    id,
    quote,
    multiple,
    offset,
    x: Math.min(Math.max(edge.left + edge.width / 2, 122), innerWidth - 122),
    y: Math.min(
      innerHeight,
      Math.max(46, edge.top < 48 ? edge.bottom + 42 : edge.top)
    ),
  };
}

// The reader's listeners, for as long as it is mounted. A handler on each row
// could not tell a press on the row from one on a control inside it, and the
// text selection belongs to the document. Presses go straight to the store, so
// a key pressed right after a click finds the click applied. Reports the
// selected passage.
export const TrackReader = Mount.makeStream(
  "TrackReader",
  {},
  (node: HTMLElement) =>
    Stream.callback<Pick | null, never, Folio>(
      Effect.fnUntraced(function* (queue) {
        const store = yield* Folio;
        const { actions } = store;
        const modified = (e: MouseEvent) =>
          e.metaKey || e.ctrlKey || e.shiftKey;
        const row = (e: Event) =>
          e.target instanceof Element
            ? e.target.closest<HTMLElement>(".row[data-block]")
            : null;
        const listen = <K extends keyof DocumentEventMap>(
          target: HTMLElement | Document | Window,
          type: K,
          handler: (e: DocumentEventMap[K]) => void,
          capture = false
        ) =>
          Effect.acquireRelease(
            Effect.sync(() =>
              target.addEventListener(type, handler as EventListener, capture)
            ),
            () =>
              Effect.sync(() =>
                target.removeEventListener(
                  type,
                  handler as EventListener,
                  capture
                )
              )
          );
        yield* listen(node, "click", (e) => {
          const id = row(e)?.dataset.block;
          if (!id || control(e.target)) return;
          if (!modified(e) && getSelection()?.isCollapsed === false) return;
          if (modified(e)) actions.select(id);
          else if (store.view().active !== id) actions.activate(id);
        });
        yield* listen(node, "dblclick", (e) => {
          const target = e.target;
          if (!(target instanceof Element) || control(target)) return;
          const head = target.closest<HTMLElement>(".head[data-focus]");
          const id =
            head?.dataset.focus ??
            (row(e)?.dataset.kind === "answer"
              ? undefined
              : row(e)?.dataset.block);
          if (id) actions.edit(id);
        });
        let shown = false;
        const pick = (next: Pick | null) => {
          if (!next && !shown) return;
          shown = !!next;
          Queue.offerUnsafe(queue, next);
        };
        // Leave native dragging entirely to the browser. Measuring a range and
        // moving the menu on every selectionchange can intercept an upward drag.
        let frame = 0;
        const hide = () => {
          cancelAnimationFrame(frame);
          frame = 0;
          pick(null);
        };
        const refresh = () => {
          if (frame || node.hasAttribute("data-selecting")) return;
          frame = requestAnimationFrame(() => {
            frame = 0;
            pick(readPick(node));
          });
        };
        const release = () => {
          if (!node.hasAttribute("data-selecting")) return;
          node.removeAttribute("data-selecting");
          refresh();
        };
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            cancelAnimationFrame(frame);
            node.removeAttribute("data-selecting");
          })
        );
        yield* listen(node, "mousedown", (e) => {
          if (e.button !== 0 || control(e.target)) return;
          if (row(e) && modified(e)) {
            e.preventDefault();
            return;
          }
          hide();
          node.setAttribute("data-selecting", "");
        });
        yield* listen(window, "mouseup", release, true);
        yield* listen(window, "blur", release);
        yield* listen(window, "dragend", release);
        yield* listen(document, "selectionchange", refresh);
        yield* listen(window, "scroll", hide, true);
      })
    )
);
