// Effect UI marks its whole API experimental.
// @effect-diagnostics experimentalApiUsage:off
import { Component, Mount } from "@effect/ui";
import type { Html } from "@effect/ui/html";
import { Effect, Queue, Schema, Stream } from "effect";
import type { IconNode } from "lucide";

import { cache } from "./cache.ts";

// Fill an element that has no view children with markup we generated.
export const SetHtml = Mount.make(
  "rich/SetHtml",
  { args: { html: Schema.String } },
  (node: HTMLElement, _args, changes) =>
    Stream.runForEach(changes, ({ html }) =>
      Effect.sync(() => {
        node.innerHTML = html;
      })
    ).pipe(Effect.as(Component.noop))
);

const highlighted = cache<string>(1_000_000, (html) => html.length);

// Show the source at once, then its highlighting when the library has loaded.
function highlight(node: HTMLElement, language: string, source: string) {
  const key = JSON.stringify([language, source]);
  const hit = highlighted.get(key);
  if (hit !== undefined)
    return Effect.sync(() => {
      node.innerHTML = hit;
    });
  return Effect.suspend(() => {
    node.textContent = source;
    if (!language) return Effect.void;
    return Effect.tryPromise(() => import("highlight.js/lib/common")).pipe(
      Effect.map(({ default: hljs }) => {
        if (hljs.getLanguage(language))
          node.innerHTML = highlighted.set(
            key,
            hljs.highlight(source, { language, ignoreIllegals: true }).value
          );
      }),
      Effect.ignore
    );
  });
}

export const Highlight = Mount.make(
  "rich/Highlight",
  { args: { language: Schema.String, source: Schema.String } },
  (node: HTMLElement, _args, changes) =>
    changes.pipe(
      Stream.switchMap(({ language, source }) =>
        Stream.fromEffect(highlight(node, language, source))
      ),
      Stream.runDrain,
      Effect.as(Component.noop)
    )
);

// CSS inheritance stops at the sandbox and at SVG image boundaries. Read the row
// color so embedded visuals also match selection and theme changes.
export const ObservePaper = Mount.makeStream(
  "rich/ObservePaper",
  {},
  (node: HTMLElement) =>
    Stream.callback<string>((queue) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          const root = document.documentElement;
          const row = node.closest(".row") ?? root;
          const send = () => {
            Queue.offerUnsafe(queue, getComputedStyle(row).backgroundColor);
          };
          const observer = new MutationObserver(send);
          observer.observe(root, { attributeFilter: ["style"] });
          if (row !== root)
            observer.observe(row, { attributeFilter: ["class"] });
          send();
          return observer;
        }),
        (observer) => Effect.sync(() => observer.disconnect())
      )
    )
);

export function icon<M>(h: Html.H<M>, name: string, shapes: IconNode) {
  return h.svg
    .attr("class", "lucide lucide-" + name)
    .attr("viewBox", "0 0 24 24")
    .attr("width", "24")
    .attr("height", "24")
    .attr("fill", "none")
    .attr("stroke", "currentColor")
    .attr("stroke-width", "2")
    .attr("stroke-linecap", "round")
    .attr("stroke-linejoin", "round")
    .attr("aria-hidden", "true")
    .children(
      shapes.map(([tag, attributes]) =>
        h[tag as "path"].attrs(attributes as Record<string, string>)
      )
    );
}
