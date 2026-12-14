import { Command, Mount, UiSchema } from "@effect/ui";
import { Html, HtmlCommand } from "@effect/ui/html";
import { Effect, Queue, Schema, Stream } from "effect";

import { icon } from "../icons.ts";
import { focusSibling, listen } from "./dom.ts";
import { Mark } from "./projection.ts";

const Peek = Schema.Struct({ index: Schema.Finite, top: Schema.Finite });

const ReadingMapMessage = UiSchema.TaggedEnum({
  TrackedSection: { index: Schema.Finite },
  PeekedSection: Peek.fields,
  LeftSection: {},
  ClickedOutline: {},
  ToggledOutline: { open: Schema.Boolean },
  ClickedSection: { id: Schema.String },
  CompletedJump: {},
});

const CurrentSection = Html.ref("CurrentSection", "button");

export class JumpToSection extends Command.Service<JumpToSection>()(
  "chrome/JumpToSection",
  {
    // The focused block is the page's header, so it jumps to the very top.
    args: { id: Schema.String, top: Schema.Boolean },
    success: ReadingMapMessage,
  }
) {
  static readonly layer = this.toLayer(
    Effect.succeed(({ id, top }) =>
      Effect.sync(() => {
        const main = document.querySelector("main");
        if (top) main?.scrollTo(0, 0);
        else
          main
            ?.querySelector(`[data-block="${CSS.escape(id)}"]`)
            ?.scrollIntoView({ block: "start" });
        return ReadingMapMessage.CompletedJump();
      })
    )
  );
}

// Follows the page's scroll position and previews the tick under the pointer
// or focus.
export const TrackReading = Mount.makeStream(
  "TrackReading",
  { args: { ids: Schema.Array(Schema.String) } },
  (rail: HTMLElement, args, changes) =>
    Stream.callback<typeof ReadingMapMessage.Type>(
      Effect.fnUntraced(function* (queue) {
        const pane = rail.closest("main");
        if (!pane) return;
        let { ids } = args;
        let frame = 0;
        const rows = new Map<string, Element>();
        const row = (id: string) => {
          const found = rows.get(id);
          if (found?.isConnected) return found;
          const next = pane.querySelector(
            `.row[data-block="${CSS.escape(id)}"]`
          );
          if (next) rows.set(id, next);
          return next;
        };
        function track() {
          let lo = 0,
            hi = ids.length;
          const limit =
            pane!.scrollTop === 0
              ? 0
              : pane!.scrollTop + pane!.clientHeight >= pane!.scrollHeight - 1
                ? Infinity
                : 60;
          while (lo + 1 < hi) {
            const mid = (lo + hi) >> 1;
            if (
              (row(ids[mid])?.getBoundingClientRect().top ?? Infinity) <= limit
            )
              lo = mid;
            else hi = mid;
          }
          Queue.offerUnsafe(
            queue,
            ReadingMapMessage.TrackedSection({ index: lo })
          );
          const tick = rail.children[lo] as HTMLElement | undefined;
          if (
            tick &&
            !rail.matches(":hover,:focus-within") &&
            (tick.offsetTop < rail.scrollTop ||
              tick.offsetTop + tick.offsetHeight >
                rail.scrollTop + rail.clientHeight)
          )
            rail.scrollTop = tick.offsetTop - rail.clientHeight / 2;
        }
        const schedule = () => {
          cancelAnimationFrame(frame);
          frame = requestAnimationFrame(track);
        };
        const peek = (event: Event) => {
          const tick = (event.target as Element).closest("button");
          if (!tick) return;
          const box = tick.getBoundingClientRect();
          Queue.offerUnsafe(
            queue,
            ReadingMapMessage.PeekedSection({
              index: Array.prototype.indexOf.call(rail.children, tick),
              top: Math.min(box.top + box.height / 2, innerHeight - 90),
            })
          );
        };
        const leave = () =>
          void Queue.offerUnsafe(queue, ReadingMapMessage.LeftSection());
        yield* listen(rail, "mouseover", peek);
        yield* listen(rail, "focusin", peek);
        yield* listen(rail, "mouseleave", leave);
        yield* listen(rail, "focusout", leave);
        yield* listen(rail, "scroll", leave);
        yield* listen(rail, "keydown", (event) => {
          if (event.key === "Escape") (event.target as HTMLElement).blur();
          else focusSibling(event);
        });
        // The page renders after the bar that holds this rail.
        yield* Effect.acquireRelease(
          Effect.sync(() => {
            const observer = new ResizeObserver(schedule);
            observer.observe(pane);
            const start = requestAnimationFrame(() => {
              const page = pane.querySelector(".page");
              if (page) observer.observe(page);
              track();
            });
            pane.addEventListener("scroll", schedule);
            return { observer, start };
          }),
          ({ observer, start }) =>
            Effect.sync(() => {
              observer.disconnect();
              cancelAnimationFrame(start);
              cancelAnimationFrame(frame);
              pane.removeEventListener("scroll", schedule);
            })
        );
        yield* Stream.runForEach(changes, (next) =>
          Effect.sync(() => {
            ({ ids } = next);
            schedule();
          })
        ).pipe(Effect.forkScoped);
      })
    )
);

export const ReadingMap = Html.component({
  name: "ReadingMap",
  props: Schema.Struct({
    focus: Schema.String,
    marks: Schema.Array(Mark),
  }),
  model: Schema.Struct({
    outline: Schema.Boolean,
    current: Schema.Finite,
    peek: Schema.NullOr(Peek),
  }),
  message: ReadingMapMessage,
}).make({
  init: () => ({ outline: false, current: 0, peek: null }),
  update: {
    TrackedSection: ($, { index }) =>
      index === $.model.current ? $.model : $.evolve({ current: index }),
    PeekedSection: ($, { index, top }) => $.evolve({ peek: { index, top } }),
    LeftSection: ($) => ($.model.peek ? $.evolve({ peek: null }) : $.model),
    ClickedOutline: ($) => $.evolve({ outline: true }),
    ToggledOutline: ($, { open }) =>
      open
        ? $.evolve({ outline: true }).run(
            HtmlCommand.ScrollIntoView.make({
              ref: CurrentSection,
              options: { block: "nearest" },
            }).pipe(Command.asNoop)
          )
        : $.evolve({ outline: false }),
    ClickedSection: ($, { id }) =>
      $.evolve({ peek: null }).run(
        JumpToSection.make({ id, top: id === $.props.focus })
      ),
    CompletedJump: ($) => $.model,
  },
  view: (h, model) => {
    const { marks } = h.props;
    const preview = model.peek ? marks[model.peek.index] : undefined;
    return h.div.class("reading-map").children(
      h.button
        .attrs({
          "aria-label": "Page outline",
          popovertarget: "page-outline",
        })
        .on("click", ReadingMapMessage.ClickedOutline())
        .children(icon(h, "list-tree")),
      h.nav
        .attrs({
          id: "page-outline",
          "aria-label": "Page sections",
          popover: "auto",
        })
        .on("toggle", ({ open }) => ReadingMapMessage.ToggledOutline({ open }))
        .children(
          model.outline &&
            marks.map(({ id, title }, i) => {
              const button = h.button
                .key(id)
                .attrs({
                  popovertarget: "page-outline",
                  popovertargetaction: "hide",
                  "aria-current": model.current === i ? "location" : undefined,
                })
                .on("click", ReadingMapMessage.ClickedSection({ id }))
                .children(title);
              return model.current === i ? button.ref(CurrentSection) : button;
            })
        ),
      h.nav
        .class("ticks")
        .style({
          fontSize: `clamp(8px, (100dvh - 88px) / ${marks.length}, 15px)`,
        })
        .attr("aria-label", "Page sections")
        .onMount(TrackReading({ ids: marks.map((mark) => mark.id) }))
        .children(
          marks.map(({ id, title, minor }, i) =>
            h.button
              .key(id)
              .attrs({
                "aria-label": title,
                "aria-current": model.current === i ? "location" : undefined,
                tabindex: i === model.current ? "0" : "-1",
              })
              .class(minor && "minor")
              .on("click", ReadingMapMessage.ClickedSection({ id }))
          )
        ),
      model.peek && preview
        ? h.div
            .class("map-preview")
            .style({ top: model.peek.top + "px" })
            .children(
              h.strong(preview.title),
              preview.detail ? h.span(preview.detail) : undefined
            )
        : undefined
    );
  },
});
