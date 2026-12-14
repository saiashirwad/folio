import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

import { type Change, Conflict } from "../src/domain/changes.ts";
import type { Block } from "../src/domain/tree.ts";
import { workspace } from "../src/server/workspace.ts";

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "folio-replay-"));
  const root: Block = { id: "r", kind: "root", children: [], text: "T0" };
  const open = () => workspace("replay", dir);
  let db = open();
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  db.save({ revision: 0, tree: { roots: ["r"], blocks: { r: root } } });
  return {
    db,
    root,
    reopen: () => {
      db.close();
      db = open();
      return db;
    },
  };
}

function body(...blocks: Change["blocks"]) {
  return JSON.stringify({ id: crypto.randomUUID(), blocks });
}

for (const [first, second] of [
  ["desktop", "phone"],
  ["phone", "desktop"],
]) {
  test(
    "a queued edit retains its before-image after a competing edit from " +
      first,
    (t) => {
      const { db, root, reopen } = fixture(t);
      const queued = body([root, { ...root, text: second }]);
      db.apply(JSON.parse(body([root, { ...root, text: first }])));
      const next = reopen();
      assert.throws(() => next.apply(JSON.parse(queued)), Conflict);
      assert.equal(next.read().tree!.blocks.r.text, first);
      assert.equal(next.read().revision, 2);
    }
  );
}

test("lost Ask acknowledgement replays once before and after completion", (t) => {
  const { db, root, reopen } = fixture(t);
  const runId = crypto.randomUUID();
  const queued = body(
    [root, { ...root, children: ["q"] }],
    [
      null,
      {
        id: "q",
        kind: "question",
        text: "Why?",
        children: [],
        state: "running",
        runId,
        settings: { provider: "codex", model: "", write: false },
      },
    ]
  );
  db.apply(JSON.parse(queued));
  const next = reopen();
  assert.equal(next.apply(JSON.parse(queued)), 2);
  assert.deepEqual(
    next.claim().map((job) => job.runId),
    [runId]
  );
  next.finish(runId, { text: "Once" });
  assert.equal(next.apply(JSON.parse(queued)), 2);
  assert.deepEqual(next.claim(), []);
  const { blocks } = next.read().tree!;
  assert.equal(blocks.q.children.length, 1);
  assert.equal(blocks[blocks.q.children[0]].text, "Once");
});
