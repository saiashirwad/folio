import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { Schema } from "effect";
import type { Tree } from "../domain/tree.ts";

import { Workspace } from "../domain/workspace.ts";
// Reject broken references, duplicate parents and cycles before replacing the saved tree.
function validate(value: unknown) {
  const { tree, revision } = Schema.decodeUnknownSync(Workspace.save)(value);
  const pending = [...tree.roots],
    seen = new Set<string>();
  while (pending.length) {
    const id = pending.pop()!;
    const b = tree.blocks[id];
    if (
      seen.has(id) ||
      !Object.hasOwn(tree.blocks, id) ||
      b.id !== id ||
      b.sources?.some((s) => !Object.hasOwn(tree.blocks, s))
    )
      throw Error("Invalid tree");
    seen.add(id);
    for (const child of b.children) pending.push(child);
  }
  if (!seen.size || seen.size !== Object.keys(tree.blocks).length)
    throw Error("Detached blocks");
  return { revision, tree };
}
export function workspace(
  project: string,
  dir = join(homedir(), ".folio", "projects"),
) {
  const file = join(
    dir,
    createHash("sha256").update(project).digest("hex") + ".json",
  );
  let state: { revision: number; tree: Tree | null } = existsSync(file)
    ? validate(JSON.parse(readFileSync(file, "utf8")))
    : { revision: 0, tree: null };
  // CLI processes cannot survive a host restart as live Folio requests.
  for (const b of Object.values(state.tree?.blocks || {}))
    if (b.state === "running") {
      delete b.runId;
      b.state = "error";
      b.error = "Host restarted. Check any worktree before retrying.";
    }
  return {
    read: () => state,
    save(value: unknown) {
      const input = validate(value);
      if (input.revision !== state.revision) return false;
      const next = { revision: state.revision + 1, tree: input.tree };
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      writeFileSync(file + ".tmp", JSON.stringify(next), { mode: 0o600 });
      renameSync(file + ".tmp", file);
      state = next;
      return next.revision;
    },
  };
}
