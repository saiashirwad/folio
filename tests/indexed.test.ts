import assert from "node:assert/strict";
import { test } from "node:test";

import { applyChange, Conflict, diff, merge } from "../src/domain/changes.ts";
import {
  applyDelta,
  indexTree,
  neighbor,
  outline,
  pathIn,
  stage,
  visibleCursor,
  type Index,
} from "../src/domain/indexed.ts";
import { promptFor, promptIn } from "../src/domain/prompt.ts";
import {
  insert,
  intact,
  path,
  visible,
  type Tree,
} from "../src/domain/tree.ts";

// Deterministic, so a failure names a seed that fails again.
function random(seed: number) {
  return () => {
    seed = (seed * 1_664_525 + 1_013_904_223) >>> 0;
    return seed / 2 ** 32;
  };
}
function grow(next: () => number, size: number) {
  const tree: Tree = { blocks: {}, roots: [] };
  const ids: string[] = [];
  for (let i = 0; i < size; i++) {
    const parent = next() < 0.15 ? undefined : ids[Math.floor(next() * i)];
    insert(tree, parent ? "note" : "root", "t" + i, parent, "b" + i);
    ids.push("b" + i);
  }
  return tree;
}
const pick = <A>(next: () => number, list: A[]) =>
  list[Math.floor(next() * list.length)];
// One edit of structure, sound or not: the merge has to tell which.
function mutate(next: () => number, tree: Tree, step: number) {
  const ids = Object.keys(tree.blocks);
  if (!ids.length) {
    insert(tree, "root", "again", undefined, "n" + step);
    return;
  }
  const a = tree.blocks[pick(next, ids)],
    b = tree.blocks[pick(next, ids)];
  const kind = Math.floor(next() * 9);
  if (kind === 0) a.text += "!";
  else if (kind === 1) insert(tree, "note", "new", a.id, "n" + step);
  else if (kind === 2) b.children.push(a.id);
  else if (kind === 3) {
    // A move, unless `b` is below `a`.
    for (const block of Object.values(tree.blocks))
      block.children = block.children.filter((id) => id !== a.id);
    tree.roots = tree.roots.filter((id) => id !== a.id);
    b.children.push(a.id);
  } else if (kind === 4) delete tree.blocks[a.id];
  else if (kind === 5) {
    // A removal with its subtree, which a citation can still forbid.
    const gone = [a.id];
    for (const id of gone) gone.push(...(tree.blocks[id]?.children ?? []));
    for (const id of gone) delete tree.blocks[id];
    for (const block of Object.values(tree.blocks))
      block.children = block.children.filter((id) => !gone.includes(id));
    tree.roots = tree.roots.filter((id) => !gone.includes(id));
  } else if (kind === 6) a.sources = [b.id, "missing".slice(0, next() * 9)];
  else if (kind === 7) a.sources = [b.id];
  else tree.roots.push(a.id);
}
function assertIndexed(index: Index) {
  const fresh = indexTree(index.tree);
  assert.deepEqual(index.parent, fresh.parent);
  assert.deepEqual(index.position, fresh.position);
  assert.deepEqual(index.citedBy, fresh.citedBy);
  assert.deepEqual(index.runningIds, fresh.runningIds);
}

test("the sparse check accepts exactly the edits that leave the whole tree intact", () => {
  let accepted = 0,
    refused = 0;
  for (let seed = 1; seed <= 40; seed++) {
    const next = random(seed);
    const index = indexTree(grow(next, 30));
    for (let step = 0; step < 60; step++) {
      const after = structuredClone(index.tree);
      mutate(next, after, step);
      const change = diff(index.tree, after);
      const staged = stage(index);
      const where = "seed " + seed + " step " + step;
      if (!intact(after)) {
        assert.throws(() => merge(staged, change), Conflict, where);
        refused++;
        continue;
      }
      merge(staged, change);
      applyDelta(index, staged.delta());
      // The merge may also drop summaries, never anything `after` kept.
      assert.deepEqual(index.tree, after, where);
      assertIndexed(index);
      accepted++;
    }
  }
  assert.ok(accepted > 500 && refused > 500, accepted + " / " + refused);
});

test("a discarded stage leaves the index as it was, and a later one reads its own writes", () => {
  const tree = grow(random(7), 20);
  const index = indexTree(tree),
    before = structuredClone(tree);
  const dropped = stage(index);
  dropped.put({ ...tree.blocks.b3, text: "Staged" });
  dropped.remove("b19");
  assert.equal(dropped.get("b3")?.text, "Staged");
  assert.deepEqual(index.tree, before);

  const staged = stage(index);
  staged.put({ id: "x", kind: "note", text: "First", children: [] });
  staged.put({
    ...tree.blocks.b3,
    children: [...tree.blocks.b3.children, "x"],
  });
  staged.seal();
  // A second operation in the same transaction hangs a block below the first.
  staged.put({ id: "y", kind: "note", text: "Second", children: [] });
  staged.put({ ...staged.get("x")!, children: ["y"] });
  staged.seal();
  assert.deepEqual(pathIn(staged, "y").slice(-3), ["b3", "x", "y"]);
  applyDelta(index, staged.delta());
  assert.ok(intact(index.tree));
  assertIndexed(index);
  assert.deepEqual(pathIn(outline(index), "y"), path(index.tree, "y"));
});

// Counts the blocks an operation looks up, and fails on any walk of them all.
function counted(tree: Tree) {
  const seen = new Set<string>();
  const blocks = new Proxy(tree.blocks, {
    get(target, key: string) {
      seen.add(key);
      return target[key];
    },
    getOwnPropertyDescriptor(target, key: string) {
      seen.add(key);
      return Reflect.getOwnPropertyDescriptor(target, key);
    },
    ownKeys() {
      throw Error("Enumerated every block");
    },
  });
  const roots = new Proxy(tree.roots, {
    get() {
      throw Error("Read the unchanged root list");
    },
  });
  return { tree: { roots, blocks }, seen };
}
// 200 sessions, each a chain 30 deep with 20 paragraphs at the end.
function large() {
  const tree: Tree = { blocks: {}, roots: [] };
  for (let s = 0; s < 200; s++) {
    let up = insert(tree, "root", "Session " + s, undefined, "s" + s).id;
    for (let d = 0; d < 30; d++)
      up = insert(tree, "note", "Level", up, "s" + s + "d" + d).id;
    for (let p = 0; p < 20; p++)
      insert(tree, "note", "Paragraph " + p, up, "s" + s + "p" + p);
  }
  return tree;
}

test("an edit, a wide insertion and a many-source Ask visit only their blocks and ancestor paths", () => {
  const tree = large();
  tree.blocks.s5.summary = "Stale after the edit";
  const total = Object.keys(tree.blocks).length;
  assert.equal(total, 200 * 51);
  const built = indexTree(tree);
  const { tree: watched, seen } = counted(tree);
  const index: Index = { ...built, tree: watched };

  const edited = structuredClone(tree.blocks.s5p3);
  edited.text = "Edited";
  let staged = stage(index);
  merge(staged, {
    id: crypto.randomUUID(),
    blocks: [[tree.blocks.s5p3, edited]],
  });
  let delta = staged.delta();
  // The block and the one summary above it.
  assert.deepEqual(delta.put.map((b) => b.id).sort(), ["s5", "s5p3"]);
  assert.equal(delta.put.find((b) => b.id === "s5")?.summary, undefined);
  // Itself, the 30 levels above it and the session.
  assert.equal(seen.size, 32);
  assert.ok(JSON.stringify(delta).length < 400);
  applyDelta(index, delta);

  seen.clear();
  const wide = structuredClone(tree.blocks.s9d29);
  const added = Array.from({ length: 500 }, (_, i) => ({
    id: "w" + i,
    kind: "note" as const,
    text: "Wide",
    children: [],
  }));
  wide.children.push(...added.map((b) => b.id));
  staged = stage(index);
  merge(staged, {
    id: crypto.randomUUID(),
    blocks: [
      [tree.blocks.s9d29, wide],
      ...added.map((b) => [null, b] as [null, typeof b]),
    ],
  });
  delta = staged.delta();
  assert.equal(delta.put.length, 501);
  // The parent, its 20 earlier children, the 500 new ones and 31 ancestors.
  assert.ok(seen.size <= 501 + 20 + 31, String(seen.size));
  applyDelta(index, delta);

  seen.clear();
  const sources = Array.from({ length: 40 }, (_, s) => "s" + (s + 20) + "p7");
  const question = {
    id: "q",
    kind: "question" as const,
    text: "Compare these",
    children: [],
    sources,
  };
  const parent = { ...tree.blocks.s1p0, children: ["q"] };
  staged = stage(index);
  merge(staged, {
    id: crypto.randomUUID(),
    blocks: [
      [tree.blocks.s1p0, parent],
      [null, question],
    ],
  });
  const prompt = promptIn(staged, "q");
  // Each source with its path, plus the question's own.
  assert.ok(seen.size <= 40 * 32 + 34, String(seen.size));
  applyDelta(index, staged.delta());
  assert.equal(prompt, promptFor(tree, "q"));
  assert.deepEqual([...built.citedBy.get("s20p7")!], ["q"]);
  assertIndexed({ ...built, tree });
});

test("the pure merge still returns a new tree and shares the blocks it kept", () => {
  const tree = grow(random(3), 12);
  const edited = structuredClone(tree);
  edited.blocks.b4.text = "Edited";
  const next = applyChange(tree, diff(tree, edited));
  assert.notEqual(next, tree);
  assert.equal(tree.blocks.b4.text, "t4");
  assert.equal(next.blocks.b4.text, "Edited");
  assert.equal(next.blocks.b5, tree.blocks.b5);
  assert.equal(next.roots, tree.roots);
});

test("indexed cursor steps follow the visible rows in both directions", () => {
  const tree = grow(random(42), 160);
  for (const [i, b] of Object.values(tree.blocks).entries()) {
    if (i % 5 === 2) b.collapsed = true;
    if (i % 7 === 3) b.kind = "question";
    if (i % 10 === 2) b.summary = "Folded";
  }
  const index = indexTree(tree);
  for (const focus of Object.keys(tree.blocks))
    for (const single of [true, false]) {
      const rows = visible(tree, focus, false, single);
      const shown = new Set(rows);
      for (const id of Object.keys(tree.blocks)) {
        const expected =
          pathIn(outline(index), id)
            .reverse()
            .find((k) => shown.has(k)) ?? focus;
        assert.equal(visibleCursor(index, focus, id, single), expected);
      }
      for (const [i, id] of rows.entries()) {
        assert.equal(
          neighbor(index, focus, id, true, single),
          rows[i - 1] ?? id
        );
        assert.equal(
          neighbor(index, focus, id, false, single),
          rows[i + 1] ?? id
        );
      }
    }
});

test("one step in a wide outline reads only neighboring siblings", () => {
  const tree: Tree = { roots: [], blocks: {} };
  const root = insert(tree, "root", "Title", undefined, "r");
  for (let i = 0; i < 5000; i++) insert(tree, "note", "Row", "r", "n" + i);
  const index = indexTree(tree);
  let reads = 0;
  root.children = new Proxy(root.children, {
    get(target, key, receiver) {
      reads++;
      return Reflect.get(target, key, receiver);
    },
  });
  assert.equal(neighbor(index, "r", "n4000", false, false), "n4001");
  assert.equal(neighbor(index, "r", "n4000", true, false), "n3999");
  assert.ok(reads < 10);
});
