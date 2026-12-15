import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";

import { Effect } from "effect";

import { promptPreview } from "../src/client/state/model.ts";
import { defaultModels, settle } from "../src/client/state/session.ts";
import {
  createStore,
  type Ports,
  type Store,
} from "../src/client/state/store.ts";
import { applyChange, diff, type Change } from "../src/domain/changes.ts";
import { insert, type Tree } from "../src/domain/tree.ts";
import { workspace } from "../src/server/workspace.ts";

const sample = () => {
  const tree: Tree = { blocks: {}, roots: [] };
  insert(tree, "root", "Topic", undefined, "root");
  insert(tree, "answer", "First", "root", "a");
  return tree;
};
function setup(tree = sample()) {
  const ports: Ports = {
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

// The host's half of a run, on a disposable SQLite workspace: apply the store's
// changes as sync would, claim the job, finish it and hand the saved tree back.
function host(t: TestContext, store: Store) {
  const dir = mkdtempSync(join(tmpdir(), "folio-store-"));
  const db = workspace("test", dir);
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  db.save({ tree: store.get(), revision: 0 });
  const queued: Change[] = [];
  store.changes((change) => queued.push(change));
  return (text: string) => {
    for (const change of queued.splice(0)) db.apply(change);
    const [job] = db.claim();
    db.finish(job.runId, { text });
    store.actions.replaceTree(db.read().tree!);
    return job;
  };
}

test("the reader's snapshot is stable until what it shows changes", () => {
  const store = setup();
  const { actions } = store;
  const before = store.view();
  assert.equal(store.view(), before);
  let notified = 0;
  const stop = store.subscribe(() => notified++);
  actions.setDraft("A longer question");
  assert.equal(notified, 1);
  assert.equal(store.get().draft, "A longer question");
  assert.equal(store.view(), before);
  actions.activate("root");
  assert.equal(notified, 2);
  assert.equal(store.view().active, "root");
  assert.notEqual(store.view(), before);
  actions.activate("root");
  assert.equal(notified, 2);
  stop();
});

test("asking adds a question, previews its prompt and imports the answer", (t) => {
  const store = setup();
  const { actions } = store;
  const answer = host(t, store);
  actions.ask("a", "Fir");
  actions.setDraft(" Why? ");
  const preview = promptPreview(store.get());
  assert.match(preview, /Selected passage:\nFir/);
  assert.match(preview, /Request:\nWhy\?$/);
  actions.submit();
  assert.equal(store.get().composer, null);
  const [q] = store.get().blocks.a.children;
  assert.equal(store.get().blocks[q].state, "running");
  assert.equal(store.view().active, q);
  assert.deepEqual([...store.view().runningIds], [q]);
  const sent = answer("Because.\n\nMore.").prompt;
  const done = store.get().blocks[q];
  assert.equal(done.state, undefined);
  assert.equal(store.view().runningIds.size, 0);
  assert.equal(done.children.length, 2);
  assert.equal(sent, preview);
});

test("a remote tree replaces ours, resets lost focus and keeps foreign runs", () => {
  const store = setup();
  const { actions } = store;
  actions.select("a");
  actions.edit("a");
  const remote: Tree = { blocks: {}, roots: [] };
  insert(remote, "root", "Elsewhere", undefined, "other");
  insert(remote, "question", "Still going", "other", "q").state = "running";
  actions.replaceTree(remote);
  const view = store.view();
  assert.equal(view.focus, "other");
  assert.equal(view.active, "q");
  assert.equal(view.editing, null);
  assert.deepEqual(view.selected, []);
  assert.equal(view.blocks.q.state, "running");
  assert.deepEqual([...view.runningIds], ["q"]);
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
      const store = setup();
      const { actions } = store;
      const answer = host(t, store);
      actions.setProvider(provider);
      open(actions);
      actions.setWrite(provider === "codex");
      actions.setDraft(" Why? ");
      const state = store.get();
      const preview = promptPreview({ ...state, ...liveView(state).next });
      actions.submit();
      const job = answer("Done");
      assert.equal(job.provider, provider);
      assert.equal(job.prompt, preview);
    }
});

test("combining needs a selection at submit and records it as sources", () => {
  const store = setup();
  const { actions } = store;
  actions.select("a");
  actions.combine();
  actions.select("a");
  actions.submit();
  assert.deepEqual(store.get().roots, ["root"]);
  assert.equal(store.get().composer?.mode, "combine");
  actions.select("a");
  actions.submit();
  const [id] = store.get().roots;
  assert.deepEqual(store.get().blocks[id].sources, ["a"]);
  assert.deepEqual(store.view().selected, []);
});

test("quick asks are scoped to the passage, read-only and never sticky", () => {
  const store = setup();
  const { actions } = store;
  actions.setProvider("go");
  actions.explore("a", "quiz", "Fir");
  const tree = store.get();
  const question = tree.blocks[tree.blocks.a.children[0]];
  assert.equal(question.activity, "quiz");
  assert.equal(question.settings?.provider, "go");
  assert.equal(question.settings?.write, false);
  assert.equal(question.quote, "Fir");
  assert.equal(store.get().composer, null);
  actions.ask("root");
  actions.setDraft("What next?");
  actions.submit();
  const next = store.get();
  assert.equal(next.blocks[next.blocks.root.children[0]].activity, undefined);
});

test("session titles stay separate from the prompt, including after rename", (t) => {
  const store = setup();
  const { actions } = store;
  const answer = host(t, store);
  actions.newRoot();
  actions.setDraft("Teach me about derivatives");
  assert.match(promptPreview(store.get()), /Folio title:/);
  actions.submit();
  answer("Folio title: Learning through gradients\n\nA useful answer.");
  const tree = store.get(),
    root = tree.blocks[tree.roots[0]];
  assert.equal(root.title, "Learning through gradients");
  assert.equal(tree.blocks[root.children[0]].text, "A useful answer.");
  actions.edit(root.id, "Gradients");
  assert.equal(store.get().blocks[root.id].text, "Teach me about derivatives");
  assert.equal(store.get().blocks[root.id].title, "Gradients");
  actions.restoreRevision(root.id, 0);
  assert.equal(store.get().blocks[root.id].title, "Learning through gradients");
  assert.equal(store.get().blocks[root.id].author, "agent");
  assert.equal(store.get().blocks[root.id].text, "Teach me about derivatives");
});

test("a branch rewrite includes folded descendants, keeps siblings out and undoes only its own versions", (t) => {
  const tree = sample();
  insert(tree, "note", "Nested", "a", "b").collapsed = true;
  insert(tree, "note", "Hidden", "b", "c");
  insert(tree, "note", "Outside", "root", "other");
  const store = setup(tree);
  const answer = host(t, store);
  const { actions } = store;
  actions.rewrite("a", "rewrite");
  actions.setDraft("Improve every note");
  const preview = promptPreview(store.get());
  actions.submit();
  const job = answer(
    JSON.stringify([
      { index: 0, markdown: "New parent" },
      { index: 1, markdown: "New child" },
      { index: 2, markdown: "New leaf" },
    ])
  );
  assert.equal(job.prompt, preview);
  assert.match(job.prompt, /Hidden/);
  assert.doesNotMatch(job.prompt, /Outside/);
  assert.equal(job.write, false);
  const { blocks } = store.get();
  assert.equal(blocks.a.text, "New parent");
  assert.equal(blocks.b.text, "New child");
  assert.equal(blocks.c.text, "New leaf");
  assert.equal(blocks.c.generation?.runId, job.runId);
  assert.equal(blocks.b.collapsed, true);
  assert.equal(blocks.c.history?.[0].text, "Hidden");
  actions.edit("b", "Later human change");
  actions.restore("a");
  assert.equal(blocks.a.text, "First");
  assert.equal(blocks.b.text, "Later human change");
  assert.equal(blocks.c.text, "Hidden");
  assert.equal(blocks.c.author, "human");
  assert.deepEqual(blocks.b.children, ["c"]);
  actions.rewrite("a", "rewrite", "First", 0);
  assert.doesNotMatch(promptPreview(store.get()), /Hidden|Later human change/);
});

test("AI selection edits only the highlighted rows, undo includes siblings and a summary keeps the originals", (t) => {
  const tree = sample();
  insert(tree, "note", "Private child", "a", "hidden");
  tree.blocks.a.collapsed = true;
  insert(tree, "note", "Second", "root", "b");
  insert(tree, "note", "Last", "root", "c");
  const store = setup(tree);
  const { actions } = store;
  const answer = host(t, store);
  const quote = "First\n\nSecond";
  actions.rewrite("a", "rewrite", quote, undefined, ["a", "b"]);
  actions.setDraft("Simplify");
  const preview = promptPreview(store.get());
  actions.submit();
  const job = answer(
    '[{"index":0,"markdown":"Edited A"},{"index":1,"markdown":"Edited B"}]'
  );
  assert.equal(job.prompt, preview);
  assert.match(job.prompt, /Second/);
  assert.doesNotMatch(job.prompt, /Private child|Last/);
  assert.equal(store.get().blocks.a.text, "Edited A");
  assert.equal(store.get().blocks.b.text, "Edited B");
  assert.equal(store.get().blocks.hidden.text, "Private child");
  actions.restore("a");
  assert.equal(store.get().blocks.a.text, "First");
  assert.equal(store.get().blocks.b.text, "Second");
  actions.rewrite("a", "summarize", quote, undefined, ["a", "b"]);
  const summary = answer("A short summary");
  assert.match(summary.prompt, /Selected passage:\nFirst\n\nSecond/);
  assert.doesNotMatch(summary.prompt, /Private child|Last/);
  assert.equal(summary.write, false);
  assert.equal(store.get().blocks.a.text, "First");
  assert.equal(store.get().blocks.b.text, "Second");
});

test("a bad branch response cannot partially overwrite the parent", (t) => {
  const tree = sample();
  insert(tree, "note", "Child", "a", "b");
  const store = setup(tree);
  const answer = host(t, store);
  store.actions.rewrite("a", "rewrite");
  store.actions.setDraft("Shorter");
  store.actions.submit();
  answer('[{"index":0,"markdown":"Partial"},{"index":2,"markdown":"Unknown"}]');
  assert.equal(store.get().blocks.a.state, "error");
  assert.equal(store.get().blocks.a.text, "First");
  assert.equal(store.get().blocks.b.text, "Child");
});

test("rewrite is scoped to the selected occurrence and undo restores the whole block", (t) => {
  const store = setup();
  const { actions } = store;
  const answer = host(t, store);
  actions.edit("a", "one one one");
  actions.rewrite("a", "rewrite", "one");
  assert.equal(store.get().composer, null);
  actions.rewrite("a", "rewrite", "one", 4);
  actions.setDraft("Use two");
  actions.submit();
  const job = answer("two");
  assert.equal(store.get().blocks.a.text, "one two one");
  assert.equal(store.get().blocks.a.generation?.runId, job.runId);
  assert.equal(store.get().blocks.a.history?.[0].author, "human");
  actions.restore("a");
  assert.equal(store.get().blocks.a.text, "one one one");
  assert.equal(store.get().blocks.a.author, "human");
  assert.equal(store.get().blocks.a.history?.[0].generation?.runId, job.runId);
});

// A second copy of the tree that only ever sees the store's changes, as the
// server does. Every before-image must match it, or applying throws.
function mirror(store: Store) {
  let tree: Tree = structuredClone({
    roots: store.get().roots,
    blocks: store.get().blocks,
  });
  const sent: Change[] = [];
  store.changes((change) => {
    sent.push(change);
    tree = applyChange(tree, change);
  });
  return {
    sent,
    check: () => {
      const rest = diff(tree, store.get());
      assert.deepEqual([rest.roots, rest.blocks], [undefined, []]);
    },
  };
}

test("block deletion promotes surviving children, prunes citations and undoes in one change", () => {
  const tree = sample();
  insert(tree, "note", "Inside", "a", "b");
  insert(tree, "note", "Keep", "b", "c");
  insert(tree, "note", "Also keep", "a", "d");
  insert(tree, "note", "Outside", "root", "e").sources = ["b", "c"];
  const store = setup(tree);
  const { actions } = store;
  const server = mirror(store);
  actions.select("b");
  actions.select("a");
  actions.removeBlocks(store.view().selected);
  assert.deepEqual(store.view().blocks.root.children, ["c", "d", "e"]);
  assert.deepEqual(store.view().blocks.e.sources, ["c"]);
  assert.deepEqual(store.view().selected, []);
  server.check();
  actions.undo();
  server.check();
  assert.equal(server.sent.length, 2);
  assert.deepEqual(store.view().blocks.e.sources, ["b", "c"]);
  assert.deepEqual(store.view().blocks.a.children, ["b", "d"]);
  assert.equal(store.view().parent.get("c"), "b");
});

test("a running row prevents partial deletion and undo preserves concurrent edits", () => {
  const tree = sample();
  insert(tree, "question", "Busy", "root", "q").state = "running";
  const store = setup(tree);
  const { actions } = store;
  actions.removeBlocks(["a", "q"]);
  assert.deepEqual(store.view().blocks.root.children, ["a", "q"]);
  actions.removeBlocks(["a"]);
  const { blocks, next } = liveView(store.get());
  blocks.root = { ...blocks.root, text: "Remote" };
  actions.replaceTree(next, new Set(["root"]));
  actions.undo();
  assert.equal(store.view().blocks.root.text, "Remote");
  assert.deepEqual(store.view().blocks.root.children, ["q"]);
});

test("an edit replaces only the blocks it touches and sends them as one change", () => {
  const tree = sample();
  insert(tree, "answer", "Second", "root", "b");
  const store = setup(tree);
  const { actions } = store;
  const { sent, check } = mirror(store);
  const { blocks } = store.get();
  const untouched = blocks.b;
  actions.edit("a", "Changed");
  assert.equal(store.get().blocks, blocks);
  assert.equal(blocks.b, untouched);
  assert.notEqual(blocks.a, tree.blocks.a);
  assert.equal(tree.blocks.a.text, "First");
  assert.deepEqual(
    sent.map((c) => c.blocks.map(([a, b]) => [a?.text, b?.text])),
    [[["First", "Changed"]]]
  );
  // An edit that changes nothing sends nothing.
  actions.edit("a", "Changed");
  assert.equal(sent.length, 1);
  // The question and its run reach the host together.
  actions.ask("a");
  actions.setDraft("Why?");
  actions.submit();
  assert.equal(sent.length, 3);
  const [, question] = sent[2].blocks.find(([before]) => !before)!;
  assert.equal(question?.state, "running");
  assert.ok(question?.runId);
  check();
});

test("new siblings keep their neighbours and invalid add targets are ignored", () => {
  const tree = sample();
  insert(tree, "answer", "Second", "root", "b");
  insert(tree, "root", "Other", undefined, "other");
  const store = setup(tree);
  const { actions } = store;
  const server = mirror(store);
  actions.add("a", "sibling");
  const state = store.get();
  assert.deepEqual(state.blocks.root.children, ["a", state.editing, "b"]);
  server.check();
  actions.add("missing", "sibling");
  actions.add("missing", "append");
  actions.add("other", "sibling");
  actions.add("other", "append");
  assert.equal(store.get(), state);
});

test("structural edits match the server's merge of the changes they send", () => {
  const tree = sample();
  insert(tree, "answer", "Second", "root", "b");
  insert(tree, "answer", "Third", "root", "c");
  insert(tree, "answer", "Nested", "b", "b1");
  tree.blocks.c.sources = ["b1", "a"];
  tree.blocks.root.summary = "Short";
  const store = setup(tree);
  const { actions } = store;
  const { sent, check } = mirror(store);
  const children = (id: string) => store.get().blocks[id].children;

  actions.move("b", "up");
  assert.deepEqual(children("root"), ["b", "a", "c"]);
  // Reordering changed the branch, so its summary is gone.
  assert.equal(store.get().blocks.root.summary, undefined);
  actions.move("a", "in");
  assert.deepEqual(children("b"), ["b1", "a"]);
  assert.equal(store.get().blocks.a.indented, true);
  assert.equal(store.view().parent.get("a"), "b");
  actions.move("a", "out");
  assert.deepEqual(children("root"), ["b", "a", "c"]);
  actions.move("b", "up");
  actions.move("c", "down");
  assert.deepEqual(children("root"), ["b", "a", "c"]);
  actions.add("a", "sibling");
  const [, , note] = children("root");
  assert.equal(store.get().editing, note);
  actions.cancel();
  assert.deepEqual(children("root"), ["b", "a", "c"]);
  actions.add("a", "append");
  actions.edit(children("a")[0], "Kept");
  actions.toggle("b");
  actions.archive("root");
  actions.remove("b");
  assert.deepEqual(children("root"), ["a", "c"]);
  assert.equal(store.get().blocks.b1, undefined);
  assert.deepEqual(store.get().blocks.c.sources, ["a"]);
  assert.equal(store.view().parent.has("b1"), false);
  actions.openExample({
    title: "Example",
    markdown: "# One\n\nBody\n---\nWhy?\nBecause.",
    followUpAt: "Body",
  });
  assert.equal(store.get().blocks[store.get().roots[0]].example, "Example");
  assert.equal(store.get().focus, store.get().roots[0]);
  check();
  assert.ok(sent.every((c) => c.blocks.length < 12));
});

// The live view sync passes: one dictionary it keeps updating in place. Listing
// its keys would mean the store walked the whole folio.
function liveView(tree: Tree) {
  const blocks = { ...tree.blocks };
  const next: Tree = {
    roots: tree.roots,
    blocks: new Proxy(blocks, {
      ownKeys() {
        throw Error("Read every block");
      },
    }),
  };
  return { blocks, next };
}

test("moving the active block out of the zoom restores the cursor to the focus", () => {
  const tree = sample();
  insert(tree, "note", "Nested", "a", "a1");
  insert(tree, "note", "Other", "root", "b");
  const store = setup(tree);
  store.actions.zoom("a");
  store.actions.cursor("a1");
  const { blocks, next } = liveView(tree);
  blocks.a = { ...blocks.a, children: [] };
  blocks.b = { ...blocks.b, children: ["a1"] };
  store.actions.replaceTree(next, new Set(["a", "b"]));
  assert.equal(store.view().active, "a");
  assert.equal(store.view().focus, "a");
});

test("a removal cannot delete an ancestor of the zoom", () => {
  const tree = sample();
  insert(tree, "note", "Nested", "a", "a1");
  const store = setup(tree);
  store.actions.zoom("a1");
  const before = store.view();
  store.actions.remove("a");
  assert.equal(store.view(), before);
});

test("a remote update reads the touched blocks and keeps the index current", () => {
  const tree = sample();
  insert(tree, "note", "Nested", "a", "a1");
  insert(tree, "answer", "Second", "root", "b");
  insert(tree, "answer", "Third", "root", "c");
  insert(tree, "answer", "Gone", "root", "gone");
  tree.blocks.c.sources = ["a1"];
  const store = setup(tree);
  const { actions } = store;
  const { blocks, parent, revision } = store.view();
  const untouched = blocks.c;
  let notified = 0;
  store.subscribe(() => notified++);

  // Another device moves a1 under b, deletes a block and adds one.
  const { blocks: live, next } = liveView(tree);
  live.a = { ...live.a, children: [] };
  live.b = { ...live.b, children: ["a1"] };
  live.d = { kind: "answer", id: "d", text: "New", children: [] };
  live.root = { ...live.root, children: ["a", "b", "c", "d"] };
  delete live.gone;
  let sent = 0;
  store.changes(() => sent++);
  actions.replaceTree(next, new Set(["b", "d", "root", "gone", "a"]));

  assert.equal(notified, 1);
  assert.equal(sent, 0);
  assert.ok(store.view().revision > revision);
  assert.equal(store.view().blocks, blocks);
  assert.equal(blocks.c, untouched);
  assert.equal(blocks.b, live.b);
  assert.equal(blocks.gone, undefined);
  assert.equal(parent.get("a1"), "b");
  assert.equal(parent.get("d"), "root");
  assert.equal(parent.has("gone"), false);
  // What sync does to its dictionary later is not ours until it says so.
  delete live.d;
  assert.equal(blocks.d.text, "New");

  // Local edits follow the updated parents and citations.
  const server = mirror(store);
  actions.remove("b");
  assert.equal(blocks.a1, undefined);
  assert.deepEqual(blocks.c.sources, []);
  assert.deepEqual(blocks.root.children, ["a", "c", "d"]);
  server.check();
  assert.equal(sent, 1);
});

test("an incremental removal keeps the unsent words of its composer", () => {
  const store = setup();
  const { actions } = store;
  actions.ask("a");
  actions.setWrite(true);
  actions.setDraft("Keep me");
  const current = store.get();
  const { blocks: live, next } = liveView(current);
  delete live.a;
  live.root = { ...live.root, children: [] };
  actions.replaceTree(next, new Set(["a", "root"]));
  const state = store.get();
  const { key, ...recovered } = state.composer!;
  assert.notEqual(key, current.composer?.key);
  assert.deepEqual(recovered, {
    mode: "new",
    target: "root",
    recovered: true,
  });
  assert.equal(state.draft, "Keep me");
  assert.equal(state.write, false);
  assert.equal(state.active, "root");
});

test("unfolding a block leaves a summary completed elsewhere until its branch changes", () => {
  const store = setup();
  const { actions } = store;
  let server = sample();
  // The summary folded the block before this device heard of it.
  Object.assign(server.blocks.a, { summary: "Short", collapsed: true });
  store.changes((change) => (server = applyChange(server, change)));
  actions.ask("a");
  assert.equal(server.blocks.a.summary, "Short");
  assert.equal(server.blocks.a.collapsed, true);
  actions.setDraft("Why?");
  actions.submit();
  assert.equal(server.blocks.a.summary, undefined);
  assert.equal(server.blocks.a.collapsed, false);
  assert.equal(server.blocks.a.children.length, 1);
});

test("a multi-block edit, including clearing a parent, syncs atomically and preserves children", () => {
  const tree = sample();
  tree.blocks.a.heading = 2;
  insert(tree, "answer", "Body", "a", "b");
  const store = setup(tree);
  const { actions } = store;
  const { sent, check } = mirror(store);
  actions.editMany([
    { id: "a", text: "" },
    { id: "missing", text: "gone" },
  ]);
  assert.equal(sent.length, 0);
  actions.editMany([
    { id: "a", text: "" },
    { id: "b", text: "**Revised**" },
  ]);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].blocks.length, 2);
  const { blocks } = store.get();
  assert.deepEqual(blocks.a.children, ["b"]);
  assert.equal(blocks.a.text, "");
  assert.equal(blocks.a.heading, undefined);
  assert.equal(blocks.b.author, "human");
  assert.equal(blocks.b.origin, "agent");
  assert.equal(blocks.b.history?.[0].text, "Body");
  actions.edit("b", "");
  actions.edit("b");
  actions.cancel();
  assert.equal(blocks.b.text, "");
  actions.restoreRevision("a", 0);
  actions.restoreRevision("b", 1);
  assert.equal(blocks.a.heading, 2);
  assert.equal(blocks.b.text, "Body");
  assert.equal(blocks.b.author, "agent");
  assert.equal(blocks.b.history?.[0].text, "");
  actions.restoreRevision("b", 100);
  check();
});

test("an agent's resolved run and a human edit survive SQLite and stay out of the prompt", (t) => {
  const store = setup();
  const { actions } = store;
  const answer = host(t, store);
  actions.ask("a");
  actions.setModel("");
  actions.setDraft("Explain");
  actions.submit();
  const job = answer("## Heading\n\nReplace this secret");
  const { blocks } = store.get();
  const [q] = blocks.a.children;
  const [heading] = blocks[q].children;
  const [id] = blocks[heading].children;
  const generation = {
    runId: job.runId,
    provider: job.provider,
    model: job.model,
  };
  assert.equal(job.model, defaultModels.codex);
  assert.deepEqual(blocks[heading].generation, generation);
  assert.deepEqual(blocks[id].generation, generation);
  actions.edit(id, "My own words");
  actions.ask(id);
  actions.setDraft("Next?");
  actions.submit();
  const followup = answer("Done");
  assert.match(followup.prompt, /My own words/);
  assert.doesNotMatch(
    followup.prompt,
    /Replace this secret|generation|history/
  );
  const edited = store.get().blocks[id];
  assert.equal(edited.author, "human");
  assert.equal(edited.generation, undefined);
  assert.deepEqual(edited.history?.[0].generation, generation);
  actions.restoreRevision(id, 0);
  const restored = store.get().blocks[id];
  assert.equal(restored.author, "agent");
  assert.deepEqual(restored.generation, generation);
  assert.deepEqual(restored.children, edited.children);
  assert.equal(restored.history?.[0].text, "My own words");
});

test("history is bounded, restores a version without erasing later work and preserves origin", () => {
  const store = setup();
  const { actions } = store;
  const { blocks } = store.get();
  for (let i = 1; i <= 25; i++) actions.edit("a", String(i));
  assert.equal(blocks.a.history?.length, 20);
  assert.equal(blocks.a.history?.at(-1)?.text, "5");
  assert.equal(blocks.a.origin, "agent");
  actions.restoreRevision("a", 1);
  assert.equal(blocks.a.text, "23");
  assert.equal(blocks.a.history?.[0].text, "25");
  actions.edit("a", "x".repeat(130_000));
  actions.edit("a", "short");
  assert.equal(blocks.a.history?.length, 1);
  assert.equal(blocks.a.history?.[0].text.length, 130_000);
});

test("a legacy rewrite can still be undone, including after a manual edit", () => {
  const tree = sample();
  const b = insert(tree, "note", "Rewrite", "a", "n");
  b.previous = { text: "Original", heading: 1 };
  const store = setup(tree);
  const { actions } = store;
  const { blocks } = store.get();
  actions.edit("n", "Rewrite");
  assert.equal(blocks.n.previous?.text, "Original");
  actions.edit("n", "Again");
  assert.equal(blocks.n.history?.[0].author, "agent");
  assert.equal(blocks.n.history?.[1].author, "human");
  actions.restoreRevision("n", 1);
  assert.equal(blocks.n.heading, 1);
  assert.equal(blocks.n.text, "Original");
  const old = setup(tree);
  old.actions.restore("n");
  assert.equal(old.get().blocks.n.text, "Original");
  assert.equal(old.get().blocks.n.history?.[0].text, "Rewrite");
});

test("opening and leaving unchanged Markdown never reinterprets it or assigns an author", () => {
  const tree = sample();
  tree.blocks.a.text = "## Literal markers";
  tree.blocks.root.settings = { provider: "codex", model: "", write: false };
  const store = setup(tree);
  const { sent } = mirror(store);
  for (const id of ["a", "root"]) {
    store.actions.edit(id);
    store.actions.edit(id, tree.blocks[id].text);
    assert.equal(store.view().editing, null);
  }
  assert.equal(sent.length, 0);
});

test("a remote edit prevents replacing the range and advancing the editor", () => {
  const tree = sample();
  insert(tree, "note", "Second", "root", "b");
  const store = setup(tree);
  const { actions } = store;
  actions.replaceSelection(["a", "b"]);
  const remote = structuredClone(tree);
  remote.blocks.b.text = "Changed elsewhere";
  actions.replaceTree(remote, new Set(["b"]));
  actions.step(false, "New text");
  assert.equal(store.get().editing, "a");
  assert.equal(store.get().blocks.a.text, "First");
  assert.equal(store.get().blocks.b.text, "Changed elsewhere");
  actions.cancel();
  assert.equal(store.get().editing, null);
});

test("multiple outline undos and redos sync as new changes and a fresh edit forks history", () => {
  const store = setup();
  const { actions } = store;
  const server = mirror(store);
  actions.edit("a", "Revised");
  actions.add("a", "sibling");
  const note = store.get().active;
  actions.edit(note, "Child");
  actions.move(note, "in");
  actions.remove("a");
  server.check();
  actions.undo();
  assert.deepEqual(store.get().blocks.a.children, [note]);
  actions.undo();
  assert.deepEqual(store.get().blocks.root.children, ["a", note]);
  actions.undo();
  assert.ok(!store.get().blocks[note]);
  actions.undo();
  assert.equal(store.get().blocks.a.text, "First");
  server.check();
  actions.redo();
  actions.redo();
  assert.equal(store.get().blocks[note].text, "Child");
  actions.redo();
  actions.redo();
  assert.deepEqual(store.get().blocks.root.children, []);
  actions.undo();
  actions.edit("a", "Different");
  actions.redo();
  assert.equal(store.get().blocks.a.text, "Different");
  assert.deepEqual(store.get().blocks.a.children, [note]);
  server.check();
  assert.equal(new Set(server.sent.map((c) => c.id)).size, server.sent.length);
});

test("cancelling a new note leaves undo on the previous edit", () => {
  const store = setup();
  store.actions.edit("a", "Revised");
  store.actions.add("a", "sibling");
  store.actions.cancel();
  store.actions.undo();
  assert.equal(store.get().blocks.a.text, "First");
  store.actions.redo();
  assert.deepEqual(store.get().blocks.root.children, ["a"]);
});

test("redo cannot delete a branch cited by another device after undo", () => {
  const tree = sample();
  insert(tree, "note", "Outside", "root", "b");
  const store = setup(tree);
  store.actions.remove("a");
  store.actions.undo();
  const { blocks, next } = liveView(store.get());
  blocks.b = { ...blocks.b, sources: ["a"] };
  store.actions.replaceTree(next, new Set(["b"]));
  store.actions.redo();
  assert.equal(store.get().blocks.a.text, "First");
  assert.deepEqual(store.get().blocks.b.sources, ["a"]);
});
