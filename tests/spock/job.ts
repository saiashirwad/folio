import assert from "node:assert/strict";

import { Effect } from "effect";

import { diff } from "../../src/domain/changes.ts";
import { insert, type Tree } from "../../src/domain/tree.ts";
import { workspace } from "../../src/server/workspace.ts";
import { tempDir } from "../disposable.ts";
import { Spock, verify } from "./verify.ts";

const actions = ["claim", "cancel", "recover", "finish", "replay"] as const;
type Action = (typeof actions)[number];

function observe(schedule: readonly Action[]) {
  const dir = tempDir("folio-spock-");
  const open = () => workspace("test", dir);
  let db = open();
  try {
    const tree: Tree = { blocks: {}, roots: [] };
    insert(tree, "root", "Root", undefined, "r");
    db.save({ tree, revision: 0 });
    const next = structuredClone(tree);
    const question = insert(next, "question", "Why?", "r");
    const runId = crypto.randomUUID();
    question.runId = runId;
    question.settings = { provider: "codex", model: "", write: false };
    question.state = "running";
    const change = diff(tree, next);
    const receipt = db.apply(change);
    let claims = 0;
    function record(action?: Action) {
      const { tree: snapshot, revision } = db.read();
      const block = snapshot!.blocks[question.id];
      if (block.runId !== undefined) assert.equal(block.runId, runId);
      return {
        action,
        state: {
          claims,
          owned: block.runId === runId,
          failed: block.state === "error",
          answers: block.children.length,
          revision,
        },
      };
    }
    const lines = [record()];
    for (const action of schedule) {
      switch (action) {
        case "claim":
          for (const job of db.claim()) {
            assert.equal(job.runId, runId);
            claims++;
          }
          break;
        case "cancel":
          db.cancel(runId);
          break;
        case "recover":
          db.close();
          db = open();
          db.recover();
          break;
        case "finish":
          db.finish(runId, { text: "Because." });
          break;
        case "replay":
          assert.equal(db.apply(change), receipt);
          break;
      }
      lines.push(record(action));
    }
    return lines;
  } finally {
    db.close();
  }
}

const spec = "tests/spock/job.spock";
const schedules: Record<string, Action[]> = {
  cancellation: ["finish", "recover", "replay", "cancel", ...actions],
  success: ["claim", "claim", "cancel", "replay", "finish", ...actions],
  interruption: ["claim", "recover", ...actions],
};

export const job = verify(
  spec,
  Effect.gen(function* () {
    const spock = yield* Spock;
    const generated = yield* spock.generate(spec, actions);
    const samples = Object.entries(schedules).map(([name, schedule]) => ({
      name,
      events: observe(schedule),
    }));
    // Repeat the triggering operation to check idempotency.
    for (const [name, schedule] of generated) {
      samples.push({
        name: `generated ${name} (repeat last)`,
        events: observe([...schedule, schedule.at(-1)!]),
      });
    }
    return samples;
  })
);
