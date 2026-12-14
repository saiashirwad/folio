// An in-memory host for the chrome, for the browser test. It is also the
// smallest example of wiring the chrome to a workspace.
import { UiSchema } from "@effect/ui";
import { BrowserHost, Html, HtmlSubscription } from "@effect/ui/html";
import { Effect, Layer, Schema } from "effect";

import { examples } from "../../src/client/web/chrome/examples.ts";
import {
  Chrome,
  ChromeEvents,
  wide,
  dark,
  projectBar,
  projectSidebar,
  restoreAppearance,
  type Layout,
} from "../../src/client/web/chrome/index.ts";
import { addExample } from "../../src/domain/example.ts";
import { indexTree } from "../../src/domain/indexed.ts";
import { insert, visible, type Tree } from "../../src/domain/tree.ts";

import "../../src/client/web/reading-map.css";
import "../../src/client/web/settings.css";
import "../../src/client/web/style.css";

const tree: Tree = { roots: [], blocks: {} };
// Enough sessions to scroll the sidebar. insert() puts new ones first.
for (let n = 40; n > 0; n--)
  insert(tree, "root", "Session " + n, undefined, "session-" + n);
insert(tree, "root", "Long article", undefined, "article");
for (let s = 1; s <= 8; s++) {
  insert(tree, "note", "Section " + s, "article", "s" + s).heading = 2;
  for (let p = 1; p <= 4; p++)
    insert(
      tree,
      "note",
      `Paragraph ${p} of section ${s}. `.repeat(12),
      "s" + s,
      `s${s}p${p}`
    );
}

const initialPreferences = restoreAppearance();
const initialWide = matchMedia(wide).matches;
const initialDark = matchMedia(dark).matches;
const state = {
  focus: "article",
  layout: initialPreferences.layout as Layout,
  provider: "codex" as "codex" | "go",
  model: "gpt-6.3-astra",
};
const events: unknown[] = [];
Object.assign(window, { harness: { state, events, tree } });

function handle(event: typeof ChromeEvents.Type) {
  events.push(event);
  switch (event._tag) {
    case "RequestedZoom":
      state.focus = event.id;
      break;
    case "RequestedArchive":
      tree.blocks[event.id].archived = !tree.blocks[event.id].archived;
      break;
    case "RequestedExample":
      state.focus = addExample(
        tree,
        examples.find((example) => example.title === event.title)!
      );
      break;
    case "RequestedLayout":
      state.layout = event.layout;
      if (event.restore) state.focus = event.restore.zoom;
      break;
    case "RequestedProvider":
      state.provider = event.provider;
      break;
    case "RequestedModel":
      state.model = event.model;
      break;
    case "ChangedAppearance":
    case "RequestedNewTopic":
      break;
  }
}

// Grows the open article, so the reading map's stops change while mounted.
function addSection() {
  insert(tree, "note", "Added section", "article", "added").heading = 2;
}

const AppMessage = UiSchema.TaggedEnum({
  Handled: { event: Schema.Unknown },
});
const forward = (event: typeof ChromeEvents.Type) =>
  AppMessage.Handled({ event });

const App = Html.component({
  name: "Harness",
  model: Schema.Struct({ revision: Schema.Finite }),
  message: AppMessage,
}).make({
  init: () => ({ revision: 0 }),
  update: ($, { event }) => {
    handle(event as typeof ChromeEvents.Type);
    return { revision: $.model.revision + 1 };
  },
  // Lets the browser test start somewhere the chrome has no link to.
  subscriptions: () => [
    HtmlSubscription.onCustomEvent("harness:zoom", ({ detail }) =>
      forward(ChromeEvents.RequestedZoom({ id: String(detail) }))
    ),
    HtmlSubscription.onCustomEvent("harness:grow", () => {
      addSection();
      return forward(ChromeEvents.RequestedZoom({ id: state.focus }));
    }),
  ],
  view: (h) => {
    const index = indexTree(tree);
    const { focus, layout } = state;
    return h.div.children(
      Chrome(h, {
        props: {
          sidebar: projectSidebar(index, {
            focus,
            examples: examples.map((example) => example.title),
            project: "/work/folio",
          }),
          bar: projectBar(index, { focus, layout, locked: false }),
          provider: state.provider,
          model: state.model,
          initialPreferences,
          initialWide,
          initialDark,
        },
        slots: {
          page: h.div
            .class("page")
            .attr("data-layout", layout)
            .children(
              visible(tree, focus).map((id) =>
                h.div
                  .key(id)
                  .class("row", id === focus && "active")
                  .attrs({ id: `folio-row-${id}`, "data-block": id })
                  .children(h.p(tree.blocks[id].text))
              )
            ),
        },
        onEmit: {
          RequestedZoom: forward,
          RequestedNewTopic: forward,
          RequestedArchive: forward,
          RequestedExample: forward,
          RequestedLayout: forward,
          RequestedProvider: forward,
          RequestedModel: forward,
          ChangedAppearance: forward,
        },
      })
    );
  },
});

Layer.launch(BrowserHost.mount(App, {}, document.querySelector("#root")!)).pipe(
  Effect.runFork
);
