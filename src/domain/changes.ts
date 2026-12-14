import { Schema } from "effect";

import { RunId } from "./contract.ts";
import { intact, parents, type Tree, type Block } from "./tree.ts";
import { BlockSchema } from "./workspace.ts";

export const Change = Schema.Struct({
  id: RunId,
  roots: Schema.optional(
    Schema.Tuple([Schema.Array(Schema.String), Schema.Array(Schema.String)])
  ),
  blocks: Schema.Array(
    Schema.Tuple([Schema.NullOr(BlockSchema), Schema.NullOr(BlockSchema)])
  ),
});
export type Change = typeof Change.Type;

// Compares values as they are stored: neither key order nor an undefined field
// matters. Effect's Equal caches by object pair, and blocks are edited in place.
export function equal(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a) || Array.isArray(b))
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((item, i) => equal(item, b[i]))
    );
  const x = a as Record<string, unknown>,
    y = b as Record<string, unknown>;
  return (
    Object.keys(x).every((key) => equal(x[key], y[key])) &&
    Object.keys(y).every((key) => Object.hasOwn(x, key) || y[key] === undefined)
  );
}
export function diff(before: Tree, after: Tree): Change {
  const blocks: [Block | null, Block | null][] = [];
  for (const id of new Set([
    ...Object.keys(before.blocks),
    ...Object.keys(after.blocks),
  ])) {
    const a = before.blocks[id] ?? null,
      b = after.blocks[id] ?? null;
    if (!equal(a, b)) blocks.push([a, b]);
  }
  return {
    id: crypto.randomUUID(),
    roots: equal(before.roots, after.roots)
      ? undefined
      : [before.roots, after.roots],
    blocks,
  };
}

export class Conflict extends Error {}
// Three-way merge of one ordered list. Inserts and removals from both editors
// combine. Never silently overwrite or reorder another editor's work.
function order(
  before: readonly string[],
  after: readonly string[],
  current: string[]
): string[] {
  if (equal(before, current) || equal(after, current)) return [...after];
  if (equal(before, after)) return current;
  const known = new Set(before),
    kept = new Set(after);
  function reordered(list: readonly string[]) {
    const present = new Set(list);
    return !equal(
      list.filter((id) => known.has(id)),
      before.filter((id) => present.has(id))
    );
  }
  // A removal (delete, indent, outdent) cannot be told apart from part of a move
  // once the other editor has reordered the list.
  const removes = before.some((id) => !kept.has(id));
  if (reordered(after)) {
    // If the other change only inserted siblings, anchor those insertions
    // in the reordered list, regardless of which device saved first.
    if (
      equal(
        current.filter((id) => known.has(id)),
        before
      )
    )
      return order(before, current, [...after]);
    throw new Conflict();
  }
  if (removes && reordered(current)) throw new Conflict();
  const result = current.filter((id) => !known.has(id) || kept.has(id));
  for (let i = 0; i < after.length; i++) {
    const id = after[i];
    if (known.has(id) || result.includes(id)) continue;
    // Follow the nearest preceding block the other editor left in this list.
    const anchor = after.slice(0, i).findLast((k) => result.includes(k));
    result.splice(anchor ? result.indexOf(anchor) + 1 : 0, 0, id);
  }
  return result;
}

// What a branch summary stands for. Folding, run state and settings leave it valid.
const content = (b: Block) => [b.text, b.heading, b.children];

// A summary must not outlive the branch it describes, whether it is already shown
// or still being written. Blocks are replaced, never mutated: `after` may share
// them with `before`.
export function dropStaleSummaries(before: Tree, after: Tree) {
  const parent = parents(after),
    stale = new Set<string>();
  for (const b of Object.values(after.blocks)) {
    const old = before.blocks[b.id];
    if (old === b || (old && equal(content(old), content(b)))) continue;
    for (
      let id: string | undefined = b.id;
      id && !stale.has(id);
      id = parent.get(id)
    )
      stale.add(id);
  }
  for (const id of stale) {
    const was = before.blocks[id];
    if (!was) continue;
    const b = { ...after.blocks[id] };
    if (b.summary !== undefined) {
      delete b.summary;
      if (b.collapsed) b.collapsed = false;
    }
    if (
      was.state === "running" &&
      was.runId === b.runId &&
      was.rewrite?.mode === "summarize" &&
      !was.rewrite.passage
    )
      b.staleRun = b.runId;
    after.blocks[id] = b;
  }
}

export function applyChange(tree: Tree, change: Change): Tree {
  const next: Tree = {
    roots: change.roots ? order(...change.roots, tree.roots) : tree.roots,
    blocks: { ...tree.blocks },
  };
  // A concurrent branch deletion may already have removed some of these
  // children. A child moved elsewhere still exists and must conflict.
  const removed = new Set<string>();
  for (const [a, b] of change.blocks)
    if (a && !b && !tree.blocks[a.id]) removed.add(a.id);
  for (const [a, b] of change.blocks) {
    const id = a?.id ?? b?.id;
    if (!id || (b && id !== b.id) || Object.hasOwn(Object.prototype, id))
      throw new Conflict();
    const current = next.blocks[id];
    if (!a || !b || !current) {
      const prior =
        a && removed.size
          ? {
              ...a,
              children: a.children.filter((child) => !removed.has(child)),
            }
          : a;
      if (a && !current && (!b || equal(prior, b))) continue;
      if (!equal(current ?? null, prior)) throw new Conflict();
      if (b) next.blocks[id] = b;
      else if (current?.state === "running") throw new Conflict();
      else delete next.blocks[id];
      continue;
    }
    const merged = {
      ...current,
      children: order(a.children, b.children, current.children),
    };
    for (const key of new Set([...Object.keys(a), ...Object.keys(b)]) as Set<
      keyof Block
    >) {
      // A disconnected device may have seen a different summary run.
      // Recompute its marker below against the current branch.
      if (key === "children" || key === "staleRun" || equal(a[key], b[key]))
        continue;
      // Adding a child unfolds its parent. A summary completed in the
      // meantime will be invalidated by that same child below.
      if (
        key === "collapsed" &&
        b.collapsed === false &&
        current.summary &&
        !equal(a.children, b.children)
      )
        continue;
      // A summary is derived from the branch, so dropping one loses no content.
      if (
        !(key === "summary" && b[key] === undefined) &&
        !equal(a[key], current[key]) &&
        !equal(b[key], current[key])
      )
        throw new Conflict();
      if (b[key] === undefined) delete merged[key];
      else Object.assign(merged, { [key]: b[key] });
    }
    next.blocks[id] = merged;
  }
  // Lists that merge cleanly can still leave a block in two places, below its own
  // descendant or below a deleted block: the two moves conflict.
  if (!intact(next)) throw new Conflict();
  dropStaleSummaries(tree, next);
  return next;
}
