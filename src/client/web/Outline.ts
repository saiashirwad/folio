import { Command, Component, Mount, Subscription, UiSchema } from "@effect/ui";
import type { View as Ui } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Context, Effect, Layer, Schema } from "effect";

import { editorText } from "../../domain/markdown.ts";
import { Preferences } from "../../domain/preferences.ts";
import { authorOf, type Block } from "../../domain/tree.ts";
import { trail } from "../state/edit.ts";
import { Intent, perform } from "../state/intent.ts";
import {
  modelOf,
  playgroundLinksOf,
  promptPreview,
  type State,
  type View,
} from "../state/model.ts";
import {
  ApplyAppearance,
  backLevel,
  ChromeNoDeps,
  ChromeProps,
  CopyLink,
  FindReadingAnchor,
  JumpToSection,
  line,
  paletteOf,
  projectBar,
  projectSidebar,
  schemeOf,
  type ChromeIndex,
} from "./chrome/index.ts";
import { Drafts, ReviewCaret } from "./directEdit.ts";
import { Folio } from "./folio.ts";
import { AskOptions, Composer } from "./forms/index.ts";
import { icon } from "./icons.ts";
import { Theme } from "./rich/contract.ts";
import { isOpen, Row, type RowProps } from "./Row.ts";
import { Pick, TrackReader } from "./selection.ts";
import { Editor, ExampleRef, Prose, StateRef, ViewRef } from "./slots.ts";
import { RunDetails, Status, type Source } from "./Status.ts";

const AppMessage = UiSchema.TaggedEnum({
  ChangedState: { state: StateRef, view: ViewRef },
  // A control here or in a child asked the store for something.
  Requested: { intent: Intent },
  // From the passage menu, which closes once it is used.
  RequestedAboutPick: { intent: Intent },
  RequestedExample: { title: Schema.String },
  ChangedAppearance: { preferences: Preferences, scheme: Theme.fields.scheme },
  Review: { drafts: Drafts },
  UpdateBlock: { id: Schema.String, text: Schema.String },
  UpdateReplacement: { value: Schema.String },
  CancelReview: {},
  SaveReview: {},
  ChangedPick: { pick: Schema.NullOr(Pick) },
  // A press on the passage menu must not clear the passage it is about.
  PressedPick: {},
});
type AppMessage = typeof AppMessage.Type;

// The one place the tree is changed from the UI. The store outlives any view,
// so a request sent here is never cancelled by navigating away.
export class Perform extends Command.Service<Perform>()("folio/Perform", {
  args: { intent: Intent },
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const store = yield* Folio;
      return ({ intent }) => Effect.sync(() => perform(store.actions, intent));
    })
  );
}

const ClearTextSelection = Command.make("ClearTextSelection", {}, () =>
  Effect.sync(() => getSelection()?.removeAllRanges())
);

const AppDef = Html.component({
  name: "App",
  props: Schema.Struct({
    project: Schema.String,
    initial: StateRef,
    examples: Schema.Array(ExampleRef),
    // This device's preferences and color scheme at startup. The chrome owns
    // them afterwards and reports each change.
    preferences: Preferences,
    dark: Schema.Boolean,
    wide: Schema.Boolean,
  }),
  model: Schema.Struct({
    state: StateRef,
    // The part of the state the reader draws. Typing in the composer leaves it alone.
    view: ViewRef,
    // What the chrome draws, kept until the tree or the place in it changes.
    sidebar: ChromeProps.fields.sidebar,
    bar: ChromeProps.fields.bar,
    // What rich blocks draw with. The same object until the colors change.
    theme: Theme,
    drafts: Drafts,
    pick: Schema.NullOr(Pick),
  }),
  message: AppMessage,
});

const request = (intent: Intent) => AppMessage.Requested({ intent });

const indexOf = (v: View): ChromeIndex => ({
  tree: v,
  parent: v.parent,
  runningIds: v.runningIds,
});
// An editor or composer is open, so navigation waits for it.
const locked = (v: View) => !!v.composer || !!v.editing;
const sidebarOf = (v: View, props: typeof AppDef.props.Type) =>
  projectSidebar(indexOf(v), {
    focus: v.focus,
    examples: props.examples.map((example) => example.title),
    project: props.project,
  });
const barOf = (v: View) =>
  projectBar(indexOf(v), {
    focus: v.focus,
    layout: v.layout,
    locked: locked(v),
  });
const themeOf = (preferences: Preferences, scheme: Theme["scheme"]): Theme => ({
  palette: paletteOf(preferences, scheme),
  scheme,
});

const noSources: ReadonlyArray<Source> = [];
const sourcesOf = (v: View, b: Block): ReadonlyArray<Source> =>
  b.sources?.length
    ? b.sources.map((id) => ({ id, label: line(v.blocks[id], 36) }))
    : noSources;

// What every row of one render shares.
type Reading = {
  v: View;
  state: State;
  theme: Theme;
  selected: ReadonlySet<string>;
  editingAncestors: ReadonlySet<string>;
};
function rowProps(r: Reading, b: Block, depth: number): RowProps {
  const { v } = r;
  return {
    block:
      b.collapsed && r.editingAncestors.has(b.id)
        ? { ...b, collapsed: false }
        : b,
    depth,
    layout: v.layout,
    selected: r.selected.has(b.id),
    editing: v.editing === b.id,
    composing: v.composer?.mode === "ask" && v.composer.target === b.id,
    answered: v.blocks[b.children[0]]?.kind === "answer",
    sources: sourcesOf(v, b),
    theme: r.theme,
    links: playgroundLinksOf(v, b.id),
  };
}

type H = Parameters<Parameters<typeof AppDef.view>[0]>[0];
// The reader's mount reads the store, so its content needs the Folio.
type Out = Ui.Content<AppMessage, Folio>;

// Only the composer needs the current draft while previewing the prompt.
// Subscribe while open so the first preview also catches up with prior typing.
const FormMessage = UiSchema.TaggedEnum({
  Requested: { intent: Intent },
  ToggledPreview: { open: Schema.Boolean },
  ChangedPreview: { prompt: Schema.String },
});
const ComposerHost = Html.component({
  name: "ComposerHost",
  props: Schema.Struct({ state: StateRef }),
  model: Schema.Struct({
    preview: Schema.Boolean,
    prompt: Schema.optional(Schema.String),
  }),
  message: FormMessage,
  events: Intent,
}).make({
  init: () => ({ preview: false }),
  update: {
    Requested: ($, { intent }) => $.emit(intent),
    ToggledPreview: ($, { open }) =>
      $.evolve({ preview: open, prompt: undefined }),
    ChangedPreview: ($, { prompt }) => $.evolve({ prompt }),
  },
  subscriptions: ({ model }) =>
    model.preview
      ? [
          Subscription.direct<null, typeof FormMessage.Type, Folio>(
            "preview",
            undefined,
            null,
            (context, controls) => {
              const store = Context.get(context, Folio);
              const send = () =>
                controls.emit(
                  FormMessage.ChangedPreview({
                    prompt: promptPreview(store.get()),
                  })
                );
              return { close: store.subscribe(send), start: send };
            }
          ),
        ]
      : [],
  view: (h, { prompt }) => {
    const { state } = h.props;
    const c = state.composer!;
    return Composer(h, {
      props: {
        mode: c.mode,
        target: c.target,
        recovered: c.recovered,
        quote: c.quote,
        rewrite: c.rewrite,
        playground: c.playground,
        initialDraft: state.draft,
        picked:
          c.mode === "combine"
            ? state.selected.map((id) => ({
                id,
                label: line(state.blocks[id], 90),
              }))
            : [],
        provider: state.provider,
        model: modelOf(state),
        write: state.write,
        prompt,
      },
      onEmit: {
        UpdatedDraft: ({ draft }) => request(Intent.SetDraft({ text: draft })),
        RequestedSubmit: ({ draft }) => request(Intent.Submit({ draft })),
        RequestedCancel: () => request(Intent.Cancel()),
        RequestedOmitSnapshot: () => request(Intent.OmitSnapshot()),
        RequestedProvider: ({ provider }) =>
          request(Intent.SetProvider({ provider })),
        RequestedModel: ({ model }) => request(Intent.SetModel({ model })),
        RequestedWrite: ({ write }) => request(Intent.SetWrite({ write })),
        ToggledPreview: ({ open }) => FormMessage.ToggledPreview({ open }),
      },
    });
  },
});
function ComposerSlot(h: H, { state }: Reading) {
  return ComposerHost(h, {
    key: state.composer!.key,
    props: { state },
    onEmit: request,
  });
}

// One block as a list item: its row, then its branch.
function Item(h: H, r: Reading, id: string, depth: number): Out {
  const b = r.v.blocks[id];
  const props = rowProps(r, b, depth);
  const running = b.state === "running";
  return h.li
    .key(id)
    .class(running && "running")
    .attrs({
      "data-kind": b.kind,
      "data-heading": b.heading === undefined ? undefined : String(b.heading),
      "data-level": String(depth),
      "data-limit": r.v.layout !== "Steps" ? "true" : undefined,
      "data-list": b.marker,
      "data-indented": b.indented ? "true" : undefined,
    })
    .children(
      Row(h, { key: id, props, onEmit: request }),
      isOpen(props) &&
        (b.children.length > 0 || props.composing || running) &&
        Kids(h, r, id, props.composing, depth, false)
    );
}

function Kids(
  h: H,
  r: Reading,
  id: string,
  composing: boolean,
  depth: number,
  top: boolean
): Out {
  const { v } = r;
  const b = v.blocks[id];
  const last = v.blocks[b.children.at(-1) ?? ""];
  const reply = b.activity === "quiz" || b.activity === "brainstorm";
  return h.div.class("kids", top && "top").children(
    h.ul(
      composing &&
        h.li.key("asking").class("asking").children(ComposerSlot(h, r)),
      b.children.map((c) => {
        const child = v.blocks[c];
        if (!child) return null;
        const deeper =
          child.kind === "question" ||
          child.kind === "note" ||
          child.indented ||
          (b.marker && child.marker);
        return Item(h, r, c, depth + (deeper ? 1 : 0));
      }),
      reply &&
        !b.state &&
        last?.kind === "answer" &&
        !last.children.length &&
        v.composer?.target !== last.id &&
        h.li
          .key("respond")
          .class("respond")
          .children(
            h.button
              .class("word")
              .on("click", request(Intent.Ask({ id: last.id })))
              .children(b.activity === "quiz" ? "Answer" : "Respond")
          ),
      b.state === "running" &&
        !b.children.length &&
        h.li
          .key("pending")
          .class("pending")
          .attr("aria-label", "Working")
          .children(h.i, h.i, h.i)
    ),
    !top &&
      b.kind !== "answer" &&
      v.layout === "Steps" &&
      h.button
        .class("guide")
        .attrs({
          tabindex: "-1",
          "aria-label": "Fold branch",
          title: "Fold branch",
        })
        .on("click", request(Intent.Toggle({ id })))
  );
}

function Page(h: H, v: View, state: State, theme: Theme): Out {
  // Keep a live editor mounted through remote folds. Only the projection
  // opens these branches, so the shared fold takes effect when editing ends.
  const editingAncestors = new Set(
    v.editing ? trail(v.parent, v.editing).slice(0, -1) : []
  );
  const r: Reading = {
    v,
    state,
    theme,
    selected: new Set(v.selected),
    editingAncestors,
  };
  const { blocks, focus, composer } = v;
  const f = blocks[focus] as Block | undefined;
  const session = f?.kind === "root" && (f.settings || f.title);
  const back =
    v.layout === "Focus" && f
      ? backLevel(indexOf(v), trail(v.parent, focus))
      : undefined;
  const standalone = composer && composer.mode !== "ask";
  const asking = composer?.mode === "ask" && composer.target === focus;
  const heading = { role: "heading", "aria-level": "1" } as const;
  const links = playgroundLinksOf(v, focus);
  return h.div
    .class("page")
    .attr("data-layout", v.layout)
    .onMount(
      TrackReader().pipe(
        Mount.map((pick) =>
          pick && "drafts" in pick
            ? AppMessage.Review(pick)
            : AppMessage.ChangedPick({ pick })
        )
      )
    )
    .children(
      h.div.key("range").class("block-range").attr("aria-hidden", "true"),
      back &&
        h.button
          .class("back-level")
          .on("click", request(Intent.Zoom({ id: back.id })))
          .children("← " + back.label),
      standalone && ComposerSlot(h, r),
      f
        ? [
            h.header
              .key("head")
              .class("head")
              .attrs({
                "data-focus": focus,
                "data-kind": f.kind,
                "data-author": authorOf(f),
              })
              .children(
                f.quote && h.blockquote.class("quote").children(f.quote),
                v.editing === focus
                  ? Editor(h, request, f, true)
                  : session
                    ? h.div
                        .class("text")
                        .attrs(heading)
                        .children(f.title || line(f, 64))
                    : f.text
                      ? Prose(h, request, "head:" + focus, {
                          id: focus,
                          text: f.text,
                          class:
                            f.text.length > 120 || f.text.includes("\n")
                              ? "text long"
                              : "text",
                          level: 1,
                          theme,
                          links,
                        })
                      : h.div
                          .class("text")
                          .attrs(heading)
                          .children(h.p.class("blank").children("Untitled")),
                session &&
                  h.details
                    .key(focus)
                    .class("opening")
                    .children(
                      h.summary("Original prompt"),
                      h.div(f.text),
                      f.settings && RunDetails(h, f.settings)
                    ),
                Status(h, f, sourcesOf(v, f), request),
                v.editing !== focus &&
                  h.div.class("headtools").children(
                    AskOptions(h, {
                      key: focus,
                      props: { block: f, focused: true },
                      onEmit: request,
                    })
                  )
              ),
            f.summary && f.collapsed && !asking && !editingAncestors.has(focus)
              ? h.div
                  .key("summary")
                  .class("branch-summary")
                  .children(
                    Prose(h, request, "summary:" + focus, {
                      id: focus,
                      text: f.summary,
                      class: "prose",
                      theme,
                      links,
                    }),
                    h.button
                      .class("word")
                      .on("click", request(Intent.Toggle({ id: focus })))
                      .children("Show full branch")
                  )
              : Kids(h, r, focus, asking, 0, true),
            h.button
              .key("more")
              .class("more")
              .on("click", request(Intent.Add({ id: focus })))
              .children(
                f.children.length ? "Continue writing…" : "Start writing…"
              ),
          ]
        : !standalone &&
            h.div
              .class("none")
              .children(
                h.p("No outline here yet."),
                h.button
                  .class("send")
                  .on("click", request(Intent.NewRoot()))
                  .children(icon(h, "plus"), "New outline")
              ),
      v.selected.length > 0 &&
        h.div
          .class("selection")
          .attr("role", "status")
          .children(
            h.span(v.selected.length + " selected"),
            h.button
              .class("send")
              .disabled(v.selected.length < 2)
              .attr(
                "title",
                v.selected.length < 2
                  ? "Select at least two blocks"
                  : "Combine selected blocks"
              )
              .on("click", request(Intent.Combine()))
              .children(icon(h, "combine"), "Combine")
          )
    );
}

const stale = (v: View, drafts: Drafts) =>
  drafts.some(
    ({ id, source }) => !v.blocks[id] || editorText(v.blocks[id]) !== source
  );

function Review(h: H, v: View, drafts: Drafts): Out {
  const changed = stale(v, drafts);
  const { unmatched } = drafts[0];
  return h.dialog
    .class("review-edits")
    .attr("aria-label", "Edit selected blocks")
    .modal(true)
    .on("cancel", AppMessage.CancelReview())
    .children(
      h.strong("Edit selected blocks"),
      unmatched === undefined
        ? h.p(
            "Each field keeps its place in the outline, including its children."
          )
        : h.p(
            "This selection crosses Markdown syntax. Edit the source below to keep its formatting."
          ),
      unmatched !== undefined &&
        h.label.children(
          "Replacement to copy",
          h.textarea
            .attr("aria-label", "Replacement to copy")
            .value(unmatched)
            .onMount(ReviewCaret())
            .on("input", ({ value }) => AppMessage.UpdateReplacement({ value }))
        ),
      drafts.map(({ id, text }, i) =>
        h.textarea
          .key(id)
          .attrs({
            "aria-label": "Block " + (i + 1),
            rows: String(Math.min(10, text.split("\n").length + 1)),
          })
          .value(text)
          .onMount(ReviewCaret())
          .on("input", ({ value }) =>
            AppMessage.UpdateBlock({ id, text: value })
          )
      ),
      changed &&
        h.p
          .attr("role", "alert")
          .children(
            "A block changed elsewhere. Copy your edits before closing."
          ),
      h.footer(
        h.button.on("click", AppMessage.CancelReview()).children("Cancel"),
        h.button
          .class("send")
          .disabled(changed)
          .on("click", AppMessage.SaveReview())
          .children("Save changes")
      )
    );
}

function PickMenu(h: H, v: View, pick: Pick): Out {
  const about = (intent: Intent) => AppMessage.RequestedAboutPick({ intent });
  const b = v.blocks[pick.id] as Block | undefined;
  return h.div
    .class("pick")
    .style({ left: pick.x + "px", top: pick.y + "px" })
    .on("mousedown", AppMessage.PressedPick(), { preventDefault: true })
    .children(
      h.button
        .attr("data-action", "ask-quote")
        .on("click", about(Intent.Ask({ id: pick.id, quote: pick.quote })))
        .children(icon(h, "arrow-up"), "Ask"),
      b &&
        AskOptions(h, {
          key: pick.id,
          onEmit: about,
          props: {
            block: b,
            quote: pick.quote,
            multiple: pick.multiple,
            offset:
              b.text.slice(
                pick.offset,
                (pick.offset ?? 0) + pick.quote.length
              ) === pick.quote
                ? pick.offset
                : undefined,
          },
        }),
      h.button
        .attrs({ "data-action": "edit-quote", title: "Edit selection" })
        .children(icon(h, "pencil"), "Edit")
    );
}

export const AppNoDeps = AppDef.make({
  init: ({ props }) => ({
    state: props.initial,
    view: props.initial,
    sidebar: sidebarOf(props.initial, props),
    bar: barOf(props.initial),
    theme: themeOf(props.preferences, schemeOf(props.preferences, props.dark)),
    drafts: [],
    pick: null,
  }),
  update: {
    ChangedState: ($, { state, view }) => {
      const was = $.model.view;
      const previous = $.model.state;
      if (
        view.revision === was.revision &&
        view.focus === was.focus &&
        view.layout === was.layout &&
        view.editing === was.editing &&
        view.composer === was.composer &&
        view.selected === was.selected &&
        state.provider === previous.provider &&
        modelOf(state) === modelOf(previous) &&
        state.write === previous.write
      )
        return $.model;
      const changed = view.revision !== was.revision;
      const moved = changed || view.focus !== was.focus;
      const bar =
        moved || view.layout !== was.layout
          ? barOf(view)
          : locked(view) !== locked(was)
            ? { ...$.model.bar, locked: locked(view) }
            : $.model.bar;
      const current = bar.trail[0] ?? "";
      return $.evolve({
        state,
        view,
        sidebar: changed
          ? sidebarOf(view, $.props)
          : current !== $.model.sidebar.current
            ? { ...$.model.sidebar, current }
            : $.model.sidebar,
        bar,
      });
    },
    Requested: ($, { intent }) => $.run(Perform.make({ intent })),
    RequestedAboutPick: ($, { intent }) =>
      $.evolve({ pick: null })
        .run(Perform.make({ intent }))
        .run(ClearTextSelection.make().pipe(Command.asNoop)),
    RequestedExample: ($, { title }) => {
      const example = $.props.examples.find((e) => e.title === title);
      return example
        ? $.run(Perform.make({ intent: Intent.OpenExample({ example }) }))
        : $.model;
    },
    ChangedAppearance: ($, { preferences, scheme }) => {
      const theme = themeOf(preferences, scheme);
      const was = $.model.theme;
      return theme.palette === was.palette && scheme === was.scheme
        ? $.model
        : $.evolve({ theme });
    },
    Review: ($, { drafts }) => $.evolve({ drafts, pick: null }),
    UpdateBlock: ($, { id, text }) =>
      $.evolve({
        drafts: $.model.drafts.map((d) => (d.id === id ? { ...d, text } : d)),
      }),
    UpdateReplacement: ($, { value }) => {
      const [first, ...rest] = $.model.drafts;
      return $.evolve({ drafts: [{ ...first, unmatched: value }, ...rest] });
    },
    CancelReview: ($) => $.evolve({ drafts: [] }),
    SaveReview: ($) => {
      const { drafts, view } = $.model;
      if (stale(view, drafts)) return $.model;
      const edits = drafts
        .filter((d) => d.source !== d.text)
        .map(({ id, text }) => ({ id, text }));
      return $.evolve({ drafts: [] }).run(
        Perform.make({ intent: Intent.EditMany({ edits }) })
      );
    },
    ChangedPick: ($, { pick }) => $.evolve({ pick }),
    PressedPick: ($) => $.model,
  },
  subscriptions: () => [
    // Attached directly, so a change is on screen in the task that made it:
    // a key pressed right after a click must find the click applied.
    Subscription.direct<null, AppMessage, Folio>(
      "store",
      undefined,
      null,
      (context, controls) => {
        const store = Context.get(context, Folio);
        const send = () =>
          controls.emit(
            AppMessage.ChangedState({ state: store.get(), view: store.view() })
          );
        // `start` catches up on anything that changed before this listened.
        return { close: store.subscribe(send), start: send };
      }
    ),
  ],
  view: (h, model) => {
    const { state, view: v } = model;
    return ChromeNoDeps(h, {
      props: {
        sidebar: model.sidebar,
        bar: model.bar,
        provider: state.provider,
        model: modelOf(state),
        initialPreferences: h.props.preferences,
        initialDark: h.props.dark,
        initialWide: h.props.wide,
      },
      slots: {
        page: h.lazy(Page, v, state, model.theme),
        overlay: model.drafts.length
          ? Review(h, v, model.drafts)
          : model.pick && PickMenu(h, v, model.pick),
      },
      onEmit: {
        RequestedZoom: ({ id }) => request(Intent.Zoom({ id })),
        RequestedNewTopic: () => request(Intent.NewRoot()),
        RequestedArchive: ({ id }) => request(Intent.Archive({ id })),
        RequestedExample: ({ title }) => AppMessage.RequestedExample({ title }),
        RequestedLayout: ({ _tag, ...layout }) =>
          request(Intent.SwitchLayout(layout)),
        RequestedProvider: ({ provider }) =>
          request(Intent.SetProvider({ provider })),
        RequestedModel: ({ model: next }) =>
          request(Intent.SetModel({ model: next })),
        ChangedAppearance: ({ preferences, scheme }) =>
          AppMessage.ChangedAppearance({ preferences, scheme }),
      },
    });
  },
});

// What the frame and the reader run. Tests provide their own.
export const App = AppNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(
      Perform.layer,
      ApplyAppearance.layer,
      CopyLink.layer,
      FindReadingAnchor.layer,
      JumpToSection.layer
    )
  )
);
