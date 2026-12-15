// What a follower of a real SQLite workspace observed, for follower.spock.
import { isDeepStrictEqual } from "node:util";

import { diff } from "../../src/domain/changes.ts";
import { applyDelta, indexTree } from "../../src/domain/indexed.ts";
import { insert, type Tree } from "../../src/domain/tree.ts";
import { workspace } from "../../src/server/workspace.ts";
import { tempDir } from "../disposable.ts";

type Op = "edit" | "replace" | "poll" | "refresh";

function observe(name: string, schedule: readonly Op[]) {
  const dir = tempDir("folio-spock-");
  const open = () => workspace("test", dir, { history: 2 });
  const host = open();
  // The follower's own connection. Every host write outdates what it cached.
  const reader = open();
  try {
    const first: Tree = { blocks: {}, roots: [] };
    insert(first, "root", "Root", undefined, "r");
    host.save({ revision: 0, tree: first });
    function snapshot() {
      const { epoch, revision, tree } = reader.read();
      return { epoch, revision, index: indexTree(structuredClone(tree!)) };
    }
    let held = snapshot();
    // Epochs in the order the host showed them.
    const epochs: string[] = [];
    function state() {
      const { epoch, revision, tree } = host.read();
      if (!epochs.includes(epoch)) epochs.push(epoch);
      let floor = 0;
      while (floor <= revision && host.changes(floor, epoch) === "gone")
        floor++;
      return {
        head: revision,
        epoch: epochs.indexOf(epoch),
        floor,
        cursor: held.revision,
        seen: epochs.indexOf(held.epoch),
        synced: isDeepStrictEqual(held.index.tree, tree),
      };
    }
    let writes = 0;
    function write(op: "edit" | "replace") {
      const { revision, tree } = host.read();
      const next = structuredClone(tree!);
      next.blocks.r.text = "Write " + ++writes;
      if (op === "edit") host.apply(diff(tree!, next));
      else host.save({ revision, tree: next });
      return op;
    }
    // Named by what the host answered.
    function poll() {
      const page = reader.changes(held.revision, held.epoch);
      if (page === "current") return "current";
      if (page === "gone") return "stale";
      for (const delta of page.deltas) applyDelta(held.index, delta);
      held.revision = page.head;
      return "catch_up";
    }
    function refresh() {
      held = snapshot();
      return "refresh";
    }
    const events: { action?: string; state: ReturnType<typeof state> }[] = [
      { state: state() },
    ];
    for (const op of schedule) {
      const action =
        op === "poll" ? poll() : op === "refresh" ? refresh() : write(op);
      events.push({ action, state: state() });
    }
    return { name, events };
  } finally {
    reader.close();
    host.close();
  }
}

export function follower() {
  return [
    // The second page starts at the oldest cursor two revisions of history serve.
    observe("delta catch-up", [
      "poll",
      "edit",
      "poll",
      "edit",
      "edit",
      "poll",
      "poll",
    ]),
    observe("history pruning", [
      "edit",
      "edit",
      "edit",
      "poll",
      "edit",
      "poll",
      "refresh",
      "edit",
      "poll",
    ]),
    // The old cursor stays refused after the new history has a delta of its own.
    observe("epoch replacement", [
      "edit",
      "poll",
      "replace",
      "poll",
      "edit",
      "poll",
      "refresh",
      "edit",
      "poll",
      "poll",
    ]),
    // A cursor pruned in one history and then replaced with it.
    observe("stale reads", [
      "edit",
      "refresh",
      "edit",
      "edit",
      "edit",
      "poll",
      "replace",
      "poll",
      "refresh",
      "poll",
    ]),
  ];
}
