import assert from "node:assert/strict";
import test from "node:test";

import { Component } from "@effect/ui";
import {
  HtmlLocator,
  HtmlPlay,
  TestMediaQueries,
} from "@effect/ui/html/testing";
import { Locator, TestHost } from "@effect/ui/testing";
import { Effect, Layer, Stream, type Scope } from "effect";

import { defaultModels } from "../src/client/state/session.ts";
import { createStore, type Store } from "../src/client/state/store.ts";
import {
  ApplyAppearance,
  CopyLink,
  dark,
  FindReadingAnchor,
  JumpToSection,
  StoredPreferences,
  wide,
} from "../src/client/web/chrome/index.ts";
import { Folio } from "../src/client/web/folio.ts";
import { AppNoDeps, Perform } from "../src/client/web/Outline.ts";
import type { Example } from "../src/domain/example.ts";
import { defaults } from "../src/domain/preferences.ts";
import { insert, type Tree } from "../src/domain/tree.ts";

// root ─ a ─ a1
//      ├ b
//      └ c
function setup(grow?: (tree: Tree) => void) {
  const tree: Tree = { blocks: {}, roots: [] };
  insert(tree, "root", "Topic", undefined, "root");
  insert(tree, "answer", "First", "root", "a");
  insert(tree, "answer", "Nested", "a", "a1");
  insert(tree, "answer", "Second", "root", "b");
  insert(tree, "answer", "Third", "root", "c");
  grow?.(tree);
  return createStore(
    "/project",
    {
      tree,
      focus: "root",
      active: "a",
      provider: "codex",
      models: defaultModels,
    },
    {
      stop: () => Effect.void,
      confirm: () => true,
      alert() {},
      reveal() {},
      scrollTop: () => 0,
      scrollTo() {},
    }
  );
}
const row = (id: string) => Locator.attr("data-block", id);
const button = (name: string | RegExp) => HtmlLocator.role("button", { name });
const field = (name: string) => HtmlLocator.role("textbox", { name });
const side = (name: string) =>
  Locator.inside(Locator.className("side"), button(name));

const example: Example = {
  title: "A worked example",
  followUpAt: "Body",
  markdown: "Body text\n---\nWhy?\nBecause.",
};

// The reader with the browser's part of the frame replaced: `anchor` is the row
// being read when Focus is picked, and `applied` collects each scheme drawn.
function reader(anchor: string | null, applied: string[]) {
  return AppNoDeps.pipe(
    Component.provide(
      Layer.mergeAll(
        Perform.layer,
        ApplyAppearance.toLayer(({ scheme }) =>
          Effect.sync(() => void applied.push(scheme))
        ),
        CopyLink.toLayer(({ id }) =>
          Effect.succeed({ _tag: "CopiedLink" as const, id })
        ),
        FindReadingAnchor.toLayer(() =>
          Effect.succeed({ _tag: "FoundReadingAnchor" as const, anchor })
        ),
        JumpToSection.toLayer(() =>
          Effect.succeed({ _tag: "CompletedJump" as const })
        )
      )
    )
  );
}
const mount = (store: Store, anchor: string | null = null) => {
  const applied: string[] = [];
  return HtmlPlay.make(reader(anchor, applied), {
    project: "/project",
    initial: store.get(),
    examples: [example],
    preferences: defaults,
    dark: false,
    wide: false,
  }).pipe(Effect.map((play) => ({ play, applied })));
};
const run = <A, E>(
  store: Store,
  program: Effect.Effect<
    A,
    E,
    Folio | TestHost.TestHost | TestMediaQueries.TestMediaQueries | Scope.Scope
  >
) =>
  program.pipe(
    Effect.scoped,
    Effect.provide(
      Layer.succeed(Folio, store).pipe(
        Layer.provideMerge(
          Layer.mergeAll(TestHost.layer(), TestMediaQueries.layer)
        )
      )
    ),
    Effect.runPromise
  );

test("the reader follows the store and draws only the rows that changed", () => {
  const store = setup();
  const { actions } = store;
  return run(
    store,
    Effect.gen(function* () {
      const { play } = yield* mount(store);
      // The rows whose props changed since the last call.
      let seen = 0;
      const redrawn = () => {
        const log = play.root.log();
        const paths = log
          .slice(seen)
          .filter((entry) => entry._tag === "PropsChanged")
          .map((entry) => /Row\[([^\]]+)\]$/.exec(entry.path)?.[1])
          .filter((id) => id !== undefined);
        seen = log.length;
        return paths.toSorted();
      };
      yield* play.expect(row("a")).toHaveText(/First/);
      yield* play.expect(Locator.className("active")).toHaveText(/First/);
      redrawn();

      // Moving the cursor touches the row it left and the row it reached.
      const blocks = store.view().blocks;
      const nested = blocks.a1;
      let reads = 0;
      Object.defineProperty(blocks, "a1", {
        configurable: true,
        get() {
          reads++;
          return nested;
        },
      });
      actions.cursor("b");
      yield* play.expect(Locator.className("active")).toHaveText(/Second/);
      assert.equal(reads, 0);
      assert.deepEqual(redrawn(), []);
      Object.defineProperty(blocks, "a1", {
        configurable: true,
        writable: true,
        value: nested,
      });

      // Typing a request draws no row again.
      actions.newRoot();
      yield* TestHost.settle;
      redrawn();
      yield* play.type(field("New topic"), "A longer question");
      assert.equal(store.get().draft, "A longer question");
      assert.deepEqual(redrawn(), []);
      actions.cancel();
      yield* TestHost.settle;

      // An edit draws its own row. Its neighbours keep theirs.
      redrawn();
      actions.edit("c", "Changed");
      yield* play.expect(row("c")).toHaveText(/Changed/);
      assert.deepEqual(redrawn(), ["c"]);

      // A row's controls reach the store, and the fold hides the branch.
      yield* play.click(Locator.inside(row("a"), Locator.className("fold")));
      assert.equal(store.get().blocks.a.collapsed, true);
      yield* play.expect(row("a1")).toBeAbsent();
      yield* play.click(
        Locator.inside(row("b"), Locator.className("zoom-block"))
      );
      assert.equal(store.get().focus, "b");
      yield* play.expect(Locator.className("head")).toHaveText(/Second/);
      yield* play.expect(row("c")).toBeAbsent();

      // A tree from another device replaces what is shown.
      const remote: Tree = { blocks: {}, roots: [] };
      insert(remote, "root", "Elsewhere", undefined, "other");
      insert(remote, "question", "Still going", "other", "q").state = "running";
      actions.replaceTree(remote);
      yield* play.expect(Locator.className("head")).toHaveText(/Elsewhere/);
      yield* play.expect(row("q")).toHaveText(/working/);
    })
  );
});

test("reopening on the same block clears discarded drafts but omitting state keeps them", () => {
  const store = setup();
  const { actions } = store;
  actions.ask("a", "Fir");
  return run(
    store,
    Effect.gen(function* () {
      const { play } = yield* mount(store);
      const ask = field("Ask about this branch");
      yield* play.type(ask, "First question");
      actions.ask("a", "rst");
      yield* play.expect(ask).toHaveValue("");
      yield* play.type(ask, "Second question");
      actions.ask("a", undefined, { mode: "explain", values: [["n", "2"]] });
      const playground = field("Ask about this state");
      yield* play.expect(playground).toHaveValue("");
      yield* play.type(playground, "Keep me");
      actions.omitSnapshot();
      yield* play.expect(playground).toHaveValue("Keep me");
      yield* play.expect(Locator.className("source-only")).toExist();
      actions.ask("a", undefined, { mode: "explain", values: [] });
      yield* play.expect(playground).toHaveValue("");
    })
  );
});

test("typing keeps the article untouched and preview follows the draft", () => {
  const store = setup();
  store.actions.newRoot();
  return run(
    store,
    Effect.gen(function* () {
      const { play } = yield* mount(store);
      const blocks = store.get().blocks;
      const nested = blocks.a1;
      let reads = 0;
      Object.defineProperty(blocks, "a1", {
        get() {
          reads++;
          return nested;
        },
      });
      let writes = 0;
      const stop = store.changes(() => {
        writes++;
      });
      const topic = field("New topic");
      yield* play.type(topic, "First draft");
      assert.equal(reads, 0);
      yield* play.click(button("Request options"));
      yield* play.fire(
        Locator.inside(
          Locator.className("request-options"),
          Locator.tag("details")
        ),
        "toggle",
        { open: true }
      );
      yield* play.expect(Locator.tag("pre")).toHaveText(/First draft/);
      yield* play.type(topic, "Updated draft");
      yield* play.expect(Locator.tag("pre")).toHaveText(/Updated draft/);
      stop();
      assert.equal(writes, 0);
      assert.equal(reads, 0);
    })
  );
});

test("the frame, the forms and the theme are wired to the store", () => {
  // other
  // root ─ a ─ a1
  //      ├ b
  //      └ c ─ q ─ qa
  const store = setup((tree) => {
    insert(tree, "question", "Why third?", "c", "q");
    insert(tree, "answer", "Because.", "q", "qa");
    insert(tree, "root", "Other topic", undefined, "other");
    tree.roots.reverse();
  });
  const { actions } = store;
  const state = () => store.get();
  return run(
    store,
    Effect.gen(function* () {
      const { play, applied } = yield* mount(store, "qa");
      const head = Locator.className("head");

      // Sidebar: sessions, examples and the archive.
      yield* play.click(side("Other topic"));
      assert.equal(state().focus, "other");
      yield* play.expect(head).toHaveText(/Other topic/);
      yield* play.click(side(example.title));
      const opened = state().focus;
      assert.equal(state().blocks[opened].example, example.title);
      // Once opened it is a session, no longer an offer.
      yield* play.expect(Locator.className("samples")).toBeAbsent();
      yield* play.click(side("Archive " + example.title));
      assert.equal(state().blocks[opened].archived, true);
      yield* play.click(side("Topic"));
      assert.equal(state().focus, "root");

      // Bar: section navigation and the Focus round trip.
      actions.zoom("b");
      yield* play.click(button("Next sibling"));
      assert.equal(state().focus, "c");
      yield* play.click(button("Parent"));
      assert.equal(state().focus, "root");
      const layout = HtmlLocator.role("combobox", { name: "Reply layout" });
      yield* play.change(layout, "Focus");
      assert.deepEqual(
        [state().layout, state().focus, state().active],
        ["Focus", "q", "q"]
      );
      yield* play.change(layout, "Steps");
      assert.deepEqual(
        [state().layout, state().focus, state().active],
        ["Steps", "root", "q"]
      );

      // Editor: typing stays in the field until a key commits it.
      actions.edit("b");
      yield* play.expect(layout).toHaveAttribute("disabled");
      yield* play.type(field("Edit block"), "Second, revised");
      assert.equal(state().blocks.b.text, "Second");
      yield* play.keydown(field("Edit block"), "Enter");
      assert.equal(state().blocks.b.text, "Second, revised");
      const sibling = state().editing!;
      assert.equal(state().parent.get(sibling), state().parent.get("b"));
      yield* play.keydown(field("Edit block"), "Escape");
      assert.equal(state().editing, null);
      assert.equal(state().blocks[sibling], undefined);
      yield* play.expect(layout).toHaveAttribute("disabled", false);

      // Ask options: a rewrite opens the composer on its block.
      yield* play.click(Locator.inside(row("b"), button("Block actions")));
      yield* play.click(Locator.inside(row("b"), button(/^Rewrite…/)));
      assert.equal(state().composer?.rewrite?.source, "Second, revised");
      yield* play.expect(field("Rewrite block")).toExist();
      yield* play.click(button("Cancel"));
      assert.equal(state().composer, null);

      // Restore a previous version, then inspect the revision created by restoring it.
      yield* play.click(Locator.inside(row("b"), button("Block actions")));
      yield* play.click(button("Version history"));
      yield* play
        .expect(Locator.className("history"))
        .toHaveText(/Second, revised/);
      yield* play.click(button("Restore version"));
      assert.equal(state().blocks.b.text, "Second");
      assert.equal(state().blocks.b.history?.[0].text, "Second, revised");
      yield* play.expect(Locator.className("history")).toBeAbsent();

      // Composer: draft, request options and submit.
      yield* play.click(Locator.inside(row("a"), button("Block actions")));
      yield* play.click(
        Locator.inside(row("a"), Locator.attr("data-action", "ask"))
      );
      const ask = field("Ask about this branch");
      yield* play.type(ask, "What follows?");
      assert.equal(state().draft, "What follows?");
      yield* play.click(button("Request options"));
      yield* play.click(HtmlLocator.role("radio", { name: "OpenCode Go" }));
      assert.equal(state().provider, "go");
      yield* play.click(HtmlLocator.role("radio", { name: "Codex" }));
      yield* play.click(HtmlLocator.role("checkbox"));
      assert.equal(state().write, true);
      yield* play.keydown(ask, "Enter");
      const asked = state().blocks[state().blocks.a.children[0]];
      assert.equal(asked.text, "What follows?");
      assert.equal(asked.state, "running");
      assert.deepEqual(asked.settings, {
        provider: "codex",
        model: defaultModels.codex,
        write: true,
      });
      assert.equal(state().composer, null);
      yield* play.expect(row(asked.id)).toHaveText(/working/);

      // Settings: the model reaches the store and the theme reaches the rows.
      yield* play.click(side("Settings"));
      yield* play.click(button("Dark"));
      assert.equal(applied.at(-1), "dark");
      const themed = play.root
        .log()
        .findLast(
          (entry) =>
            entry._tag === "PropsChanged" && entry.path.endsWith("Row[b]")
        );
      assert.equal(
        (themed as { props: { theme: { scheme: string } } }).props.theme.scheme,
        "dark"
      );
      yield* play.click(button("Light"));
      yield* TestMediaQueries.set(dark, true);
      assert.equal(applied.at(-1), "light");
      yield* play.click(button("Agents"));
      yield* play.type(field("Model"), "another-model");
      assert.equal(state().models.codex, "another-model");
    })
  );
});

test("sidebar choices dismiss the overlay, desktop navigation keeps it open", () => {
  const store = setup((tree) => {
    insert(tree, "root", "Other", undefined, "other");
  });
  return run(
    store,
    Effect.gen(function* () {
      const { play } = yield* mount(store);
      const toggle = button("Toggle outlines");
      const closed = () =>
        play.expect(toggle).toHaveAttribute("aria-expanded", "false");
      yield* closed();
      const choose = (target: Locator.Locator) =>
        Effect.gen(function* () {
          yield* play.click(toggle);
          yield* play.expect(toggle).toHaveAttribute("aria-expanded", "true");
          yield* play.click(target);
          yield* closed();
        });

      yield* choose(button("Close outlines"));
      yield* choose(side("Other"));
      assert.equal(store.get().focus, "other");
      yield* choose(side("New topic"));
      yield* play.expect(field("New topic")).toExist();
      yield* play.click(button("Cancel"));
      yield* choose(side(example.title));
      assert.equal(
        store.get().blocks[store.get().focus].example,
        example.title
      );
      yield* TestMediaQueries.set(wide, true);
      yield* play.click(side("Topic"));
      yield* play.expect(toggle).toHaveAttribute("aria-expanded", "true");
      yield* play.click(side("Settings"));
      yield* TestMediaQueries.set(wide, false);
      yield* play.expect(Locator.className("side-open")).toBeAbsent();
      yield* play.expect(Locator.tag("dialog")).toExist();
    })
  );
});

test("stored preferences override the system scheme in the mounted reader", () => {
  const store = setup();
  return run(
    store,
    Effect.gen(function* () {
      yield* TestMediaQueries.set(dark, true);
      const { play, applied } = yield* mount(store);
      yield* play.click(button("Settings"));
      yield* play
        .expect(button("Light"))
        .toHaveAttribute("aria-pressed", "true");
      assert.equal(applied.at(-1), "light");
    }).pipe(
      Effect.provideService(
        StoredPreferences,
        Stream.make({ ...defaults, mode: "light" })
      )
    )
  );
});

test("cancelling Combine keeps the selection and writes no new session", () => {
  const store = setup();
  return run(
    store,
    Effect.gen(function* () {
      const { play } = yield* mount(store);
      store.actions.select("a");
      yield* play.expect(button("Combine")).toBeDisabled();
      store.actions.select("b");
      yield* play.click(button("Combine"));
      const draft = field("Combine 2 blocks");
      assert.match(store.get().draft, /Bring these ideas together/);
      yield* play.expect(draft).toHaveValue(store.get().draft);
      yield* play.keydown(draft, "Escape");
      yield* play.expect(draft).toBeAbsent();
      yield* play
        .expect(Locator.className("selection"))
        .toHaveText(/2 selected/);
      assert.deepEqual(store.get().roots, ["root"]);
      store.actions.clearSelection();
      yield* play.expect(Locator.className("selection")).toBeAbsent();
    })
  );
});
