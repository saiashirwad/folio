// Store observations for store.spock. See docs/spock.md.
import assert from "node:assert/strict";

import { Effect } from "effect";

import { defaultModels } from "../../src/client/state/session.ts";
import {
  createStore,
  type Ports,
  type Store,
} from "../../src/client/state/store.ts";
import {
  authorOf,
  insert,
  intact,
  visible,
  type Tree,
} from "../../src/domain/tree.ts";

const cursors = { r: "Root", a: "Branch", a1: "Leaf", b: "Other" } as const;

// What sync hands over: its own dictionary and the blocks it touched.
function arrive(store: Store, change: (blocks: Tree["blocks"]) => string[]) {
  const { roots, blocks } = store.get();
  const next = { ...blocks };
  const touched = change(next);
  store.actions.replaceTree(
    { roots, blocks: next },
    touched.length ? new Set(touched) : undefined
  );
}

const steps = {
  walk_in: ({ actions }) => actions.cursor("a1"),
  walk_out: ({ actions }) => actions.cursor("r"),
  fold: ({ actions }) => actions.toggle("a"),
  select: ({ actions }) => actions.select("a1"),
  edit: ({ actions }) => actions.edit("a1"),
  untouched_blur: ({ actions }, initial: string) => actions.edit("a1", initial),
  commit: ({ actions }) => actions.edit("a1", "Changed here"),
  ask: ({ actions }) => actions.ask("a1"),
  type_text: ({ actions }) => actions.setDraft(" Why? "),
  allow_write: ({ actions }) => actions.setWrite(true),
  cancel: ({ actions }) => actions.cancel(),
  remove: ({ actions }) => actions.remove("a"),
  folded_elsewhere: (store) =>
    arrive(store, (blocks) => {
      blocks.a = { ...blocks.a, collapsed: true };
      return ["a"];
    }),
  removed_elsewhere: (store) =>
    arrive(store, (blocks) => {
      delete blocks.a;
      delete blocks.a1;
      blocks.r = { ...blocks.r, children: ["b"] };
      return ["a", "a1", "r"];
    }),
  edited_elsewhere: (store) =>
    arrive(store, (blocks) => {
      blocks.a1 = { ...blocks.a1, text: `${blocks.a1.text}.` };
      return ["a1"];
    }),
  refreshed: (store) => arrive(store, () => []),
} satisfies Record<string, (store: Store, initial: string) => void>;
type Action = keyof typeof steps;
const remote = new Set<Action>([
  "folded_elsewhere",
  "removed_elsewhere",
  "edited_elsewhere",
  "refreshed",
]);

function project() {
  const tree: Tree = { blocks: {}, roots: [] };
  insert(tree, "root", "Topic", undefined, "r");
  insert(tree, "answer", "Branch", "r", "a");
  insert(tree, "answer", "Leaf", "a", "a1");
  insert(tree, "answer", "Sibling", "r", "b");
  const ports: Ports = {
    stop: () => Effect.void,
    confirm: () => true,
    alert: (message) => assert.fail(message),
    reveal() {},
    scrollTop: () => 0,
    scrollTo() {},
  };
  return createStore(
    "/project",
    { tree, focus: "r", active: "a", provider: "codex", models: defaultModels },
    ports
  );
}

function observe(name: string, schedule: Action[]) {
  const store = project();
  let sent = 0;
  store.changes(() => sent++);
  // A survivor: no repair may drop it from the selection.
  store.actions.select("b");

  function state() {
    const s = store.get();
    assert.ok(intact(s));
    assert.equal(s.focus, "r");
    assert.ok(visible(s, s.focus).includes(s.active));
    assert.equal(s.selected.includes("b"), true);
    assert.ok(s.editing === null || s.editing === "a1");
    const { composer } = s;
    if (composer?.mode === "ask") assert.equal(composer.target, "a1");
    if (composer?.mode === "new")
      assert.deepEqual([composer.target, composer.recovered], ["r", true]);
    assert.notEqual(composer?.mode, "combine");
    return {
      there: !!s.blocks.a && !!s.blocks.a1,
      folded: !!s.blocks.a?.collapsed,
      cursor: cursors[s.active as keyof typeof cursors],
      picked: s.selected.includes("a1"),
      editing: s.editing === "a1",
      composer: !composer
        ? "Closed"
        : composer.mode === "ask"
          ? "Ask"
          : "Recovered",
      draft: !!s.draft.trim(),
      write: s.write,
    };
  }

  const events: { action?: Action; state: ReturnType<typeof state> }[] = [
    { state: state() },
  ];
  let initial = "";
  for (const action of schedule) {
    const before = sent;
    const leaf = store.view().blocks.a1;
    if (action === "edit") initial = leaf.text;
    steps[action](store, initial);
    if (action === "untouched_blur") {
      assert.equal(sent, before);
      assert.equal(store.view().blocks.a1.text, leaf.text);
    }
    // A tree from another device is never sent back to it.
    if (remote.has(action)) assert.equal(sent, before);
    events.push({ action, state: state() });
  }
  return { name, events };
}

export const store = Effect.sync(() => [
  observe("leaving an untouched editor keeps a remote edit", [
    "edit",
    "edited_elsewhere",
    "refreshed",
    "untouched_blur",
  ]),
  observe("a removal elsewhere repairs what pointed at the leaf", [
    "select",
    "walk_in",
    "ask",
    "type_text",
    "allow_write",
    "edited_elsewhere",
    "edit",
    "refreshed",
    "removed_elsewhere",
    "refreshed",
    "type_text",
    "allow_write",
    "walk_out",
    "cancel",
  ]),
  observe("a blank follow-up closes with its target", [
    "ask",
    "allow_write",
    "walk_out",
    "select",
    "removed_elsewhere",
    "cancel",
  ]),
  observe("folding and deleting here move the cursor out first", [
    "walk_in",
    "fold",
    "select",
    "edited_elsewhere",
    "fold",
    "edit",
    "commit",
    "ask",
    "type_text",
    "allow_write",
    "remove",
    "refreshed",
  ]),
  observe("a remote fold moves the cursor to the visible branch", [
    "walk_in",
    "select",
    "folded_elsewhere",
    "refreshed",
    "fold",
    "walk_in",
    "edit",
    "fold",
    "commit",
    "fold",
  ]),
  observe("a remote fold retains the open editor until commit", [
    "edit",
    "folded_elsewhere",
    "refreshed",
    "commit",
    "fold",
    "walk_in",
  ]),
  observe("a folded branch removed elsewhere", [
    "edit",
    "commit",
    "select",
    "fold",
    "removed_elsewhere",
    "walk_out",
  ]),
]);

function revisions(
  name: string,
  schedule: ("edit" | "retype" | "undo" | "earlier" | "cancel")[]
) {
  const workspace = project();
  const { actions } = workspace;
  const commands = {
    edit: () => actions.edit("a", "My edit"),
    retype: () => actions.edit("a", "Branch"),
    undo: () => actions.restoreRevision("a", 0),
    earlier: () => actions.restoreRevision("a", 1),
    cancel: () => {
      actions.edit("a");
      actions.cancel();
    },
  };
  const version = (text: string, author: string) => {
    if (text === "Branch") return author === "agent" ? "Generated" : "Retyped";
    assert.equal(text, "My edit");
    assert.equal(author, "human");
    return "Changed";
  };
  const state = () => {
    const b = workspace.get().blocks.a;
    assert.deepEqual(b.children, ["a1"]);
    return {
      current: version(b.text, authorOf(b)),
      older: (b.history ?? []).map((entry) =>
        version(entry.text, entry.author)
      ),
      agent: authorOf(b) === "agent",
    };
  };
  return {
    name,
    events: [
      { state: state() },
      ...schedule.map((action) => {
        commands[action]();
        return { action, state: state() };
      }),
    ],
  };
}

export const history = Effect.sync(() => [
  revisions("restore credit when the same words were typed by hand", [
    "retype",
    "edit",
    "retype",
    "earlier",
    "undo",
    "cancel",
    "undo",
  ]),
  revisions("restoration is itself reversible", [
    "edit",
    "edit",
    "undo",
    "undo",
    "retype",
    "earlier",
  ]),
]);
