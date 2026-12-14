import { Schema } from "effect";

import { RunId } from "./contract.ts";
import type { Tree, Block } from "./tree.ts";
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

const equal = (a: unknown, b: unknown) =>
  JSON.stringify(a) === JSON.stringify(b);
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
// Concurrent inserts into the same branch retain both sets of children.
// Never silently overwrite conflicting text or reorder another editor's work.
function order(
  before: readonly string[],
  after: readonly string[],
  current: string[]
) {
  if (equal(before, current) || equal(after, current)) return [...after];
  if (equal(before, after)) return current;
  const known = new Set(before);
  if (
    !equal(
      after.filter((id) => known.has(id)),
      before
    )
  )
    throw new Conflict();
  const result = [...current];
  for (let i = 0; i < after.length; i++) {
    const id = after[i];
    if (known.has(id) || result.includes(id)) continue;
    const index = i === 0 ? 0 : result.indexOf(after[i - 1]) + 1;
    result.splice(index, 0, id);
  }
  return result;
}
export function applyChange(tree: Tree, change: Change): Tree {
  const next: Tree = {
    roots: change.roots ? order(...change.roots, tree.roots) : tree.roots,
    blocks: { ...tree.blocks },
  };
  for (const [a, b] of change.blocks) {
    const id = a?.id ?? b?.id;
    if (!id || (b && id !== b.id) || Object.hasOwn(Object.prototype, id))
      throw new Conflict();
    const current = next.blocks[id];
    if (!a || !b || !current) {
      if (!equal(current ?? null, a)) throw new Conflict();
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
      if (key === "children" || equal(a[key], b[key])) continue;
      if (!equal(a[key], current[key]) && !equal(b[key], current[key]))
        throw new Conflict();
      if (b[key] === undefined) delete merged[key];
      else Object.assign(merged, { [key]: b[key] });
    }
    next.blocks[id] = merged;
  }
  return next;
}
