import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

import { diff, Conflict } from "../src/domain/changes.ts";
import { insert, type Tree } from "../src/domain/tree.ts";
import { workspace } from "../src/server/workspace.ts";

function setup(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "folio-sqlite-"));
  const tree: Tree = { blocks: {}, roots: [] };
  insert(tree, "root", "Root", undefined, "r");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return { tree, dir };
}
function ask(tree: Tree, text: string) {
  const next = structuredClone(tree);
  const b = insert(next, "question", text, "r");
  b.runId = crypto.randomUUID();
  b.settings = { provider: "codex", model: "", write: false };
  b.state = "running";
  return { change: diff(tree, next), id: b.id, runId: b.runId };
}

test("two ask submissions survive replay and an out-of-order finish with one answer each", (t) => {
  const { tree, dir } = setup(t);
  const first = workspace("test", dir);
  first.save({ tree, revision: 0 });
  const a = ask(tree, "First"),
    b = ask(tree, "Second");
  assert.equal(first.apply(a.change), 2);
  first.close();
  const db = workspace("test", dir);
  assert.equal(db.apply(a.change), 2);
  assert.equal(db.apply(b.change), 3);
  const claims = db.claim();
  assert.equal(claims.length, 2);
  assert.deepEqual(db.claim(), []);
  assert.ok(
    claims.find((item) => item.runId === a.runId)?.prompt.endsWith("First")
  );
  db.finish(b.runId, { text: "Second reply" });
  db.finish(a.runId, { text: "First reply" });
  db.finish(a.runId, { text: "Duplicate reply" });
  db.close();
  const reopened = workspace("test", dir);
  assert.equal(reopened.apply(a.change), 2);
  assert.deepEqual(reopened.claim(), []);
  const { blocks } = reopened.read().tree!;
  assert.deepEqual(blocks.r.children, [b.id, a.id]);
  for (const item of [a, b]) {
    const q = blocks[item.id];
    assert.equal(q.children.length, 1);
    assert.equal(q.state, undefined);
    assert.equal(blocks[q.children[0]].text, q.text + " reply");
  }
  reopened.close();
});

test("an exited host leaves an interrupted write retryable without replaying it", (t) => {
  const { dir, tree } = setup(t);
  const db = workspace("test", dir);
  db.save({ revision: 0, tree });
  const q = ask(tree, "Write a file");
  const request = structuredClone(q.change);
  const block = request.blocks.find(([, b]) => b?.id === q.id)![1]!;
  db.apply({
    ...request,
    blocks: request.blocks.map(([before, after]) => [
      before,
      after === block
        ? { ...block, settings: { ...block.settings, write: true } }
        : after,
    ]),
  });
  execFileSync(process.execPath, [
    "--input-type=module",
    "-e",
    `import {workspace} from "./src/server/workspace.ts";const store=workspace("test",process.argv[1]); if(!store.claim()[0]?.write)process.exit(1)`,
    dir,
  ]);
  db.recover();
  assert.deepEqual(db.claim(), []);
  const saved = db.read().tree!.blocks[q.id];
  assert.equal(saved.state, "error");
  assert.match(saved.error!, /worktrees/);
  db.close();
});

test("legacy JSON imports once and conflicting edits cannot silently overwrite text", (t) => {
  const { dir, tree } = setup(t);
  const path = join(
    dir,
    createHash("sha256").update("test").digest("hex") + ".json"
  );
  writeFileSync(path, JSON.stringify({ tree, revision: 17 }));
  const db = workspace("test", dir);
  const a = structuredClone(tree),
    b = structuredClone(tree);
  a.blocks.r.text = "From desktop";
  b.blocks.r.text = "From phone";
  db.apply(diff(tree, a));
  assert.throws(() => db.apply(diff(tree, b)), Conflict);
  db.close();
  const reopened = workspace("test", dir);
  assert.equal(reopened.read().tree!.blocks.r.text, "From desktop");
  reopened.close();
});

test("saved requests carry a normalized model and refuse ones the provider cannot run", (t) => {
  const { tree, dir } = setup(t);
  const db = workspace("models", dir);
  t.after(() => db.close());
  db.save({ tree, revision: 0 });
  let current = tree;
  function submit(provider: "codex" | "go", model: string, write = false) {
    const next = structuredClone(current);
    const b = insert(next, "question", "Why?", "r");
    b.runId = crypto.randomUUID();
    b.settings = { provider, model, write };
    b.state = "running";
    db.apply(diff(current, next));
    current = db.read().tree!;
    return { block: current.blocks[b.id], jobs: db.claim() };
  }
  for (const [provider, model, expected] of [
    ["codex", " ", "gpt-6.3-astra"],
    ["codex", " gpt-x ", "gpt-x"],
    ["go", "", "muse-ember-1.1-free"],
    ["go", "opencode-go/", "muse-ember-1.1-free"],
    ["go", "opencode-go/kimi-k3#max", "kimi-k3#max"],
  ] as const)
    assert.equal(submit(provider, model).jobs[0].model, expected);
  for (const [provider, model, write, error] of [
    ["go", "openai/gpt-x", false, /is not an OpenCode Go model/],
    ["go", "", true, /only allowed with the codex/],
    ["codex", "-x", false, /is not a Codex model/],
  ] as const) {
    const { block, jobs } = submit(provider, model, write);
    assert.deepEqual(jobs, []);
    assert.equal(block.state, "error");
    assert.equal(block.runId, undefined);
    assert.match(block.error!, error);
  }
});

test("a rewrite cannot overwrite newer text or inherit write access", (t) => {
  const { tree, dir } = setup(t);
  const db = workspace("rewrite", dir);
  t.after(() => db.close());
  const b = insert(tree, "answer", "A repeated repeated word", "r", "a");
  b.settings = { provider: "codex", model: "", write: true };
  insert(tree, "note", "unrelated child", "a");
  db.save({ tree, revision: 0 });
  const running = structuredClone(tree);
  const edit = running.blocks.a;
  edit.rewrite = {
    mode: "rewrite",
    source: b.text,
    start: 11,
    end: 19,
    passage: true,
    instruction: "Shorten",
    provider: "go",
    model: "",
  };
  edit.state = "running";
  edit.runId = crypto.randomUUID();
  db.apply(diff(tree, running));
  const [request] = db.claim();
  assert.equal(request.write, false);
  assert.equal(request.provider, "go");
  assert.doesNotMatch(request.prompt, /unrelated child/);
  const newer = structuredClone(running);
  newer.blocks.a.text = "My newer text";
  db.apply(diff(running, newer));
  db.finish(edit.runId, { text: "replacement" });
  const saved = db.read().tree!.blocks.a;
  assert.equal(saved.text, "My newer text");
  assert.equal(saved.state, "error");
  assert.match(saved.error!, /Block changed/);
});
