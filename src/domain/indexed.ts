import type { Block, Tree } from "./tree.ts";

export class Conflict extends Error {}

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

// A tree with the lookups an edit needs, so its cost follows the change and
// not the folio. `tree.blocks` stays the dictionary for direct lookup.
export type Index = {
  tree: Tree;
  parent: Map<string, string>;
  position: Map<string, number>;
  citedBy: Map<string, Set<string>>;
  runningIds: Set<string>;
};
// The canonical blocks one revision stored, whole. Never a before-image.
export type Delta = {
  revision: number;
  put: Block[];
  del: string[];
  roots?: string[];
};
export type Page = { epoch: string; head: number; deltas: Delta[] };
export type Receipt = { epoch: string; revision: number };

// What prompt and breadcrumb code reads: a block and the block above it.
export type Outline = {
  get: (id: string) => Block | undefined;
  parent: (id: string) => string | undefined;
};

const own = (tree: Tree, id: string) =>
  Object.hasOwn(tree.blocks, id) ? tree.blocks[id] : undefined;

function link({ parent, position, citedBy, runningIds }: Index, b: Block) {
  for (const [at, child] of b.children.entries()) {
    parent.set(child, b.id);
    position.set(child, at);
  }
  for (const source of b.sources ?? []) {
    const citing = citedBy.get(source);
    if (citing) citing.add(b.id);
    else citedBy.set(source, new Set([b.id]));
  }
  if (b.state === "running") runningIds.add(b.id);
}
function unlink({ parent, position, citedBy, runningIds }: Index, b: Block) {
  for (const child of b.children) {
    if (parent.get(child) !== b.id) continue;
    parent.delete(child);
    position.delete(child);
  }
  for (const source of b.sources ?? []) {
    const citing = citedBy.get(source);
    if (citing?.delete(b.id) && !citing.size) citedBy.delete(source);
  }
  runningIds.delete(b.id);
}
export function indexTree(tree: Tree): Index {
  const index: Index = {
    tree,
    parent: new Map(),
    position: new Map(),
    citedBy: new Map(),
    runningIds: new Set(),
  };
  for (const b of Object.values(tree.blocks)) link(index, b);
  return index;
}
// Stores a revision's after-images in place. Blocks it does not name keep their
// identity. Visits the named blocks, their children and their sources only.
export function applyDelta(index: Index, delta: Omit<Delta, "revision">) {
  const { tree } = index;
  // Release every old link first: a moved child is named by both parents.
  for (const id of [...delta.del, ...delta.put.map((b) => b.id)]) {
    const old = own(tree, id);
    if (old) unlink(index, old);
  }
  for (const id of delta.del) delete tree.blocks[id];
  for (const b of delta.put) {
    tree.blocks[b.id] = b;
    link(index, b);
  }
  if (delta.roots) tree.roots = delta.roots;
}
export const outline = (index: {
  tree: Tree;
  parent: ReadonlyMap<string, string>;
}): Outline => ({
  get: (id) => own(index.tree, id),
  parent: (id) => index.parent.get(id),
});
// From the root down to `id`, following only the ancestors.
export function pathIn(view: Outline, id: string) {
  const ids = [id];
  for (let up = view.parent(id); up !== undefined; up = view.parent(up))
    ids.unshift(up);
  return ids;
}

// What a branch summary stands for. Folding, run state and settings leave it valid.
const content = (b: Block) => [b.text, b.heading, b.children];
export const sameContent = (a: Block, b: Block) =>
  equal(content(a), content(b));

// A summary must not outlive the branch it describes, whether it is already
// shown or still being written. Returns the block to store, if it has to change.
export function withoutSummary(was: Block, now: Block) {
  const writing =
    was.state === "running" &&
    was.runId === now.runId &&
    (was.rewrite?.mode === "summarize" || was.rewrite?.branch) &&
    !was.rewrite.passage;
  if (now.summary === undefined && !(writing && now.staleRun !== now.runId))
    return;
  const b = { ...now };
  if (b.summary !== undefined) {
    delete b.summary;
    if (b.collapsed) b.collapsed = false;
  }
  if (writing) b.staleRun = b.runId;
  return b;
}

// Uncommitted writes over an index. Reads see them, the index does not, and
// dropping the stage undoes them. Blocks are replaced, never edited in place.
export function stage(index: Index) {
  const base = index.tree;
  const blocks = new Map<string, Block | undefined>();
  const parent = new Map<string, string | undefined>();
  // Citations added (true) and withdrawn (false), by cited block.
  const cited = new Map<string, Map<string, boolean>>();
  let roots: string[] | undefined;
  let rootIds: Set<string> | undefined;
  // How things stood before the writes that `seal` has not yet checked.
  let prior = new Map<string, Block | undefined>();
  let priorRoots: string[] | undefined;

  const get = (id: string) => (blocks.has(id) ? blocks.get(id) : own(base, id));
  const parentOf = (id: string) =>
    parent.has(id) ? parent.get(id) : index.parent.get(id);
  const currentRoots = () => roots ?? base.roots;
  function set(id: string, b: Block | undefined) {
    if (!prior.has(id)) prior.set(id, get(id));
    blocks.set(id, b);
  }
  function cite(source: string, by: string, on: boolean) {
    let marks = cited.get(source);
    if (!marks) cited.set(source, (marks = new Map()));
    marks.set(by, on);
  }
  function isCited(id: string) {
    const marks = cited.get(id);
    for (const [, on] of marks ?? []) if (on) return true;
    for (const by of index.citedBy.get(id) ?? [])
      if (marks?.get(by) !== false) return true;
    return false;
  }

  // Every block hangs exactly once below a root and every reference resolves,
  // judged from the written blocks and their ancestor paths alone.
  function check() {
    // Blocks that lost their place, and blocks that were given one.
    const moved: string[] = [];
    for (const [id, was] of prior) {
      if (!was) {
        moved.push(id);
        continue;
      }
      const kept = new Set(get(id)?.children);
      for (const child of was.children)
        if (!kept.has(child) && parentOf(child) === id) {
          parent.set(child, undefined);
          moved.push(child);
        }
      for (const source of was.sources ?? []) cite(source, id, false);
    }
    for (const [id, was] of prior) {
      const now = get(id);
      if (!now) continue;
      if (now.id !== id) throw new Conflict();
      const had = new Set(was?.children),
        seen = new Set<string>();
      for (const child of now.children) {
        if (seen.has(child)) throw new Conflict();
        seen.add(child);
        if (had.has(child)) continue;
        if (!get(child) || parentOf(child) !== undefined) throw new Conflict();
        parent.set(child, id);
        moved.push(child);
      }
      for (const source of now.sources ?? []) {
        if (!get(source)) throw new Conflict();
        cite(source, id, true);
      }
    }
    const top = currentRoots();
    // Until the root list changes, the original parent index determines
    // membership even for a block that has since moved or been deleted.
    const isRoot = (id: string) =>
      rootIds
        ? rootIds.has(id)
        : !index.parent.has(id) && Object.hasOwn(base.blocks, id);
    if (priorRoots) {
      if (rootIds?.size !== top.length) throw new Conflict();
      for (const id of priorRoots) if (!isRoot(id)) moved.push(id);
      const had = new Set(priorRoots);
      for (const id of top) if (!had.has(id)) moved.push(id);
      if (top.some((id) => !get(id))) throw new Conflict();
    }
    for (const [id, was] of prior)
      if (
        was &&
        !get(id) &&
        (parentOf(id) !== undefined || isRoot(id) || isCited(id))
      )
        throw new Conflict();
    const placed = new Set<string>();
    for (const start of moved) {
      if (!get(start)) continue;
      const walked = new Set<string>();
      for (let id = start; !placed.has(id);) {
        // Below its own descendant.
        if (walked.has(id)) throw new Conflict();
        walked.add(id);
        const up = parentOf(id);
        // Neither both a root and a child, nor left without a place.
        if (isRoot(id) === (up !== undefined)) throw new Conflict();
        if (up === undefined) break;
        id = up;
      }
      for (const id of walked) placed.add(id);
    }
  }
  function dropStaleSummaries() {
    const stale = new Set<string>();
    for (const [id, was] of prior) {
      const now = get(id);
      if (!now || (was && sameContent(was, now))) continue;
      for (
        let up: string | undefined = id;
        up !== undefined && !stale.has(up);
        up = parentOf(up)
      )
        stale.add(up);
    }
    for (const id of stale) {
      const was = prior.has(id) ? prior.get(id) : get(id),
        now = get(id);
      const next = was && now && withoutSummary(was, now);
      if (next) set(id, next);
    }
  }

  return {
    get,
    parent: parentOf,
    roots: currentRoots,
    put: (b: Block) => set(b.id, b),
    remove: (id: string) => set(id, undefined),
    setRoots(next: string[]) {
      priorRoots ??= currentRoots();
      roots = next;
      rootIds = new Set(next);
    },
    // Checks the writes since the last seal and drops the summaries they
    // outdate. Throws Conflict and leaves the stage unusable when they break
    // the tree.
    seal() {
      check();
      dropStaleSummaries();
      prior = new Map();
      priorRoots = undefined;
    },
    // What to store. Writes that restored the indexed value are left out.
    delta(): Omit<Delta, "revision"> {
      const put: Block[] = [],
        del: string[] = [];
      for (const [id, b] of blocks) {
        const old = own(base, id);
        if (b && !equal(b, old)) put.push(b);
        else if (!b && old) del.push(id);
      }
      return {
        put,
        del,
        ...(roots && !equal(roots, base.roots) ? { roots } : {}),
      };
    },
  };
}
export type Stage = ReturnType<typeof stage>;

function expanded(block: Block, focus: string, single: boolean) {
  if (block.id === focus) return !block.collapsed || !block.summary;
  return !block.collapsed && !(single && block.kind === "question");
}

// A remote fold can hide several ancestors. Keep the outermost closed one,
// or return to the focus if the branch moved outside this zoom.
export function visibleCursor(
  { tree: { blocks }, parent }: Index,
  focus: string,
  active: string,
  single: boolean
) {
  let cursor = active;
  for (let id = active; id !== focus;) {
    const above = parent.get(id);
    if (!above) return focus;
    if (!expanded(blocks[above], focus, single)) cursor = above;
    id = above;
  }
  return cursor;
}

// Move one row in outline order. Only the edges between this row and its
// neighbor matter, even in a wide article. Recover a hidden cursor first.
export function neighbor(
  index: Index,
  focus: string,
  active: string,
  up: boolean,
  single: boolean
): string {
  const {
    tree: { blocks },
    parent,
    position,
  } = index;
  const open = (id: string) => expanded(blocks[id], focus, single);
  const cursor = visibleCursor(index, focus, active, single);
  if (cursor !== active) return cursor;
  if (!up && open(active)) {
    const first = blocks[active].children.find((id) => blocks[id]);
    if (first) return first;
  }
  for (let id = active; id !== focus;) {
    const above = parent.get(id)!;
    const siblings = blocks[above].children;
    const dir = up ? -1 : 1;
    for (
      let i = position.get(id)! + dir;
      i >= 0 && i < siblings.length;
      i += dir
    ) {
      let next = siblings[i];
      if (!blocks[next]) continue;
      if (!up) return next;
      while (open(next)) {
        const last = blocks[next].children.findLast((key) => blocks[key]);
        if (!last) break;
        next = last;
      }
      return next;
    }
    if (up) return above;
    id = above;
  }
  return active;
}
