import { Schema } from "effect";

import { RunId } from "./contract.ts";
import {
  Conflict,
  equal,
  indexTree,
  sameContent,
  stage,
  withoutSummary,
  type Stage,
} from "./indexed.ts";
import { parents, type Tree, type Block } from "./tree.ts";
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

export { Conflict, equal };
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

// A summary must not outlive the branch it describes, whether it is already shown
// or still being written. Blocks are replaced, never mutated: `after` may share
// them with `before`.
export function dropStaleSummaries(before: Tree, after: Tree) {
  const parent = parents(after),
    stale = new Set<string>();
  for (const b of Object.values(after.blocks)) {
    const old = before.blocks[b.id];
    if (old === b || (old && sameContent(old, b))) continue;
    for (
      let id: string | undefined = b.id;
      id && !stale.has(id);
      id = parent.get(id)
    )
      stale.add(id);
  }
  for (const id of stale) {
    const was = before.blocks[id];
    const next = was && withoutSummary(was, after.blocks[id]);
    if (next) after.blocks[id] = next;
  }
}

// Merges a change into the staged tree, reading only the blocks it names, then
// checks the result. Throws Conflict when the two histories cannot combine.
export function merge(staged: Stage, change: Change) {
  if (change.roots) {
    const current = staged.roots(),
      next = order(...change.roots, current);
    if (!equal(next, current)) staged.setRoots(next);
  }
  // A concurrent branch deletion may already have removed some of these
  // children. A child moved elsewhere still exists and must conflict.
  const removed = new Set<string>();
  for (const [a, b] of change.blocks)
    if (a && !b && !staged.get(a.id)) removed.add(a.id);
  for (const [a, b] of change.blocks) {
    const id = a?.id ?? b?.id;
    if (!id || (b && id !== b.id) || Object.hasOwn(Object.prototype, id))
      throw new Conflict();
    const current = staged.get(id);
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
      if (b) staged.put(b);
      else if (current?.state === "running") throw new Conflict();
      else staged.remove(id);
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
      // Unfolded is written as false or left out, so a change between the two
      // says nothing about a fold made elsewhere, such as by a summary that
      // completed in the meantime. A new child below still drops that summary
      // and unfolds the block.
      if (
        key === "collapsed" &&
        !a.collapsed &&
        !b.collapsed &&
        current.collapsed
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
    staged.put(merged);
  }
  // Lists that merge cleanly can still leave a block in two places, below its own
  // descendant or below a deleted block: the two moves conflict.
  staged.seal();
}

// The tree after `change`. `tree` and the blocks it keeps are left untouched.
export function applyChange(tree: Tree, change: Change): Tree {
  const staged = stage(indexTree(tree));
  merge(staged, change);
  const { put, del, roots = tree.roots } = staged.delta();
  const blocks = { ...tree.blocks };
  for (const id of del) delete blocks[id];
  for (const b of put) blocks[b.id] = b;
  return { roots, blocks };
}
