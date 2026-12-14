import assert from "node:assert/strict";
import test from "node:test";

import { Effect } from "effect";

import {
  composerAtom,
  promptPreviewAtom,
  sessionAtom,
  treeAtom,
  viewAtom,
} from "../src/client/state/atoms.ts";
import { defaultModels, settle } from "../src/client/state/session.ts";
import { createStore, type Ports } from "../src/client/state/store.ts";
import { insert, type Tree } from "../src/domain/tree.ts";

function setup(
  ask: Ports["ask"] = () => Effect.succeed({ text: "Because.\n\nMore." })
) {
  const tree: Tree = { blocks: {}, roots: [] };
  insert(tree, "root", "Topic", undefined, "root");
  insert(tree, "answer", "First", "root", "a");
  const ports: Ports = {
    ask,
    stop: () => Effect.void,
    confirm: () => true,
    alert() {},
    reveal() {},
    scrollTop: () => 0,
    scrollTo() {},
  };
  return createStore(
    "/project",
    {
      tree,
      focus: "root",
      active: "a",
      provider: "codex",
      models: defaultModels,
    },
    ports
  );
}

test("derived atoms give React a stable snapshot until state changes", () => {
  const { registry, actions } = setup();
  const before = registry.get(viewAtom);
  assert.equal(registry.get(viewAtom), before);
  let seen = 0;
  const stop = registry.subscribe(viewAtom, () => seen++);
  actions.setDraft("A longer question");
  assert.equal(seen, 0);
  actions.activate("root");
  assert.equal(seen, 1);
  assert.equal(registry.get(viewAtom).active, "root");
  assert.notEqual(registry.get(viewAtom), before);
  stop();
});

test("asking adds a question, previews its prompt and imports the answer", async () => {
  let sent = "";
  const { registry, actions } = setup((_, request) =>
    Effect.promise(async () => {
      sent = request!.prompt;
      return { text: "Because.\n\nMore." };
    })
  );
  actions.ask("a", "Fir");
  actions.setDraft(" Why? ");
  const preview = registry.get(promptPreviewAtom);
  assert.match(preview, /Selected passage:\nFir/);
  assert.match(preview, /Request:\nWhy\?$/);
  actions.submit();
  assert.equal(registry.get(composerAtom), null);
  const [q] = registry.get(treeAtom).blocks.a.children;
  assert.equal(registry.get(treeAtom).blocks[q].state, "running");
  assert.equal(registry.get(viewAtom).active, q);
  await new Promise((done) => {
    setTimeout(done);
  });
  const done = registry.get(treeAtom).blocks[q];
  assert.equal(done.state, undefined);
  assert.equal(done.children.length, 2);
  assert.equal(sent, preview);
  assert.equal(registry.get(sessionAtom).tree, registry.get(treeAtom));
});

test("a remote tree replaces ours, resets lost focus and keeps foreign runs", () => {
  const { registry, actions } = setup();
  actions.select("a");
  actions.edit("a");
  const remote: Tree = { blocks: {}, roots: [] };
  insert(remote, "root", "Elsewhere", undefined, "other");
  insert(remote, "question", "Still going", "other", "q").state = "running";
  actions.replaceTree(remote);
  const view = registry.get(viewAtom);
  assert.equal(view.focus, "other");
  assert.equal(view.active, "q");
  assert.equal(view.editing, null);
  assert.deepEqual(view.selected, []);
  assert.equal(view.blocks.q.state, "running");
  assert.deepEqual(settle(remote, "other", "q"), {
    focus: "other",
    active: "q",
  });
  assert.deepEqual(settle({ blocks: {}, roots: [] }, "gone", "gone"), {
    focus: "",
    active: "",
  });
});
