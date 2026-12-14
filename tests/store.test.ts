import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
import { diff } from "../src/domain/changes.ts";
import { insert, type Tree } from "../src/domain/tree.ts";
import { workspace } from "../src/server/workspace.ts";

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

test("the preview matches the SQLite job in every composer mode", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "folio-preview-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const modes: ((actions: ReturnType<typeof setup>["actions"]) => void)[] = [
    (actions) => actions.ask("a", "Fir"),
    (actions) =>
      actions.ask("a", undefined, { mode: "revise", values: [["n", "2"]] }),
    (actions) => actions.newRoot(),
    (actions) => {
      actions.select("a");
      actions.combine();
    },
    (actions) => actions.rewrite("a", "rewrite", "Fir", 0),
  ];
  for (const provider of ["codex", "go"] as const)
    for (const open of modes) {
      const { registry, actions } = setup(() => Effect.never);
      const initial = registry.get(treeAtom);
      const db = workspace(crypto.randomUUID(), dir);
      actions.setProvider(provider);
      open(actions);
      actions.setWrite(provider === "codex");
      actions.setDraft(" Why? ");
      const preview = registry.get(promptPreviewAtom);
      actions.submit();
      const tree = registry.get(treeAtom);
      try {
        db.save({ tree: initial, revision: 0 });
        db.apply(diff(initial, tree));
        const [job] = db.claim();
        assert.equal(job.provider, provider);
        assert.equal(job.prompt, preview);
      } finally {
        db.close();
      }
    }
});

test("combining needs a selection at submit and records it as sources", () => {
  const { registry, actions } = setup();
  actions.select("a");
  actions.combine();
  actions.select("a");
  actions.submit();
  assert.deepEqual(registry.get(treeAtom).roots, ["root"]);
  assert.equal(registry.get(composerAtom)?.mode, "combine");
  actions.select("a");
  actions.submit();
  const [id] = registry.get(treeAtom).roots;
  assert.deepEqual(registry.get(treeAtom).blocks[id].sources, ["a"]);
  assert.deepEqual(registry.get(viewAtom).selected, []);
});

test("quick asks are scoped to the passage, read-only and never sticky", () => {
  const { registry, actions } = setup(() =>
    Effect.succeed({ text: "What would change?" })
  );
  actions.setProvider("go");
  actions.explore("a", "quiz", "Fir");
  const tree = registry.get(treeAtom);
  const question = tree.blocks[tree.blocks.a.children[0]];
  assert.equal(question.activity, "quiz");
  assert.equal(question.settings?.provider, "go");
  assert.equal(question.settings?.write, false);
  assert.equal(question.quote, "Fir");
  assert.equal(registry.get(composerAtom), null);
  actions.ask("root");
  actions.setDraft("What next?");
  actions.submit();
  const next = registry.get(treeAtom);
  assert.equal(next.blocks[next.blocks.root.children[0]].activity, undefined);
});

test("session titles stay separate from the prompt, including after rename", async () => {
  const { registry, actions } = setup(() =>
    Effect.succeed({
      text: "Folio title: Learning through gradients\n\nA useful answer.",
    })
  );
  actions.newRoot();
  actions.setDraft("Teach me about derivatives");
  assert.match(registry.get(promptPreviewAtom), /Folio title:/);
  actions.submit();
  await new Promise((resolve) => {
    setTimeout(resolve);
  });
  const t = registry.get(treeAtom),
    root = t.blocks[t.roots[0]];
  assert.equal(root.title, "Learning through gradients");
  assert.equal(t.blocks[root.children[0]].text, "A useful answer.");
  actions.edit(root.id, "Gradients");
  assert.equal(
    registry.get(treeAtom).blocks[root.id].text,
    "Teach me about derivatives"
  );
  assert.equal(registry.get(treeAtom).blocks[root.id].title, "Gradients");
});

test("rewrite is scoped to the selected occurrence and undo restores the whole block", async () => {
  const { registry, actions } = setup(() => Effect.succeed({ text: "two" }));
  actions.edit("a", "one one one");
  actions.rewrite("a", "rewrite", "one");
  assert.equal(registry.get(composerAtom), null);
  actions.rewrite("a", "rewrite", "one", 4);
  actions.setDraft("Use two");
  actions.submit();
  await new Promise((resolve) => {
    setTimeout(resolve);
  });
  assert.equal(registry.get(treeAtom).blocks.a.text, "one two one");
  actions.restore("a");
  assert.equal(registry.get(treeAtom).blocks.a.text, "one one one");
});
