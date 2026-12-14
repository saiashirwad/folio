// Effect UI marks its whole API experimental.
// @effect-diagnostics experimentalApiUsage:off
import { Command, Mount, Renderer, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Effect, Option, Queue, Schema, Stream } from "effect";
import { RotateCcw } from "lucide";

import { Playground as Ask } from "../../../domain/workspace.ts";
import { PlaygroundLinks, Theme } from "./contract.ts";
import { icon, ObservePaper } from "./dom.ts";

const isValues = Schema.is(Ask.fields.values);
const isSize = Schema.is(Schema.Struct({ folioHeight: Schema.Finite }));
const isFailure = Schema.is(
  Schema.Struct({ folioError: Schema.Literal(true) })
);

export const PlaygroundMessage = UiSchema.TaggedEnum({
  ObservedPaper: { paper: Schema.String },
  ResizedVisual: { height: Schema.Finite },
  FailedVisual: {},
  ClickedAsk: { mode: Ask.fields.mode },
  CapturedState: {
    mode: Ask.fields.mode,
    values: Schema.NullOr(Ask.fields.values),
  },
  ClickedJump: { target: Schema.String },
  CompletedReveal: { target: Schema.String, visible: Schema.Boolean },
  ClickedReset: {},
});

export const PlaygroundEvents = UiSchema.TaggedEnum({
  RequestedAsk: { playground: Ask },
  RequestedJump: { target: Schema.String, visible: Schema.Boolean },
});

const Frame = Html.ref("rich.playground", "iframe");

// Only accept sizing and failure signals from this specific opaque frame.
export const ConnectVisual = Mount.makeStream(
  "rich/ConnectVisual",
  { args: { theme: Theme, paper: Schema.String } },
  (node: HTMLIFrameElement, args, changes) =>
    Stream.callback<typeof PlaygroundMessage.Type>((queue) =>
      Effect.gen(function* () {
        let visual = args;
        // Opaque origins require "*". Only send public palette data.
        const sendTheme = () => {
          const { theme, paper } = visual;
          node.contentWindow?.postMessage(
            {
              folioTheme: { ...theme.palette, bg: paper, surface: paper },
              scheme: theme.scheme,
            },
            "*"
          );
        };
        const receive = ({ origin, source, data }: MessageEvent<unknown>) => {
          if (origin !== "null" || source !== node.contentWindow) return;
          if (isSize(data))
            Queue.offerUnsafe(
              queue,
              PlaygroundMessage.ResizedVisual({
                height: Math.min(1000, Math.max(1, data.folioHeight)),
              })
            );
          else if (isFailure(data))
            Queue.offerUnsafe(queue, PlaygroundMessage.FailedVisual());
        };
        yield* Effect.acquireRelease(
          Effect.sync(() => {
            window.addEventListener("message", receive);
            node.addEventListener("load", sendTheme);
          }),
          () =>
            Effect.sync(() => {
              window.removeEventListener("message", receive);
              node.removeEventListener("load", sendTheme);
            })
        );
        yield* Stream.runForEach(changes, (next) =>
          Effect.sync(() => {
            visual = next;
            sendTheme();
          })
        ).pipe(Effect.forkScoped);
      })
    )
);

function capture(target: Window) {
  return Effect.callback<typeof Ask.Type.values>((resume) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = ({ data }: MessageEvent<unknown>) =>
      resume(Effect.succeed(isValues(data) ? data : []));
    target.postMessage("folio:capture", "*", [port2]);
    return Effect.sync(() => port1.close());
  }).pipe(
    Effect.timeout("800 millis"),
    Effect.orElseSucceed(() => [])
  );
}

// `null` when the frame was reset or removed before it answered.
const CaptureState = Command.make(
  "rich/CaptureState",
  { args: { frame: Renderer.Ref } },
  ({ frame }) =>
    Effect.gen(function* () {
      const refs = yield* Renderer.Refs;
      const found = yield* refs.lookup(frame);
      if (Option.isNone(found)) return null;
      const node = found.value as HTMLIFrameElement;
      const target = node.contentWindow;
      if (!target) return null;
      const values = yield* capture(target);
      return node.contentWindow === target ? values : null;
    })
);

const RevealBlock = Command.make(
  "rich/RevealBlock",
  { args: { target: Schema.String } },
  ({ target }) =>
    Effect.sync(() => {
      const element = document.querySelector(
        `[data-block="${CSS.escape(target)}"], [data-focus="${CSS.escape(target)}"]`
      );
      element?.scrollIntoView({ block: "start" });
      return !!element;
    })
);

// Mount one per source: size, failure and reset count belong to it.
export const Playground = Html.component({
  name: "RichPlayground",
  props: Schema.Struct({
    source: Schema.String,
    theme: Theme,
    links: Schema.optional(PlaygroundLinks),
  }),
  model: Schema.Struct({
    paper: Schema.NullOr(Schema.String),
    revision: Schema.Int,
    height: Schema.Finite,
    failed: Schema.Boolean,
  }),
  message: PlaygroundMessage,
  events: PlaygroundEvents,
}).make({
  init: () => ({ paper: null, revision: 0, height: 320, failed: false }),
  update: {
    ObservedPaper: ($, { paper }) => $.evolve({ paper }),
    ResizedVisual: ($, { height }) => $.evolve({ height }),
    FailedVisual: ($) => $.evolve({ failed: true }),
    ClickedReset: ($) =>
      $.evolve({ failed: false, revision: $.model.revision + 1 }),
    ClickedAsk: ($, { mode }) =>
      $.run(
        CaptureState.make({ frame: Frame }).pipe(
          Command.map((values) =>
            PlaygroundMessage.CapturedState({ mode, values })
          )
        )
      ),
    CapturedState: ($, { mode, values }) =>
      values === null
        ? $.model
        : $.emit(
            PlaygroundEvents.RequestedAsk({ playground: { mode, values } })
          ),
    ClickedJump: ($, { target }) =>
      $.run(
        RevealBlock.make({ target }).pipe(
          Command.map((visible) =>
            PlaygroundMessage.CompletedReveal({ target, visible })
          )
        )
      ),
    CompletedReveal: ($, { target, visible }) =>
      $.emit(PlaygroundEvents.RequestedJump({ target, visible })),
  },
  view: (h, model) => {
    const { source, theme, links } = h.props;
    const { paper, revision, height, failed } = model;
    const figure = h.figure
      .class("playground")
      .onMount(
        ObservePaper().pipe(
          Mount.map((next) => PlaygroundMessage.ObservedPaper({ paper: next }))
        )
      );
    if (paper === null) return figure;
    return figure.children(
      h.iframe
        .key(String(revision))
        .ref(Frame)
        .attr("title", "Interactive visual")
        // The sandbox must be in place before the frame has an address.
        .attr("sandbox", "allow-scripts")
        .attr("referrerpolicy", "no-referrer")
        .attr("loading", "lazy")
        .style({ height: height + "px" })
        .attr(
          "src",
          "/visual.html#" + encodeURIComponent(source.toWellFormed())
        )
        .onMount(ConnectVisual({ theme, paper })),
      h.div.class("play-actions").children(
        links?.parent !== undefined &&
          h.button
            .attr("type", "button")
            .on(
              "click",
              PlaygroundMessage.ClickedJump({ target: links.parent })
            )
            .children("← Previous"),
        links !== undefined &&
          links.children.length > 0 &&
          h.select
            .attr("aria-label", "Open revision")
            .on("change", ({ value }) =>
              PlaygroundMessage.ClickedJump({ target: value })
            )
            .value("")
            .children(
              h.option
                .attr("disabled", "")
                .attr("value", "")
                .children(`Revisions (${links.children.length})`),
              links.children.map(({ key, title }, index) =>
                h.option
                  .key(key)
                  .attr("value", key)
                  .children(
                    `${links.children.length - index}. ${title.slice(0, 60)}`
                  )
              )
            ),
        h.button
          .attr("type", "button")
          .on("click", PlaygroundMessage.ClickedAsk({ mode: "explain" }))
          .children("Ask about this state"),
        h.button
          .attr("type", "button")
          .on("click", PlaygroundMessage.ClickedAsk({ mode: "revise" }))
          .children("Revise"),
        h.button
          .attr("type", "button")
          .class("reset-visual")
          .attr("aria-label", "Reset")
          .attr("title", "Reset playground")
          .on("click", PlaygroundMessage.ClickedReset())
          .children(icon(h, "rotate-ccw", RotateCcw))
      ),
      failed &&
        h.small
          .attr("role", "status")
          .children(
            "This visual reported an error. Reset it or ask for a correction."
          )
    );
  },
});
