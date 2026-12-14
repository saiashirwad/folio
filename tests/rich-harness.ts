// Effect UI marks its whole API experimental.
// @effect-diagnostics experimentalApiUsage:off
// A two-row parent for `rich-smoke.ts`. The test drives it with "drive" events.
import { Subscription, UiSchema } from "@effect/ui";
import { BrowserHost, Html } from "@effect/ui/html";
import { Effect, Layer, Schema, Stream } from "effect";

import { Rich, RichEvents } from "../src/client/web/rich/index.ts";

import "../src/client/web/style.css";

const palettes = {
  light: {
    bg: "#fcfcfc",
    side: "#fafafa",
    ink: "#27272a",
    dim: "#71717b",
    line: "#e4e4e7",
    accent: "#1b4ed8",
    onAccent: "#ffffff",
    agent: "#1b4ed8",
    you: "#bb4d00",
    bad: "#c10007",
    surface: "#ffffff",
    code: "#ffffff",
  },
  dark: {
    bg: "#0a0a0a",
    side: "#000000",
    ink: "#f5f5f5",
    dim: "#818181",
    line: "#191919",
    accent: "#346bf1",
    onAccent: "#ffffff",
    agent: "#51a2ff",
    you: "#ffb900",
    bad: "#ff6467",
    surface: "#111111",
    code: "#111111",
  },
};

const Patch = Schema.Struct({
  text: Schema.optional(Schema.String),
  scheme: Schema.optional(Schema.Literals(["light", "dark"])),
  selected: Schema.optional(Schema.Boolean),
});

const Message = UiSchema.TaggedEnum({
  Driven: { patch: Patch },
  HeardRich: { event: Schema.Unknown },
});

const Harness = Html.component({
  name: "Harness",
  model: Schema.Struct({
    text: Schema.String,
    scheme: Schema.Literals(["light", "dark"]),
    selected: Schema.Boolean,
    events: Schema.Array(Schema.Unknown),
  }),
  message: Message,
}).make({
  init: () => ({
    text: "",
    scheme: "light" as const,
    selected: false,
    events: [],
  }),
  update: {
    Driven: ($, { patch }) =>
      $.evolve({
        text: patch.text ?? $.model.text,
        scheme: patch.scheme ?? $.model.scheme,
        selected: patch.selected ?? $.model.selected,
      }),
    HeardRich: ($, { event }) =>
      $.evolve({ events: [...$.model.events, event] }),
  },
  subscriptions: () => [
    Subscription.make("harness/drive", [], () =>
      Stream.fromEventListener<CustomEvent<typeof Patch.Type>>(
        window,
        "drive"
      ).pipe(Stream.map(({ detail }) => Message.Driven({ patch: detail })))
    ),
  ],
  view: (h, model) => {
    const { scheme, selected } = model;
    const theme = { scheme, palette: palettes[scheme] };
    const heard = (event: RichEvents) => Message.HeardRich({ event });
    const onEmit = { RequestedAsk: heard, RequestedJump: heard };
    return h.main.children(
      h.pre
        .id("events")
        .attr("hidden", "")
        .children(JSON.stringify(model.events)),
      h.ul.children(
        h.li.children(
          h.div
            .class("row", selected && "selected")
            .attr("data-block", "a")
            .children(
              h.div.class("body").children(
                Rich(h, {
                  key: "a",
                  props: {
                    id: "a",
                    text: model.text,
                    class: "text",
                    theme,
                    links: {
                      parent: "b",
                      children: [{ key: "gone", title: "Elsewhere" }],
                    },
                  },
                  onEmit,
                })
              )
            )
        ),
        h.li.style({ marginTop: "150vh" }).children(
          h.div
            .class("row")
            .attr("data-block", "b")
            .children(
              Rich(h, {
                key: "b",
                props: {
                  id: "b",
                  text: "Second row",
                  class: "text",
                  level: 1,
                  theme,
                },
                onEmit,
              })
            )
        )
      )
    );
  },
});

// The app sets the same variables on the root when the theme changes.
addEventListener("drive", (event) => {
  const { scheme } = (event as CustomEvent<typeof Patch.Type>).detail;
  if (!scheme) return;
  for (const [role, value] of Object.entries(palettes[scheme]))
    document.documentElement.style.setProperty("--" + role, value);
});

Layer.launch(
  BrowserHost.mount(Harness, {}, document.getElementById("root")!)
).pipe(Effect.runFork);
