// @effect-diagnostics experimentalApiUsage:off -- @effect/ui is experimental.
// The parent forms-smoke.ts mounts: it owns every controlled value the forms
// ask for, as the app will, and records what they report.
import "../src/client/web/style.css";
import "../src/client/web/forms/forms.css";
import { UiSchema } from "@effect/ui";
import { BrowserHost, Html } from "@effect/ui/html";
import { Effect, Schema } from "effect";

import {
  AskOptions,
  AskOptionsEvents,
  AskOptionsProps,
  Composer,
  ComposerEvents,
  ComposerProps,
  Editor,
  EditorEvents,
  EditorProps,
} from "../src/client/web/forms/index.ts";

const Scene = Schema.Struct({
  editor: Schema.optional(EditorProps),
  composer: Schema.optional(ComposerProps),
  ask: Schema.optional(AskOptionsProps),
  keepOnRemove: Schema.optional(Schema.Boolean),
});
export type Scene = typeof Scene.Type;

const Message = UiSchema.TaggedEnum({
  Editor: { event: Schema.Union(Object.values(EditorEvents.cases)) },
  Composer: { event: Schema.Union(Object.values(ComposerEvents.cases)) },
  Ask: { event: Schema.Union(Object.values(AskOptionsEvents.cases)) },
  Replaced: { scene: Scene },
});

const prompt = (draft: string, composer: ComposerProps) =>
  `${composer.provider} ${composer.write}: ${draft}`;

const Harness = Html.component({
  name: "Harness",
  props: Schema.Struct({ scene: Scene }),
  model: Schema.Struct({
    scene: Scene,
    draft: Schema.String,
    log: Schema.Array(Schema.Unknown),
  }),
  message: Message,
}).make({
  init: ($) => ({
    scene: $.props.scene,
    draft: $.props.scene.composer?.initialDraft ?? "",
    log: [],
  }),
  update: {
    Replaced: ($, { scene }) => $.evolve({ scene }),
    Editor: ($, { event }) => {
      const scene = EditorEvents.match(event, {
        UpdatedDraft: () => $.model.scene,
        RequestedCommit: () => ({ ...$.model.scene, editor: undefined }),
        RequestedCancel: () => ({ ...$.model.scene, editor: undefined }),
        RequestedRemove: () =>
          $.model.scene.keepOnRemove
            ? $.model.scene
            : { ...$.model.scene, editor: undefined },
      });
      return $.evolve({ scene, log: (log) => [...log, event] });
    },
    Composer: ($, { event }) => {
      const { composer } = $.model.scene;
      const log = [...$.model.log, event];
      if (!composer) return $.evolve({ log });
      const change = (fields: Partial<ComposerProps>) => ({
        ...$.model.scene,
        composer: { ...composer, ...fields },
      });
      const scene = ComposerEvents.match(event, {
        UpdatedDraft: ({ draft }) =>
          composer.prompt === undefined
            ? $.model.scene
            : change({ prompt: prompt(draft, composer) }),
        ToggledPreview: ({ open }) =>
          change({
            prompt: open ? prompt($.model.draft, composer) : undefined,
          }),
        RequestedProvider: ({ provider }) => change({ provider, write: false }),
        RequestedModel: ({ model }) => change({ model }),
        RequestedWrite: ({ write }) => change({ write }),
        RequestedOmitSnapshot: () =>
          change({
            playground: composer.playground && {
              ...composer.playground,
              values: [],
            },
          }),
        RequestedCancel: () => ({ ...$.model.scene, composer: undefined }),
        RequestedSubmit: () => ({ ...$.model.scene, composer: undefined }),
      });
      const draft = event._tag === "UpdatedDraft" ? event.draft : $.model.draft;
      return $.set({ scene, draft, log });
    },
    Ask: ($, { event }) => $.evolve({ log: (log) => [...log, event] }),
  },
  view: (h, model) => {
    const { editor, composer, ask } = model.scene;
    const options =
      ask &&
      AskOptions(h, {
        key: ask.block.id + (ask.quote ?? ""),
        props: ask,
        onEmit: {
          RequestedExplore: (event) => Message.Ask({ event }),
          RequestedRewrite: (event) => Message.Ask({ event }),
        },
      });
    const editorEvent = (event: EditorEvents) => Message.Editor({ event });
    const composerEvent = (event: ComposerEvents) =>
      Message.Composer({ event });
    return h.main.children(
      h.button.attrs({ type: "button", id: "outside" }).children("Outside"),
      h.p.class("text").attr("id", "passage").children("Select this passage"),
      editor &&
        h.div.class("row").children(
          h.div.class("body").children(
            Editor(h, {
              key: editor.id,
              props: editor,
              onEmit: {
                UpdatedDraft: editorEvent,
                RequestedCommit: editorEvent,
                RequestedCancel: editorEvent,
                RequestedRemove: editorEvent,
              },
            })
          )
        ),
      composer &&
        Composer(h, {
          // One instance until the parent starts another composer session.
          key: "composer",
          props: composer,
          onEmit: {
            UpdatedDraft: composerEvent,
            RequestedSubmit: composerEvent,
            RequestedCancel: composerEvent,
            RequestedOmitSnapshot: composerEvent,
            RequestedProvider: composerEvent,
            RequestedModel: composerEvent,
            RequestedWrite: composerEvent,
            ToggledPreview: composerEvent,
          },
        }),
      // The two places the app puts Ask options, for their toolbar styles.
      options &&
        (ask.quote
          ? h.div
              .class("pick")
              .style({ left: "200px", top: "300px" })
              .on("mousedown", () => Message.Replaced({ scene: model.scene }), {
                preventDefault: true,
              })
              .children(
                h.button.attr("type", "button").children("Ask"),
                options,
                h.button.attr("type", "button").children("Start outline")
              )
          : h.div
              .class("row")
              .children(
                h.div.class("body").children("A block with a toolbar"),
                h.div.class("tools").children(options)
              )),
      h.pre
        .attr("id", "log")
        .attr("hidden", "")
        .children(JSON.stringify(model.log))
    );
  },
});

declare global {
  interface Window {
    scene: Scene;
    replace: (scene: Scene) => void;
  }
}

Effect.runFork(
  Effect.scoped(
    Effect.gen(function* () {
      const root = yield* BrowserHost.mountEffect(
        Harness,
        { scene: window.scene },
        document.querySelector("#root")!
      );
      window.replace = (scene) => root.send(Message.Replaced({ scene }));
      return yield* Effect.never;
    })
  )
);
