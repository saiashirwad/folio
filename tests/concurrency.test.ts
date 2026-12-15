import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";

import { Effect } from "effect";

import { defaultModels } from "../src/client/state/session.ts";
import { createStore } from "../src/client/state/store.ts";
import { Conflict, diff, mergeOrder } from "../src/domain/changes.ts";
import { insert, move, type Block, type Tree } from "../src/domain/tree.ts";
import { workspace } from "../src/server/workspace.ts";

// r ─ p ─ a, b, c
function outline() {
  const tree: Tree = { blocks: {}, roots: [] };
  insert(tree, "root", "Root", undefined, "r");
  insert(tree, "note", "Parent", "r", "p");
  for (const id of ["a", "b", "c"]) insert(tree, "note", id, "p", id);
  return tree;
}
function edited(tree: Tree, fn: (t: Tree) => void) {
  const next = structuredClone(tree);
  fn(next);
  return next;
}
const change = (tree: Tree, fn: (t: Tree) => void) =>
  diff(tree, edited(tree, fn));

// A disposable database holding `tree`. `open` adds another connection to it.
function saved(t: TestContext, tree = outline()) {
  const dir = mkdtempSync(join(tmpdir(), "folio-merge-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  function open() {
    const db = workspace("test", dir);
    t.after(() => db.close());
    return db;
  }
  const db = open();
  db.save({ tree, revision: 0 });
  return { db, open, dir, tree: db.read().tree! };
}

function remove(tree: Tree, id: string) {
  for (const b of Object.values(tree.blocks))
    b.children = b.children.filter((k) => k !== id);
  delete tree.blocks[id];
}
const add = (tree: Tree) => {
  insert(tree, "note", "new", "p", "x");
  const list = tree.blocks.p.children;
  list.pop();
  list.splice(list.indexOf("b") + 1, 0, "x");
};

test("key order alone is neither a change nor a conflict", (t) => {
  const tree = outline();
  tree.blocks.b.settings = { provider: "codex", model: "", write: false };
  const { db } = saved(t, tree);
  const shuffled = edited(tree, (next) => {
    next.blocks.b = {
      settings: { write: false, model: "", provider: "codex" },
      children: [],
      text: "b",
      kind: "note",
      id: "b",
    };
  });
  assert.deepEqual(diff(tree, shuffled).blocks, []);
  db.apply(change(shuffled, (next) => remove(next, "b")));
  assert.deepEqual(db.read().tree!.blocks.p.children, ["a", "c"]);
});

const removals: [string, (t: Tree) => void, (t: Tree) => void][] = [
  [
    "delete",
    (tree) => remove(tree, "b"),
    (tree) => assert.equal(tree.blocks.b, undefined),
  ],
  [
    "indent",
    (tree) => move(tree, "r", "b", "in"),
    (tree) => assert.deepEqual(tree.blocks.a.children, ["b"]),
  ],
  [
    "outdent",
    (tree) => move(tree, "r", "b", "out"),
    (tree) => assert.deepEqual(tree.blocks.r.children, ["p", "b"]),
  ],
];
for (const [name, edit, moved] of removals)
  test(`an insert after b merges with a concurrent ${name} of b in either order`, (t) => {
    for (const reverse of [false, true]) {
      const { db, tree } = saved(t);
      const changes = [change(tree, add), change(tree, edit)];
      if (reverse) changes.reverse();
      for (const item of changes) db.apply(item);
      const merged = db.read().tree!;
      assert.deepEqual(merged.blocks.p.children, ["a", "x", "c"]);
      assert.equal(merged.blocks.x.text, "new");
      moved(merged);
    }
  });

test("an insert follows its moved anchor in either delivery order", (t) => {
  for (const reverse of [false, true]) {
    const { db, tree } = saved(t);
    const changes = [
      change(tree, add),
      change(tree, (next) => move(next, "r", "b", "up")),
    ];
    if (reverse) changes.reverse();
    for (const item of changes) db.apply(item);
    assert.deepEqual(db.read().tree!.blocks.p.children, ["b", "x", "a", "c"]);
  }
});

test("two devices can independently delete the same note", (t) => {
  const { db, tree } = saved(t);
  for (let i = 0; i < 2; i++)
    db.apply(change(tree, (next) => remove(next, "b")));
  assert.deepEqual(db.read().tree!.blocks.p.children, ["a", "c"]);
});

test("an insert falls back past every removed predecessor", (t) => {
  const { db, tree } = saved(t);
  db.apply(
    change(tree, (next) => {
      remove(next, "a");
      remove(next, "b");
    })
  );
  db.apply(change(tree, add));
  assert.deepEqual(db.read().tree!.blocks.p.children, ["x", "c"]);
});

test("conflicting moves are rejected in either order and change nothing", (t) => {
  // Already indented once, so no block field differs between these two moves.
  const tree = outline();
  tree.blocks.b.indented = true;
  const indent = (next: Tree) => move(next, "r", "b", "in");
  const cases: [string, (t: Tree) => void, (t: Tree) => void][] = [
    ["two destinations", indent, (next) => move(next, "r", "b", "out")],
    ["deleted and indented", indent, (next) => remove(next, "b")],
    [
      "deleted and reordered",
      (next) => move(next, "r", "b", "up"),
      (next) => remove(next, "b"),
    ],
    [
      "moved into each other",
      indent,
      (next) => {
        move(next, "r", "a", "down");
        move(next, "r", "a", "in");
      },
    ],
    [
      "cited and deleted",
      (next) => {
        insert(next, "root", "Combined", undefined, "n").sources = ["c"];
      },
      (next) => remove(next, "c"),
    ],
  ];
  for (const [name, first, second] of cases)
    for (const [x, y] of [
      [first, second],
      [second, first],
    ]) {
      const { db, open, tree: base } = saved(t, tree);
      db.apply(change(base, x));
      const before = structuredClone(db.read());
      assert.throws(() => db.apply(change(base, y)), Conflict, name);
      assert.deepEqual(db.read(), before, name);
      assert.deepEqual(open().read(), before, name);
    }
});

test("the read cache takes a write on commit and never a rolled back one", (t) => {
  const { db, open, dir, tree } = saved(t);
  const other = open();
  const file = new DatabaseSync(
    join(dir, createHash("sha256").update("test").digest("hex") + ".sqlite")
  );
  t.after(() => file.close());
  const rename = (text: string) =>
    change(tree, (next) => {
      next.blocks.a.text = text;
    });

  file.exec(
    "CREATE TRIGGER fail BEFORE INSERT ON changes BEGIN SELECT RAISE(ABORT,'disk'); END"
  );
  assert.throws(() => db.apply(rename("Lost")), /disk/);
  file.exec("DROP TRIGGER fail");
  // Reaches the revision the rolled back write would have had.
  other.apply(rename("Kept"));
  assert.equal(db.read().tree!.blocks.a.text, "Kept");

  db.apply(
    change(db.read().tree!, (next) => {
      next.blocks.a.text = "Committed";
    })
  );
  // Behind the revision's back: only a cached snapshot can still say Committed.
  file.exec(
    "UPDATE blocks SET json=replace(json,'Committed','Reread from disk')"
  );
  assert.equal(db.read().tree!.blocks.a.text, "Committed");
});

function request(tree: Tree, id: string, patch: Partial<Block>) {
  const runId = crypto.randomUUID();
  const next = edited(tree, (draft) => {
    Object.assign(draft.blocks[id], { state: "running", runId, ...patch });
  });
  return { runId, change: diff(tree, next) };
}
test("a descendant edited during a branch rewrite invalidates the whole answer", (t) => {
  const { db, tree } = saved(t);
  const job = request(tree, "p", {
    rewrite: {
      mode: "rewrite",
      branch: true,
      source: "Parent",
      start: 0,
      end: 6,
      passage: false,
      instruction: "Rewrite all",
      provider: "codex",
      model: "",
    },
  });
  db.apply(job.change);
  db.claim();
  db.apply(
    change(db.read().tree!, (next) => {
      next.blocks.a.text = "Changed elsewhere";
    })
  );
  db.finish(job.runId, {
    text: '[{"index":0,"markdown":"Old parent"},{"index":1,"markdown":"Old child"}]',
  });
  const { blocks } = db.read().tree!;
  assert.match(blocks.p.error!, /Branch changed/);
  assert.equal(blocks.p.text, "Parent");
  assert.equal(blocks.a.text, "Changed elsewhere");
});

test("a changed sibling invalidates every edit in a selected range", (t) => {
  const { db, tree } = saved(t);
  const job = request(tree, "a", {
    rewrite: {
      mode: "rewrite",
      source: "a",
      start: 0,
      end: 1,
      passage: false,
      selection: [
        { id: "a", text: "a" },
        { id: "b", text: "b" },
      ],
      instruction: "Rewrite selected blocks",
      provider: "codex",
      model: "",
    },
  });
  db.apply(job.change);
  db.claim();
  db.apply(
    change(db.read().tree!, (next) => {
      next.blocks.b.text = "Newer";
    })
  );
  db.finish(job.runId, {
    text: '[{"index":0,"markdown":"Overwrite A"},{"index":1,"markdown":"Overwrite B"}]',
  });
  const { blocks } = db.read().tree!;
  assert.match(blocks.a.error!, /Selection changed/);
  assert.equal(blocks.a.text, "a");
  assert.equal(blocks.b.text, "Newer");
});

function summarize(db: ReturnType<typeof workspace>, id: string) {
  const tree = db.read().tree!;
  const source = tree.blocks[id].text;
  const job = request(tree, id, {
    rewrite: {
      mode: "summarize",
      source,
      start: 0,
      end: source.length,
      passage: false,
      instruction: "Summarize",
      provider: "codex",
      model: "",
    },
  });
  db.apply(job.change);
  db.claim();
  return job.runId;
}

test("adding a note before seeing a completed summary unfolds the branch", (t) => {
  const { db } = saved(t);
  const run = summarize(db, "p");
  const offline = change(db.read().tree!, (next) => {
    insert(next, "note", "Remember this", "p", "new");
    next.blocks.p.collapsed = false;
  });
  db.finish(run, { text: "Old summary" });
  assert.equal(db.read().tree!.blocks.p.collapsed, true);
  db.apply(offline);
  const { blocks } = db.read().tree!;
  assert.equal(blocks.p.collapsed, false);
  assert.equal(blocks.p.summary, undefined);
  assert.ok(blocks.p.children.includes("new"));
});

test("stopping a stale summary clears its run marker before retry", (t) => {
  const { db } = saved(t);
  const run = summarize(db, "p");
  db.apply(
    change(db.read().tree!, (next) => {
      next.blocks.b.text = "edited";
    })
  );
  assert.equal(db.read().tree!.blocks.p.staleRun, run);
  db.finish(run, { error: "Stopped." });
  assert.equal(db.read().tree!.blocks.p.staleRun, undefined);
  db.finish(summarize(db, "p"), { text: "Updated" });
  assert.equal(db.read().tree!.blocks.p.summary, "Updated");
});

test("an offline edit invalidates the current summary even if it saw an older run", (t) => {
  for (const offlineFirst of [true, false]) {
    const { db } = saved(t);
    const old = summarize(db, "p");
    const offline = change(db.read().tree!, (next) => {
      next.blocks.p.staleRun = old;
      next.blocks.b.text = "offline edit";
    });
    db.finish(old, { error: "Stopped." });
    const current = summarize(db, "p");
    const online = change(db.read().tree!, (next) => {
      next.blocks.a.text = "online edit";
    });
    for (const edit of offlineFirst ? [offline, online] : [online, offline])
      db.apply(edit);
    const { blocks } = db.read().tree!;
    assert.equal(blocks.p.staleRun, current);
    assert.equal(blocks.b.text, "offline edit");
    assert.equal(blocks.a.text, "online edit");
    db.finish(current, { text: "Outdated" });
    assert.match(db.read().tree!.blocks.p.error!, /Branch changed/);
  }
});

test("deleting a branch and one of its children merges in either order", (t) => {
  for (const childFirst of [true, false]) {
    const { db, tree } = saved(t);
    const child = change(tree, (next) => remove(next, "a"));
    const branch = change(tree, (next) => {
      for (const id of ["p", "a", "b", "c"]) remove(next, id);
    });
    for (const edit of childFirst ? [child, branch] : [branch, child])
      db.apply(edit);
    assert.deepEqual(Object.keys(db.read().tree!.blocks), ["r"]);
  }
});

const during: [string, (t: Tree) => void, string?][] = [
  ["a child is edited", (next) => (next.blocks.b.text = "newer")],
  ["a grandchild is added", (next) => insert(next, "note", "n", "b")],
  ["a child is deleted", (next) => remove(next, "b")],
  [
    "a childless block gets a child",
    (next) => insert(next, "note", "n", "a"),
    "a",
  ],
];
for (const [name, edit, target = "p"] of during)
  test(`a summary requested before ${name} is discarded, then can be retried`, (t) => {
    const { db, open } = saved(t);
    const run = summarize(db, target);
    const phone = open();
    phone.apply(change(phone.read().tree!, edit));
    db.finish(run, { text: "Old summary" });
    const block = db.read().tree!.blocks[target];
    assert.equal(block.summary, undefined);
    assert.equal(block.text, target === "p" ? "Parent" : "a");
    assert.notEqual(block.collapsed, true);
    assert.equal(block.state, "error");
    assert.match(block.error!, /Branch changed/);
    assert.equal(block.staleRun, undefined);

    const retry = summarize(db, target);
    db.finish(retry, { text: "New summary" });
    const done = db.read().tree!.blocks[target];
    assert.equal(done.state, undefined);
    assert.equal(done.summary ?? done.text, "New summary");
  });

test("folding and edits outside the branch leave a pending summary valid", (t) => {
  const { db } = saved(t);
  const run = summarize(db, "p");
  db.apply(
    change(db.read().tree!, (next) => {
      next.blocks.b.collapsed = true;
      insert(next, "note", "elsewhere", "r");
    })
  );
  db.finish(run, { text: "Summary" });
  const p = db.read().tree!.blocks.p;
  assert.equal(p.summary, "Summary");
  assert.equal(p.collapsed, true);
});

function summarized() {
  const tree = outline();
  for (const id of ["r", "p"])
    Object.assign(tree.blocks[id], {
      summary: id + " in short",
      collapsed: true,
    });
  return tree;
}
function assertDropped(tree: Tree) {
  for (const id of ["r", "p"]) {
    assert.equal(tree.blocks[id].summary, undefined, id);
    assert.equal(tree.blocks[id].collapsed, false, id);
  }
}

test("a changed descendant removes every ancestor summary and unfolds it", (t) => {
  const { db, tree } = saved(t, summarized());
  db.apply(
    change(tree, (next) => {
      next.blocks.b.text = "newer";
    })
  );
  assertDropped(db.read().tree!);
});

test("an answer arriving below a summary removes it", (t) => {
  const { db, tree } = saved(t);
  const runId = crypto.randomUUID();
  db.apply(
    change(tree, (next) => {
      const q = insert(next, "question", "Why?", "b", "q");
      Object.assign(q, {
        state: "running",
        runId,
        settings: { provider: "codex", model: "", write: false },
      });
    })
  );
  db.claim();
  const run = summarize(db, "p");
  db.finish(run, { text: "Summary without the answer" });
  assert.equal(db.read().tree!.blocks.p.summary, "Summary without the answer");
  db.finish(runId, { text: "Because." });
  const after = db.read().tree!;
  assert.equal(after.blocks.p.summary, undefined);
  assert.equal(after.blocks.p.collapsed, false);
});

test("an offline edit still syncs after the summary it saw was replaced", (t) => {
  const { db, tree } = saved(t, summarized());
  const offline = change(tree, (next) => {
    next.blocks.b.text = "from the train";
    delete next.blocks.p.summary;
    next.blocks.p.collapsed = false;
  });
  db.apply(
    change(tree, (next) => {
      next.blocks.p.summary = "regenerated";
    })
  );
  db.apply(offline);
  assert.equal(db.read().tree!.blocks.b.text, "from the train");
  assertDropped(db.read().tree!);
});

test("the client store drops its own stale summaries, pending and shown", (t) => {
  const { db, tree } = saved(t);
  const store = createStore(
    "/project",
    {
      tree,
      focus: "r",
      active: "p",
      provider: "codex",
      models: defaultModels,
    },
    {
      stop: () => Effect.void,
      confirm: () => true,
      alert() {},
      reveal() {},
      scrollTop: () => 0,
      scrollTo() {},
    }
  );
  const { actions } = store;
  const p = () => store.get().blocks.p;
  function sync() {
    db.apply(diff(db.read().tree!, store.get()));
  }
  function answer(text: string) {
    const [job] = db.claim();
    db.finish(job.runId, { text });
    actions.replaceTree(db.read().tree!);
  }

  actions.rewrite("p", "summarize");
  sync();
  actions.edit("b", "newer");
  assert.equal(p().staleRun, p().runId);
  sync();
  answer("Old summary");
  assert.equal(p().summary, undefined);
  assert.match(p().error!, /Branch changed/);

  actions.retry("p");
  sync();
  answer("New summary");
  assert.equal(p().summary, "New summary");

  actions.edit("b", "newer");
  assert.equal(p().summary, "New summary");
  actions.edit("b", "newest");
  assert.equal(p().summary, undefined);
  assert.equal(p().collapsed, false);
});

test("concurrent insert groups retain their order across deleted anchors", () => {
  const before = ["a", "b", "c"];
  const after = ["first", "a", "x", "b", "y", "z", "c"];
  const current = ["a", "remote", "c"];
  for (const mode of ["preview", "merge"] as const) {
    assert.deepEqual(mergeOrder(before, after, current, mode), [
      "first",
      "a",
      "x",
      "y",
      "z",
      "remote",
      "c",
    ]);
  }
});
