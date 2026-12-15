import { Mount } from "@effect/ui";
import { Effect, Queue, Schema, Stream } from "effect";

import { directEdit, type Drafts } from "./directEdit.ts";
import { Folio } from "./folio.ts";
import { cancelInput } from "./forms/selectionInput.ts";
import { blockRow, control } from "./helpers.ts";

// A passage belongs to its first block in reading order, in either drag direction.
export const Pick = Schema.Struct({
  id: Schema.String,
  quote: Schema.String,
  rows: Schema.optional(Schema.Array(Schema.String)),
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
    if (text.closest(".compact-prompt")) continue;
    value = "";
    append(text);
    if (value.trim()) parts.push(value.trimEnd());
    if (text === last) break;
  } while (walker.nextNode());
  return parts.join("\n\n");
}

function readPick(page: HTMLElement, rows: HTMLElement[]): Pick | null {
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
  let x: number;
  let y: number;
  if (multiple) {
    // Snap to the outer edge so the menu leaves short neighbouring notes
    // readable. Prefer above, then below, even for a backwards drag.
    const firstRow = first.closest(".row") ?? first;
    const lastRow = last.closest(".row") ?? last;
    const top = firstRow.getBoundingClientRect();
    const bottom = lastRow.getBoundingClientRect();
    x = top.right - 46;
    y =
      top.top >= 50
        ? top.top
        : bottom.bottom < innerHeight - 48
          ? bottom.bottom + 45
          : 50;
  } else {
    const caret = range.cloneRange();
    caret.collapse(
      s.focusNode === range.startContainer &&
        s.focusOffset === range.startOffset
    );
    const r = caret.getBoundingClientRect();
    const edge = r.height ? r : range.getBoundingClientRect();
    x = edge.left + edge.width / 2;
    y = edge.top < 48 ? edge.bottom + 42 : edge.top;
  }
  return {
    id,
    quote,
    rows: multiple ? rows.map((row) => row.dataset.block!) : undefined,
    offset,
    x: Math.min(Math.max(x, 54), innerWidth - 54),
    y: Math.min(innerHeight, Math.max(46, y)),
  };
}

// Keep a native range for copy and Ask. Only a drag crossing rows snaps
// to whole blocks. A single paragraph keeps character-level selection.
function selectedRows(page: HTMLElement, snap: boolean) {
  const selection = getSelection();
  if (!selection?.rangeCount || selection.isCollapsed) return [];
  const range = selection.getRangeAt(0);
  const first = closest(range.startContainer, ".row[data-block]");
  const last = closest(range.endContainer, ".row[data-block]");
  if (
    !first ||
    !last ||
    first === last ||
    !page.contains(first) ||
    !page.contains(last)
  )
    return [];
  // Partial keyboard ranges must never authorize a whole-row rewrite or deletion.
  if (
    !snap &&
    (range.startContainer !== first.querySelector(".text") ||
      range.endContainer !== last.querySelector(".text") ||
      range.startOffset !== 0 ||
      range.endOffset !== range.endContainer.childNodes.length)
  )
    return [];
  const rows: HTMLElement[] = [];
  const walker = document.createTreeWalker(page, NodeFilter.SHOW_ELEMENT, {
    acceptNode(el) {
      if (!(el instanceof HTMLElement)) return NodeFilter.FILTER_REJECT;
      if (el.matches(".row[data-block]")) return NodeFilter.FILTER_ACCEPT;
      return el.matches("li,ul,.kids")
        ? NodeFilter.FILTER_SKIP
        : NodeFilter.FILTER_REJECT;
    },
  });
  walker.currentNode = first;
  do {
    const row = walker.currentNode as HTMLElement;
    if (row.querySelector(".text") && !row.matches(".compact-prompt"))
      rows.push(row);
    if (row === last) break;
  } while (walker.nextNode());
  if (rows.length < 2 || rows[0] !== first || rows.at(-1) !== last) return [];
  if (snap) {
    const start = first.querySelector(".text")!;
    const end = last.querySelector(".text")!;
    if (
      selection.anchorNode === range.startContainer &&
      selection.anchorOffset === range.startOffset
    )
      selection.setBaseAndExtent(start, 0, end, end.childNodes.length);
    else selection.setBaseAndExtent(end, end.childNodes.length, start, 0);
  }
  return rows;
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
    Stream.callback<Pick | null | { drafts: Drafts }, never, Folio>(
      Effect.fnUntraced(function* (queue) {
        const store = yield* Folio;
        const { actions } = store;
        const modified = (e: MouseEvent) =>
          e.metaKey || e.ctrlKey || e.shiftKey;
        const eventRow = (e: Event) =>
          e.target instanceof Element
            ? e.target.closest<HTMLElement>(".row[data-block]")
            : null;
        type Events = DocumentEventMap & { popstate: PopStateEvent };
        const listen = <K extends keyof Events>(
          target: HTMLElement | Document | Window,
          type: K,
          handler: (e: Events[K]) => void,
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
        const edit = directEdit(
          node,
          store,
          (drafts) => Queue.offerUnsafe(queue, { drafts }),
          () => selectedRows(node, false).map((row) => row.dataset.block!)
        );
        const cancel = () => cancelInput(node);
        yield* listen(document, "pointerdown", cancel, true);
        yield* listen(window, "popstate", cancel);
        yield* listen(document, "click", edit.click, true);
        const surface = node.querySelector<HTMLElement>(".block-range")!;
        let highlighted = new Set<HTMLElement>();
        const paint = (rows: HTMLElement[]) => {
          if (!rows.length) {
            surface.removeAttribute("style");
            return;
          }
          const page = node.getBoundingClientRect();
          const first = rows[0].getBoundingClientRect();
          const last = rows[rows.length - 1].getBoundingClientRect();
          let left = first.left;
          for (const row of rows)
            left = Math.min(left, row.getBoundingClientRect().left);
          Object.assign(surface.style, {
            left: left - page.left + "px",
            top: first.top - page.top + "px",
            width: first.right - left + "px",
            height: last.bottom - first.top + "px",
          });
        };
        const resize = new ResizeObserver(() => {
          if (highlighted.size) paint([...highlighted]);
        });
        resize.observe(node);
        const mark = (rows: HTMLElement[]) => {
          if (
            rows.length === highlighted.size &&
            rows.every((row) => highlighted.has(row))
          )
            return;
          paint(rows);
          const next = new Set(rows);
          for (const row of highlighted)
            if (!next.has(row)) row.removeAttribute("data-range");
          for (const row of next)
            if (!highlighted.has(row)) row.setAttribute("data-range", "");
          highlighted = next;
        };
        yield* listen(document, "keydown", edit.key);
        yield* listen(document, "paste", edit.paste);
        yield* listen(node, "click", (e) => {
          const id = eventRow(e)?.dataset.block;
          if (!id || control(e.target)) return;
          if (!modified(e) && getSelection()?.isCollapsed === false) return;
          if (modified(e)) actions.select(id);
          else if (store.view().active !== id) actions.activate(id);
        });
        let shown = false;
        let selecting = false;
        // While a passage is dragged or its menu is open, the rows under the
        // pointer and at the cursor hold back their own menu. Marking those
        // rows, and never the page, keeps a press, a release and the menu from
        // restyling every row of a long answer.
        let hovered: HTMLElement | null = null;
        let quiet: (HTMLElement | null)[] = [];
        // Suppress the native zoom tooltip without disabling the button.
        let tooltip: { zoom: HTMLElement; title: string } | undefined;
        const settle = () => {
          const next =
            selecting || shown ? [hovered, blockRow(store.view().active)] : [];
          for (const el of quiet)
            if (!next.includes(el)) el?.removeAttribute("data-quiet");
          for (const el of next)
            if (!quiet.includes(el)) el?.setAttribute("data-quiet", "");
          quiet = next;
          const zoom =
            selecting || shown
              ? hovered?.querySelector<HTMLElement>(":scope > .zoom-block")
              : null;
          if (tooltip && tooltip.zoom !== zoom) {
            if (!tooltip.zoom.title) tooltip.zoom.title = tooltip.title;
            tooltip = undefined;
          }
          if (zoom?.title) {
            tooltip = { zoom, title: zoom.title };
            zoom.removeAttribute("title");
          }
        };
        let passageRow: HTMLElement | null = null;
        const pick = (next: Pick | null) => {
          const row = next && !next.rows ? blockRow(next.id) : null;
          if (passageRow !== row) {
            passageRow?.removeAttribute("data-passage");
            row?.setAttribute("data-passage", "");
            passageRow = row;
          }
          const was = shown;
          shown = !!next;
          settle();
          if (next || was) Queue.offerUnsafe(queue, next);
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
          if (frame) return;
          frame = requestAnimationFrame(() => {
            frame = 0;
            const rows = selectedRows(node, false);
            mark(rows);
            if (!selecting) pick(readPick(node, rows));
          });
        };
        const release = () => {
          if (!selecting) return;
          selecting = false;
          mark(selectedRows(node, true));
          refresh();
        };
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            cancel();
            resize.disconnect();
            mark([]);
            cancelAnimationFrame(frame);
            selecting = false;
            passageRow?.removeAttribute("data-passage");
            shown = false;
            settle();
          })
        );
        yield* listen(node, "mousedown", (e) => {
          if (e.button !== 0 || control(e.target)) return;
          if (eventRow(e) && modified(e)) {
            e.preventDefault();
            return;
          }
          mark([]);
          hovered = eventRow(e);
          selecting = true;
          hide();
        });
        yield* listen(node, "mouseover", (e) => {
          const next = eventRow(e);
          if (next === hovered) return;
          hovered = next;
          if (quiet.length) settle();
        });
        yield* listen(window, "mouseup", release, true);
        yield* listen(window, "blur", release);
        yield* listen(window, "dragend", release);
        yield* listen(document, "selectionchange", refresh);
        yield* listen(window, "scroll", hide, true);
      })
    )
);
