import type { BlockSchema, TreeSchema } from "./workspace.ts";
type Mutable<A> = { -readonly [K in keyof A]: A[K] };
export type Block = Mutable<typeof BlockSchema.Type>;
export type Tree = Mutable<Omit<typeof TreeSchema.Type, "blocks">> & {
  blocks: Record<string, Block>;
};
export function runSettings(b: Block) {
  return b.rewrite
    ? { provider: b.rewrite.provider, model: b.rewrite.model, write: false }
    : b.settings;
}
export type Direction = "up" | "down" | "in" | "out";
// A submitted question's answer blocks are its children. state, settings, worktree live on question / root.
export function insert(
  tree: Tree,
  kind: Block["kind"],
  text: string,
  parent?: string,
  id: string = crypto.randomUUID()
) {
  const b: Block = { kind, id, text, children: [] };
  tree.blocks[id] = b;
  if (parent) tree.blocks[parent].children.push(id);
  else tree.roots.unshift(id);
  return b;
}
export function parents(tree: Tree) {
  const map = new Map<string, string>();
  for (const b of Object.values(tree.blocks))
    for (const id of b.children) map.set(id, b.id);
  return map;
}
// Every block hangs exactly once below a root, and every reference resolves.
export function intact(tree: Tree) {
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
      return false;
    seen.add(id);
    for (const child of b.children) pending.push(child);
  }
  return seen.size === Object.keys(tree.blocks).length;
}
export function path(tree: Tree, id: string) {
  const parent = parents(tree),
    ids = [id];
  while (parent.has(ids[0])) ids.unshift(parent.get(ids[0])!);
  return ids;
}
// A heading opens a whole section. Skip loose body blocks between sections.
export function siblingIds(
  tree: Tree,
  parent: string | undefined,
  focus: string
) {
  const block = tree.blocks[focus];
  if (!parent)
    return tree.roots.filter(
      (id) => !!tree.blocks[id].archived === !!block.archived
    );
  return tree.blocks[parent].children.filter((id) => {
    const peer = tree.blocks[id];
    if (!peer) return false;
    if (block.heading) return !!peer.heading;
    if (block.kind === "question") return peer.kind === "question";
    return true;
  });
}
export function adjacentBlocks(tree: Tree, parent: string, focus: string) {
  const peers = siblingIds(tree, parent, focus);
  const index = peers.indexOf(focus);
  return { previous: peers[index - 1], next: peers[index + 1] };
}
export function visible(
  tree: Tree,
  focus: string,
  includeFolded = false,
  single = false
) {
  const list: string[] = [];
  function visit(id: string) {
    const b = tree.blocks[id];
    if (!b) return;
    list.push(id);
    if (single && id !== focus && b.kind === "question") return;
    if (includeFolded || !b.collapsed || (id === focus && !b.summary))
      b.children.forEach(visit);
  }
  visit(focus);
  return list;
}
// The shared tree plus the sessions only this device has. Returns `shared`
// itself when there are none.
export function adopt(shared: Tree, local: Tree): Tree {
  const merged: Tree = {
    roots: [...shared.roots],
    blocks: { ...shared.blocks },
  };
  const added: string[] = [];
  for (const root of local.roots) {
    const ids = visible(local, root, true);
    if (ids.some((id) => Object.hasOwn(shared.blocks, id))) continue;
    merged.roots.push(root);
    for (const id of ids) {
      const b = { ...local.blocks[id] };
      if (b.state === "running") {
        delete b.runId;
        b.state = "error";
        b.error =
          "Interrupted before migration. Check any worktree before retrying.";
      }
      merged.blocks[id] = b;
      added.push(id);
    }
  }
  if (!added.length) return shared;
  for (const id of added) {
    const b = merged.blocks[id];
    if (b.sources)
      b.sources = b.sources.filter((k) => Object.hasOwn(merged.blocks, k));
  }
  return merged;
}
export function move(tree: Tree, focus: string, id: string, dir: Direction) {
  if (id === focus) return;
  const parent = parents(tree),
    p = parent.get(id);
  if (!p) return;
  const siblings = tree.blocks[p].children,
    i = siblings.indexOf(id);
  if (dir === "in") {
    if (i === 0) return;
    const prev = tree.blocks[siblings[i - 1]];
    prev.collapsed = false;
    tree.blocks[id].indented = true;
    prev.children.push(...siblings.splice(i, 1));
  } else if (dir === "out") {
    const gp = parent.get(p);
    if (!gp || p === focus) return;
    tree.blocks[id].indented = false;
    const group = tree.blocks[gp].children;
    group.splice(group.indexOf(p) + 1, 0, ...siblings.splice(i, 1));
  } else {
    const to = i + (dir === "up" ? -1 : 1);
    if (to >= 0 && to < siblings.length)
      siblings.splice(to, 0, ...siblings.splice(i, 1));
  }
}

export const isPlayground = (block: Block) =>
  /^[`~]{3,}html-live\b/m.test(block.text);

// Revisions are ordinary child questions. Derive their links so moving or
// deleting a branch never leaves a separate version history out of sync.
export function playgroundLinks(tree: Tree) {
  const links = new Map<
    string,
    { parent?: string; children: { key: string; title: string }[] }
  >();
  function entry(id: string) {
    let value = links.get(id);
    if (!value) {
      value = { children: [] };
      links.set(id, value);
    }
    return value;
  }
  for (const source of Object.values(tree.blocks)) {
    if (!source.children.length || !isPlayground(source)) continue;
    for (const id of source.children) {
      const q = tree.blocks[id];
      if (q?.playground?.mode !== "revise") continue;
      // Follow headings and list items, stopping at nested questions.
      for (const child of visible(tree, q.id, true, true)) {
        const b = tree.blocks[child];
        if (b.kind === "answer" && isPlayground(b)) {
          entry(source.id).children.push({ key: child, title: q.text });
          entry(child).parent = source.id;
        }
      }
    }
  }
  return links;
}
