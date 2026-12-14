import { Mount } from "@effect/ui";
import { Effect, Queue, Schema, Stream } from "effect";

import { Folio } from "./folio.ts";
import { control } from "./helpers.ts";

// A passage selected inside one block's text, and where to offer Ask about it.
export const Pick = Schema.Struct({
  id: Schema.String,
  quote: Schema.String,
  offset: Schema.optional(Schema.Finite),
  x: Schema.Finite,
  y: Schema.Finite,
});
export type Pick = typeof Pick.Type;

// KaTeX exposes both MathML and visual glyphs. Quote one complete formula
// even if the selection starts or ends inside a fraction.
function passage(range: Range, text: Element, selection: Selection) {
  if (!text.querySelector(".katex")) return selection.toString();
  const math = (node: Node) =>
    (node instanceof Element ? node : node.parentElement)?.closest(".katex");
  const start = math(range.startContainer),
    end = math(range.endContainer);
  if (start) range.setStartBefore(start);
  if (end) range.setEndAfter(end);
  const content = range.cloneContents();
  const formulas = content.querySelectorAll(".katex");
  if (!formulas.length) return selection.toString();
  for (const formula of formulas) {
    const source = formula.querySelector("annotation")?.textContent;
    if (source) formula.replaceWith(source);
  }
  return content.textContent ?? "";
}

function readPick(): Pick | null {
  const owner = (n: Node | null) =>
    (n instanceof Element ? n : n?.parentElement)
      ?.closest(".text")
      ?.closest<HTMLElement>("[data-block],[data-focus]");
  const s = getSelection();
  if (!s || s.isCollapsed || !s.rangeCount) return null;
  const a = owner(s.anchorNode);
  if (!a || a !== owner(s.focusNode)) return null;
  const text = a.querySelector(".text")!;
  const range = s.getRangeAt(0).cloneRange();
  const raw = passage(range, text, s);
  const quote = raw.trim();
  if (!quote) return null;
  const r = range.getBoundingClientRect();
  const before = range.cloneRange();
  before.selectNodeContents(text);
  before.setEnd(range.startContainer, range.startOffset);
  return {
    offset: before.toString().length + (raw.length - raw.trimStart().length),
    id: (a.dataset.block || a.dataset.focus)!,
    quote,
    x: Math.min(Math.max(r.left + r.width / 2, 122), innerWidth - 122),
    y: r.top < 48 ? r.bottom + 42 : r.top,
  };
}

// The reader's listeners, for as long as it is mounted. A handler on each row
// could not tell a press on the row from one on a control inside it, and the
// text selection belongs to the document. Presses go straight to the store, so
// a key pressed right after a click finds the click applied. Reports the
// selected passage, and keeps the active row in view.
export const TrackReader = Mount.makeStream(
  "TrackReader",
  { args: { active: Schema.String } },
  (node: HTMLElement, _args, changes) =>
    Stream.callback<Pick | null, never, Folio>(
      Effect.fnUntraced(function* (queue) {
        const store = yield* Folio;
        const { actions } = store;
        const modified = (e: MouseEvent) =>
          e.metaKey || e.ctrlKey || e.shiftKey;
        const row = (e: Event) =>
          (e.target as HTMLElement).closest<HTMLElement>(".row[data-block]");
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
        yield* listen(node, "mousedown", (e) => {
          // Keep modifier clicks for block selection instead of text selection.
          if (row(e) && modified(e) && !control(e.target)) e.preventDefault();
        });
        yield* listen(node, "click", (e) => {
          const id = row(e)?.dataset.block;
          if (!id || control(e.target)) return;
          if (modified(e)) actions.select(id);
          else if (store.view().active !== id) actions.activate(id);
        });
        yield* listen(node, "dblclick", (e) => {
          if (control(e.target)) return;
          const target = e.target as HTMLElement;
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
        yield* listen(document, "selectionchange", () => pick(readPick()));
        yield* listen(window, "scroll", () => pick(null), true);
        yield* Stream.runForEach(changes, ({ active }) =>
          Effect.sync(() =>
            requestAnimationFrame(() =>
              node
                .querySelector(`[data-block="${CSS.escape(active)}"]`)
                ?.scrollIntoView({ block: "nearest" })
            )
          )
        ).pipe(Effect.forkScoped);
      })
    )
);
