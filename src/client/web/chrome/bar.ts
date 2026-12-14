import { Command, Subscription, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Effect, Schema, Stream } from "effect";

import { icon } from "../icons.ts";
import { Breadcrumbs } from "./breadcrumbs.ts";
import { BarData, Layout } from "./projection.ts";
import { ReadingMap } from "./reading-map.ts";

// Leaving Focus returns to where it was entered, with the cursor kept.
const Restore = Schema.Struct({ zoom: Schema.String, cursor: Schema.String });

export const LayoutRequest = {
  layout: Layout,
  // The row being read when Focus was picked. Activate it before switching.
  anchor: Schema.optionalKey(Schema.String),
  restore: Schema.optionalKey(Restore),
};

export const BarEvents = UiSchema.TaggedEnum({
  ToggledSidebar: {},
  RequestedZoom: { id: Schema.String },
  RequestedNewTopic: {},
  RequestedLayout: LayoutRequest,
});

const BarMessage = UiSchema.TaggedEnum({
  ClickedSidebarToggle: {},
  RequestedZoom: { id: Schema.String },
  ClickedCopyLink: {},
  CopiedLink: { id: Schema.String },
  FailedCopyLink: {},
  ExpiredCopiedLink: {},
  PickedLayout: { value: Schema.String },
  FoundReadingAnchor: { anchor: Schema.NullOr(Schema.String) },
  ClickedNewTopic: {},
});

export class CopyLink extends Command.Service<CopyLink>()("chrome/CopyLink", {
  args: { id: Schema.String },
  success: BarMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.succeed(({ id }) =>
      Effect.tryPromise(() =>
        navigator.clipboard.writeText(location.href)
      ).pipe(
        Effect.as(BarMessage.CopiedLink({ id })),
        Effect.orElseSucceed(() => {
          window.prompt("Copy this link", location.href);
          return BarMessage.FailedCopyLink();
        })
      )
    )
  );
}

export class FindReadingAnchor extends Command.Service<FindReadingAnchor>()(
  "chrome/FindReadingAnchor",
  { success: BarMessage }
) {
  static readonly layer = this.toLayer(
    Effect.succeed(() =>
      Effect.sync(() => {
        const main = document.querySelector("main");
        let anchor = main?.querySelector<HTMLElement>(".row.active");
        const top = anchor?.getBoundingClientRect().top;
        if (main && (top === undefined || top < 44 || top >= innerHeight)) {
          // Rows follow document order. Only measure the rows needed to locate
          // the reading position when the cursor is off screen.
          const rows = main.getElementsByClassName("row");
          let lo = 0,
            hi = rows.length;
          while (lo < hi) {
            const mid = (lo + hi) >> 1;
            if (rows[mid].getBoundingClientRect().bottom <= innerHeight * 0.35)
              lo = mid + 1;
            else hi = mid;
          }
          anchor = rows.item(lo) as HTMLElement | null;
        }
        return BarMessage.FoundReadingAnchor({
          anchor: anchor?.dataset.block ?? null,
        });
      })
    )
  );
}

const decodeLayout = Schema.decodeUnknownSync(Layout);

export const Bar = Html.component({
  name: "Bar",
  props: Schema.Struct({ ...BarData.fields, side: Schema.Boolean }),
  model: Schema.Struct({
    copied: Schema.NullOr(Schema.String),
    // Where Focus was entered from.
    origin: Schema.NullOr(Schema.String),
  }),
  message: BarMessage,
  events: BarEvents,
}).make({
  init: () => ({ copied: null, origin: null }),
  update: {
    ClickedSidebarToggle: ($) => $.emit(BarEvents.ToggledSidebar()),
    RequestedZoom: ($, { id }) => $.emit(BarEvents.RequestedZoom({ id })),
    ClickedCopyLink: ($) => $.run(CopyLink.make({ id: $.props.focus })),
    CopiedLink: ($, { id }) => $.evolve({ copied: id }),
    FailedCopyLink: ($) => $.model,
    ExpiredCopiedLink: ($) => $.evolve({ copied: null }),
    PickedLayout: ($, { value }) => {
      const layout = decodeLayout(value);
      if (layout === "Focus") return $.run(FindReadingAnchor.make());
      const { focus, trail } = $.props;
      const origin = $.props.layout === "Focus" ? $.model.origin : null;
      return $.evolve({ origin: null }).emit(
        BarEvents.RequestedLayout({
          layout,
          ...(origin && trail.includes(origin)
            ? { restore: { zoom: origin, cursor: focus } }
            : {}),
        })
      );
    },
    FoundReadingAnchor: ($, { anchor }) =>
      $.evolve({ origin: $.props.focus }).emit(
        BarEvents.RequestedLayout({
          layout: "Focus",
          ...(anchor === null ? {} : { anchor }),
        })
      ),
    ClickedNewTopic: ($) => $.emit(BarEvents.RequestedNewTopic()),
  },
  subscriptions: ({ model }) => [
    model.copied !== null &&
      Subscription.make("chrome/copied", model.copied, () =>
        Stream.fromEffect(
          Effect.sleep("1800 millis").pipe(
            Effect.as(BarMessage.ExpiredCopiedLink())
          )
        )
      ),
  ],
  view: (h, model) => {
    const { side, focus, layout, locked, trail, crumbs, section, marks } =
      h.props;
    const copied = model.copied === focus;
    const siblings = section && [
      ["Previous sibling", section.previous, "chevron-left"] as const,
      ["Parent", section.parent, "chevron-up"] as const,
      ["Next sibling", section.next, "chevron-right"] as const,
    ];
    return h.div.class("bar").children(
      h.button
        .attrs({
          "aria-label": "Toggle outlines",
          "aria-expanded": `${side}`,
          title: "Outlines",
        })
        .on("click", BarMessage.ClickedSidebarToggle())
        .children(icon(h, "panel-left")),
      siblings &&
        h.nav
          .class("section-nav")
          .attr("aria-label", "Section navigation")
          .children(
            siblings.map(([label, target, name]) =>
              h.button
                .key(label)
                .attrs({
                  "aria-label": label,
                  title: target ? label + " · " + target.label : label,
                })
                .disabled(!target || locked)
                .on("click", () =>
                  target
                    ? BarMessage.RequestedZoom({ id: target.id })
                    : undefined
                )
                .children(icon(h, name))
            )
          ),
      Breadcrumbs(h, {
        props: { crumbs, focus, locked },
        onEmit: {
          RequestedZoom: ({ id }) => BarMessage.RequestedZoom({ id }),
        },
      }),
      marks.length >= 2 &&
        ReadingMap(h, { key: focus, props: { focus, marks } }),
      trail.length > 0 &&
        h.button
          .attrs({
            "aria-label": copied ? "Link copied" : "Copy link",
            title: "Copy link to this view",
          })
          .on("click", BarMessage.ClickedCopyLink())
          .children(icon(h, copied ? "check" : "link")),
      h.select
        .class("layout")
        .attrs({ "aria-label": "Reply layout", title: "Reply layout" })
        .disabled(locked)
        .on("change", ({ value }) => BarMessage.PickedLayout({ value }))
        .children(
          Layout.literals.map((name) => h.option.key(name).children(name))
        )
        .value(layout),
      h.button
        .class("new")
        .attr("aria-label", "New topic")
        .on("click", BarMessage.ClickedNewTopic())
        .children(icon(h, "plus"), h.span("New topic"))
    );
  },
});
