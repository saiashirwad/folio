import { equal, type Change } from "../../domain/changes.ts";
import {
  applyDelta,
  sameContent,
  withoutSummary,
  type Index,
} from "../../domain/indexed.ts";
import type { Block, Direction } from "../../domain/tree.ts";

// The store's own tree: its fields are replaced as it is edited.
export type Live = { roots: string[]; blocks: Record<string, Block> };

export function trail(parent: ReadonlyMap<string, string>, id: string) {
  const ids = [id];
  while (parent.has(ids[0])) ids.unshift(parent.get(ids[0])!);
  return ids;
}

// One edit's view of the tree. Reads see earlier writes of the same edit.
// Only the blocks it writes are copied.
export type Draft = {
  get(id: string): Block | undefined;
  // A copy of the block that is safe to mutate.
  edit(id: string): Block;
  insert(
    kind: Block["kind"],
    text: string,
    parent?: string,
    id?: string
  ): Block;
  put(block: Block): void;
  remove(id: string): void;
  // The root order, safe to mutate.
  roots(): string[];
  // The parent as it was before this edit.
  parent(id: string): string | undefined;
};

export type Pair = [before: Block | null, after: Block | null];
export type Edited = { roots?: [string[], string[]]; blocks: Pair[] };

// Runs `fn` against a draft, then writes its changed blocks into `tree.blocks`
// in place and keeps `index`, which must be the index of `tree`, current.
// Blocks are replaced, never mutated, so an unchanged block keeps its identity.
// Returns the before and after of each changed block, or undefined when nothing
// changed.
export function edit(
  tree: Live,
  index: Index,
  fn: (t: Draft) => void
): Edited | undefined {
  const staged = new Map<string, Block | null>();
  let roots: string[] | undefined;
  const current = (id: string) =>
    Object.hasOwn(tree.blocks, id) ? tree.blocks[id] : undefined;
  const draft: Draft = {
    get: (id) => (staged.has(id) ? (staged.get(id) ?? undefined) : current(id)),
    edit(id) {
      const open = staged.get(id);
      if (open) return open;
      const b = tree.blocks[id];
      const copy = { ...b, children: [...b.children] };
      staged.set(id, copy);
      return copy;
    },
    insert(kind, text, parent, id = crypto.randomUUID()) {
      const b: Block = { kind, id, text, children: [] };
      staged.set(id, b);
      if (parent) draft.edit(parent).children.push(id);
      else draft.roots().unshift(id);
      return b;
    },
    put: (block) => void staged.set(block.id, block),
    remove: (id) => void staged.set(id, null),
    roots: () => (roots ??= [...tree.roots]),
    parent: (id) => index.parent.get(id),
  };
  fn(draft);

  const pairs = new Map<string, Pair>();
  for (const [id, after] of staged) {
    const before = current(id) ?? null;
    if (!equal(before, after)) pairs.set(id, [before, after]);
  }
  const put: Block[] = [],
    del: string[] = [];
  for (const [id, [, after]] of pairs)
    if (after) put.push(after);
    else del.push(id);
  applyDelta(index, { put, del });
  // A summary must not outlive the branch it describes, whether it is already
  // shown or still being written. Only the ancestors of a change can hold one.
  const stale = new Set<string>();
  for (const [before, after] of pairs.values()) {
    if (!after || (before && sameContent(before, after))) continue;
    for (
      let id: string | undefined = after.id;
      id && !stale.has(id);
      id = index.parent.get(id)
    )
      stale.add(id);
  }
  const unsummarized: Block[] = [];
  for (const id of stale) {
    const pair = pairs.get(id);
    const was = pair ? pair[0] : current(id);
    const now = current(id);
    const b = was && now && withoutSummary(was, now);
    if (!b) continue;
    unsummarized.push(b);
    pairs.set(id, [was, b]);
  }
  applyDelta(index, { put: unsummarized, del: [] });
  const edited: Edited = { blocks: [...pairs.values()] };
  if (roots && !equal(tree.roots, roots)) {
    edited.roots = [tree.roots, roots];
    tree.roots = roots;
  }
  return edited.roots || edited.blocks.length ? edited : undefined;
}

// Folds a later edit into an earlier one, so one user action sends one change.
export function merge(into: Edited | undefined, next: Edited): Edited {
  if (!into) return next;
  const pairs = new Map(into.blocks.map((pair) => [pairId(pair), pair]));
  for (const pair of next.blocks) {
    const first = pairs.get(pairId(pair));
    pairs.set(pairId(pair), first ? [first[0], pair[1]] : pair);
  }
  const merged: Edited = { blocks: [...pairs.values()] };
  const before = into.roots?.[0] ?? next.roots?.[0];
  const after = next.roots?.[1] ?? into.roots?.[1];
  if (before && after) merged.roots = [before, after];
  return merged;
}
const pairId = ([before, after]: Pair) => (before ?? after)!.id;

export function toChange(edited: Edited): Change | undefined {
  const blocks = edited.blocks.filter(([a, b]) => !equal(a, b));
  const roots =
    edited.roots && !equal(...edited.roots) ? edited.roots : undefined;
  if (!roots && !blocks.length) return;
  return { id: crypto.randomUUID(), roots, blocks };
}

export function move(t: Draft, focus: string, id: string, dir: Direction) {
  if (id === focus) return;
  const p = t.parent(id);
  if (!p) return;
  const i = t.get(p)!.children.indexOf(id);
  if (dir === "in") {
    if (i === 0) return;
    const prev = t.edit(t.get(p)!.children[i - 1]);
    prev.collapsed = false;
    t.edit(id).indented = true;
    prev.children.push(...t.edit(p).children.splice(i, 1));
  } else if (dir === "out") {
    const gp = t.parent(p);
    if (!gp || p === focus) return;
    t.edit(id).indented = false;
    const group = t.edit(gp).children;
    group.splice(group.indexOf(p) + 1, 0, ...t.edit(p).children.splice(i, 1));
  } else {
    const to = i + (dir === "up" ? -1 : 1);
    if (to < 0 || to >= t.get(p)!.children.length) return;
    const siblings = t.edit(p).children;
    siblings.splice(to, 0, ...siblings.splice(i, 1));
  }
}
