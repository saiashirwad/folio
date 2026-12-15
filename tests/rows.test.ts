import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";

import { Schema } from "effect";

import { Conflict, diff, type Change } from "../src/domain/changes.ts";
import { applyDelta, indexTree } from "../src/domain/indexed.ts";
import { insert, type Block, type Tree } from "../src/domain/tree.ts";
import { protocol, Workspace } from "../src/domain/workspace.ts";
import { http } from "../src/server/http.ts";
import {
  backupDatabase,
  databaseFile,
  legacyCopy,
  legacyRead,
  restoreDatabase,
} from "../src/server/migration.ts";
import { claimProject, tombstone } from "../src/server/rows.ts";
import {
  InvalidStoredWorkspace,
  ProjectInUse,
  workspace,
} from "../src/server/workspace.ts";
import { bindLoopback, tempDir } from "./disposable.ts";

// r ─ p ─ a, b
function outline() {
  const tree: Tree = { blocks: {}, roots: [] };
  insert(tree, "root", "Root", undefined, "r");
  insert(tree, "note", "Parent", "r", "p");
  for (const id of ["a", "b"]) insert(tree, "note", id, "p", id);
  return tree;
}
function change(tree: Tree, fn: (t: Tree) => void) {
  const next = structuredClone(tree);
  fn(next);
  return diff(tree, next);
}
function ask(tree: Tree, text: string, patch: Partial<Block> = {}) {
  const next = structuredClone(tree);
  const b = insert(next, "question", text, "p");
  Object.assign(b, {
    runId: crypto.randomUUID(),
    settings: { provider: "codex", model: "", write: false },
    state: "running",
    ...patch,
  });
  return { change: diff(tree, next), id: b.id, runId: b.runId! };
}
function scratch(t: TestContext, options?: { history: number }) {
  const dir = tempDir("folio-rows-");
  const file = databaseFile("test", dir);
  function open() {
    const store = workspace("test", dir, options);
    t.after(() => store.close());
    return store;
  }
  return { dir, file, open };
}
function saved(t: TestContext, options?: { history: number }) {
  const made = scratch(t, options);
  const store = made.open();
  store.save({ revision: 0, tree: outline() });
  return { ...made, store };
}
const rename = (store: ReturnType<typeof workspace>, text: string) =>
  store.apply(
    change(store.read().tree!, (next) => {
      next.blocks.a.text = text;
    })
  );
// A reader that holds a snapshot and applies the pages it is sent.
function follower(store: ReturnType<typeof workspace>) {
  const first = store.read();
  const index = indexTree(structuredClone(first.tree!));
  let revision = first.revision;
  return {
    index,
    catchUp() {
      const page = store.changes(revision, first.epoch);
      if (page === "current" || page === "gone") return page;
      assert.deepEqual(
        page.deltas.map((delta) => delta.revision),
        Array.from({ length: page.head - revision }, (_, i) => revision + i + 1)
      );
      for (const delta of page.deltas) applyDelta(index, delta);
      revision = page.head;
      return page;
    },
  };
}

test("pages of after-images bring a snapshot to the same tree as a fresh read", (t) => {
  const { store, open } = saved(t);
  const reader = follower(store);
  assert.equal(reader.catchUp(), "current");

  rename(store, "Edited");
  const asked = ask(store.read().tree!, "Why?");
  store.apply(asked.change);
  store.apply(
    change(store.read().tree!, (next) => {
      insert(next, "root", "Second", undefined, "s");
      next.blocks.p.children = ["b", asked.id];
      delete next.blocks.a;
    })
  );
  store.claim();
  store.keep(asked.runId, "/tmp/kept");
  store.finish(asked.runId, { text: "# Answer\n\nBecause.\n\n- One\n- Two" });

  const page = reader.catchUp();
  assert.ok(page !== "current" && page !== "gone");
  assert.equal(page.head, store.head().revision);
  assert.deepEqual(reader.index.tree, store.read().tree);
  assert.deepEqual(reader.index.tree, open().read().tree);
  // Each revision names only the blocks it stored.
  assert.deepEqual(
    page.deltas[0].put.map((b) => b.id),
    ["a"]
  );
  assert.deepEqual(page.deltas[2].del, ["a"]);
  assert.deepEqual(page.deltas[2].roots, ["s", "r"]);
  assert.equal(page.deltas[3].put[0].worktree, "/tmp/kept");
  assert.equal(page.deltas[3].roots, undefined);
  assert.equal(reader.catchUp(), "current");
});

test("history ends at the retention limit, a replaced snapshot or an unknown cursor", (t) => {
  const { store } = saved(t, { history: 3 });
  const { epoch } = store.head();
  for (const text of ["1", "2", "3", "4", "5"]) rename(store, text);
  assert.equal(store.head().revision, 6);
  assert.equal(store.changes(6, epoch), "current");
  assert.equal(store.changes(7, epoch), "gone");
  assert.equal(store.changes(6, "another"), "gone");
  assert.equal(store.changes(2, epoch), "gone");
  const page = store.changes(3, epoch);
  assert.ok(page !== "current" && page !== "gone");
  assert.equal(page.deltas.length, 3);

  // An explicit replacement starts a history of its own at the next revision.
  assert.equal(store.save({ revision: 6, tree: outline() }), 7);
  const next = store.head();
  assert.notEqual(next.epoch, epoch);
  assert.equal(store.changes(6, epoch), "gone");
  assert.equal(store.changes(6, next.epoch), "gone");
  assert.equal(store.changes(7, next.epoch), "current");
  assert.equal(store.read().tree!.blocks.a.text, "a");
});

test("a change replayed after its history was pruned gets its first receipt and starts nothing again", (t) => {
  const { store, open } = saved(t, { history: 2 });
  const asked = ask(store.read().tree!, "Once");
  assert.equal(store.apply(asked.change), 2);
  for (const text of ["1", "2", "3", "4"]) rename(store, text);
  assert.equal(store.changes(2, store.head().epoch), "gone");
  const [job] = store.claim();
  store.finish(job.runId, { text: "The answer" });
  const before = store.read();

  for (const db of [store, open()]) {
    assert.equal(db.apply(asked.change), 2);
    assert.deepEqual(db.read(), before);
  }
  assert.deepEqual(store.claim(), []);
  const q = before.tree!.blocks[asked.id];
  assert.equal(q.state, undefined);
  assert.deepEqual(
    q.children.map((id) => before.tree!.blocks[id].text),
    ["The answer"]
  );
});

test("replacement refuses stale receipts without repeating a completed Ask", (t) => {
  const { store, open } = saved(t);
  const asked = ask(outline(), "Answer once");
  store.apply(asked.change);
  store.claim();
  store.finish(asked.runId, { text: "Once" });
  assert.equal(store.save({ revision: 3, tree: outline() }), 4);
  const after = store.read();
  assert.throws(() => open().apply(asked.change), Conflict);
  assert.deepEqual(store.read(), after);
  assert.deepEqual(store.claim(), []);
});

test("a failed write leaves rows, journal and index at the last commit", (t) => {
  const { store, open, file } = saved(t);
  const raw = new DatabaseSync(file);
  t.after(() => raw.close());
  const before = store.read();
  // Fails after the block rows and the journal entry have been written.
  raw.exec(
    "CREATE TRIGGER fail BEFORE INSERT ON changes BEGIN SELECT RAISE(ABORT,'disk'); END"
  );
  const asked = ask(before.tree!, "Lost");
  assert.throws(() => store.apply(asked.change), /disk/);
  raw.exec("DROP TRIGGER fail");
  assert.deepEqual(store.read(), before);
  assert.deepEqual(open().read(), before);
  assert.equal(raw.prepare("SELECT count(*) AS n FROM journal").get()!.n, 0);
  assert.equal(raw.prepare("SELECT count(*) AS n FROM jobs").get()!.n, 0);
  // The same bytes then save as if never tried.
  assert.equal(store.apply(asked.change), 2);
  assert.equal(store.claim().length, 1);
});

test("polling for the oldest queued job skips completed history", (t) => {
  const { file } = saved(t);
  const raw = new DatabaseSync(file);
  t.after(() => raw.close());
  const plan = raw
    .prepare(
      "EXPLAIN QUERY PLAN SELECT id, request FROM jobs WHERE status='queued' ORDER BY rowid LIMIT 1"
    )
    .all()
    .map((row) => row.detail)
    .join(" ");
  assert.match(plan, /SEARCH jobs USING .*INDEX .*status=/);
  assert.doesNotMatch(plan, /TEMP B-TREE/);
});

test("two unreadable jobs settle in one claim as one revision that keeps both errors", (t) => {
  const { store, open, file } = saved(t);
  const raw = new DatabaseSync(file);
  t.after(() => raw.close());
  const broken = [];
  for (const body of ["{", "{}"]) {
    const bad = ask(store.read().tree!, "Broken");
    store.apply(bad.change);
    raw.prepare("UPDATE jobs SET request=? WHERE block=?").run(body, bad.id);
    broken.push(bad.id);
  }
  const { revision, epoch } = store.head();
  assert.deepEqual(store.claim(), []);
  assert.equal(store.head().revision, revision + 1);
  const page = store.changes(revision, epoch);
  assert.ok(page !== "current" && page !== "gone");
  assert.deepEqual(page.deltas[0].put.map((b) => b.id).sort(), broken.sort());
  for (const tree of [store.read().tree!, open().read().tree!])
    for (const id of broken) {
      assert.equal(tree.blocks[id].state, "error");
      assert.equal(tree.blocks[id].runId, undefined);
    }
});

test("a retry with an invalid model stores the error, drops the old worktree and the branch summary", (t) => {
  const { store } = saved(t);
  const asked = ask(store.read().tree!, "Build it", {
    settings: { provider: "codex", model: "", write: true },
  });
  store.apply(asked.change);
  store.claim();
  store.keep(asked.runId, "/tmp/first");
  store.finish(asked.runId, { error: "Failed." });
  store.apply(
    change(store.read().tree!, (next) => {
      next.blocks.r.summary = "About the branch";
      next.blocks.r.collapsed = true;
    })
  );
  const { revision, epoch } = store.head();
  const failed = store.read().tree!;
  assert.equal(failed.blocks[asked.id].worktree, "/tmp/first");

  store.apply(
    change(failed, (next) => {
      Object.assign(next.blocks[asked.id], {
        text: "Build it again",
        state: "running",
        runId: crypto.randomUUID(),
        settings: { provider: "codex", model: "not a model", write: true },
      });
      delete next.blocks[asked.id].error;
    })
  );
  assert.deepEqual(store.claim(), []);
  const page = store.changes(revision, epoch);
  assert.ok(page !== "current" && page !== "gone");
  const [delta] = page.deltas;
  const q = delta.put.find((b) => b.id === asked.id)!;
  assert.equal(q.state, "error");
  assert.match(q.error!, /not a Codex model/);
  assert.equal(q.runId, undefined);
  assert.equal(q.worktree, undefined);
  const root = delta.put.find((b) => b.id === "r")!;
  assert.equal(root.summary, undefined);
  assert.equal(root.collapsed, false);
  assert.deepEqual(delta.put.map((b) => b.id).sort(), [asked.id, "r"].sort());
});

test("a child added during a concurrent deletion conflicts in either order and stores nothing", (t) => {
  for (const first of ["insert", "remove"]) {
    const { store, open } = saved(t);
    const base = store.read().tree!;
    const inserted = change(base, (next) => {
      insert(next, "note", "Late", "a", "late");
    });
    const removed = change(base, (next) => {
      next.blocks.p.children = ["b"];
      delete next.blocks.a;
    });
    const [one, two] =
      first === "insert" ? [inserted, removed] : [removed, inserted];
    store.apply(one);
    const before = store.read();
    assert.throws(() => store.apply(two), Conflict, first);
    assert.deepEqual(store.read(), before);
    assert.deepEqual(open().read(), before);
  }
});

// The layout and rows a server from before the migration leaves behind.
function legacyDatabase(file: string, tree: Tree | string, revision = 3) {
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode=WAL;
    CREATE TABLE workspace(id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL, tree TEXT NOT NULL);
    CREATE TABLE changes(id TEXT PRIMARY KEY, revision INTEGER NOT NULL);
    CREATE TABLE jobs(id TEXT PRIMARY KEY, block TEXT NOT NULL, request TEXT, owner INTEGER, status TEXT NOT NULL);
  `);
  db.prepare("INSERT INTO workspace VALUES(1,?,?)").run(
    revision,
    typeof tree === "string" ? tree : JSON.stringify(tree)
  );
  return db;
}
// A queued Ask and its receipt, as the old server stored them at revision 3.
function legacyFolio(file: string) {
  const base = outline();
  const asked = ask(base, "Pending");
  const tree = structuredClone(base);
  for (const [, b] of asked.change.blocks) if (b) tree.blocks[b.id] = b;
  const db = legacyDatabase(file, tree);
  db.prepare("INSERT INTO changes VALUES(?,3)").run(asked.change.id);
  db.prepare("INSERT INTO jobs VALUES(?,?,?,NULL,'queued')").run(
    asked.runId,
    asked.id,
    JSON.stringify({
      provider: "codex",
      model: "gpt-6.3-astra",
      write: false,
      runId: asked.runId,
      prompt: "Request:\nPending",
    })
  );
  db.close();
  return { tree, asked };
}
const state = (file: string) => {
  const db = new DatabaseSync(file);
  try {
    return {
      version: db.prepare("PRAGMA user_version").get()!.user_version,
      row: { ...db.prepare("SELECT revision, tree FROM workspace").get() },
      tables: db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name"
        )
        .all()
        .map((row) => row.name),
    };
  } finally {
    db.close();
  }
};

test("a stored snapshot moves into rows with its revision, jobs, receipts and a verified backup", (t) => {
  const { dir, file, open } = scratch(t);
  const { tree, asked } = legacyFolio(file);
  const store = open();
  const first = store.read();
  assert.deepEqual(first.tree, tree);
  assert.equal(first.revision, 3);
  assert.deepEqual(state(file).row, { revision: 3, tree: tombstone });
  assert.equal(state(file).version, 2);

  // What the old server stored is kept beside it, and reads as it did.
  const kept = file.replace(/sqlite$/, "v1-r3.sqlite");
  const old = new DatabaseSync(kept);
  assert.deepEqual(legacyRead(old), { revision: 3, tree });
  old.close();

  // Opening again changes nothing, not even the history's name.
  const again = open();
  assert.deepEqual(again.read(), first);
  assert.equal(readdirSync(dir).filter((n) => n.includes("v1-r")).length, 1);

  // An unsent change from before the migration replays to its old receipt,
  // and the job it queued runs once.
  assert.equal(store.apply(asked.change), 3);
  assert.deepEqual(
    store.claim().map((job) => job.runId),
    [asked.runId]
  );
  store.finish(asked.runId, { text: "Done" });
  assert.equal(again.read().tree!.blocks[asked.id].state, undefined);
  // A change made offline against the old tree still merges.
  assert.equal(
    store.apply(
      change(tree, (next) => {
        next.blocks.b.text = "Offline";
      })
    ),
    5
  );
});

test("restore rejects corrupt backups without replacing the current folio", (t) => {
  const { dir, file } = scratch(t);
  const { tree } = legacyFolio(file);
  const bad = join(dir, "bad.sqlite");
  legacyDatabase(bad, "not JSON").close();
  assert.throws(() => restoreDatabase(bad, file));
  const db = new DatabaseSync(file);
  assert.deepEqual(legacyRead(db), { revision: 3, tree });
  db.close();
  assert.equal(
    readdirSync(dir).some((name) => name.includes(".replaced-")),
    false
  );
});

test("the automatic backup restores what the old server left, and migrates again", (t) => {
  const { dir, file } = scratch(t);
  const { tree } = legacyFolio(file);
  const store = workspace("test", dir);
  rename(store, "Saved by the new server");
  store.close();
  restoreDatabase(file.replace(/sqlite$/, "v1-r3.sqlite"), file);
  const raw = new DatabaseSync(file);
  assert.deepEqual(legacyRead(raw), { revision: 3, tree });
  raw.close();
  const again = workspace("test", dir);
  t.after(() => again.close());
  assert.deepEqual(again.read().tree, tree);
  assert.throws(
    () => restoreDatabase(join(dir, "missing.sqlite"), file),
    /No backup/
  );
});

test("a corrupt snapshot or an interrupted migration leaves the old database as it was", (t) => {
  for (const tree of ["{", JSON.stringify({ roots: ["gone"], blocks: {} })]) {
    const { file, open } = scratch(t);
    legacyDatabase(file, tree).close();
    const before = state(file);
    assert.throws(open, InvalidStoredWorkspace);
    assert.deepEqual(state(file), before);
    assert.equal(before.version, 0);
  }
  const { file, open } = scratch(t);
  const { tree } = legacyFolio(file);
  const raw = new DatabaseSync(file);
  t.after(() => raw.close());
  // Fails at the last write, after every block row.
  raw.exec(
    "CREATE TRIGGER stop BEFORE INSERT ON workspace BEGIN SELECT RAISE(ABORT,'power'); END"
  );
  const before = state(file);
  assert.throws(open, /power/);
  assert.deepEqual(state(file), before);
  assert.deepEqual(legacyRead(raw), { revision: 3, tree });
  raw.exec("DROP TRIGGER stop");
  assert.deepEqual(open().read().tree, tree);
});

test("a server from before the migration keeps its claim until it stops", (t) => {
  const { file, open } = scratch(t);
  const { tree } = legacyFolio(file);
  const running = claimProject(file)!;
  const before = state(file);
  assert.throws(open, ProjectInUse);
  assert.deepEqual(state(file), before);
  running.close();
  assert.deepEqual(open().read().tree, tree);
});

test("a snapshot saved beside migrated rows is refused rather than merged or dropped", (t) => {
  const { dir, file } = scratch(t);
  legacyFolio(file);
  workspace("test", dir).close();
  const raw = new DatabaseSync(file);
  raw
    .prepare("UPDATE workspace SET tree=?")
    .run(JSON.stringify({ roots: [], blocks: {} }));
  raw.close();
  assert.throws(() => workspace("test", dir), InvalidStoredWorkspace);
});

// The reader as it was at the baseline commit, run from a checkout of that
// commit's sources. Shallow clones do not have it.
const baseline = "1d99b9ba10f067f1965863a2c85549ec4a2549bf";
function baselineReader(t: TestContext) {
  const root = join(import.meta.dirname, "..");
  try {
    execFileSync("git", ["cat-file", "-e", baseline + "^{commit}"], {
      cwd: root,
      stdio: "ignore",
    });
  } catch {
    return;
  }
  const checkout = tempDir("folio-baseline-");
  const archive = execFileSync(
    "git",
    ["archive", baseline, "src/domain", "src/server/workspace.ts"],
    { cwd: root, maxBuffer: 1e8 }
  );
  execFileSync("tar", ["-x", "-C", checkout], { input: archive });
  symlinkSync(join(root, "node_modules"), join(checkout, "node_modules"));
  mkdirSync(join(checkout, "run"));
  t.diagnostic("baseline reader from " + baseline);
  // Prints what the old server reads, then replays `change` through it.
  return (dir: string, replay?: Change) =>
    JSON.parse(
      execFileSync(
        process.execPath,
        [
          "--input-type=module",
          "-e",
          `import { workspace } from "./src/server/workspace.ts";
           const store = workspace("test", process.argv[1]);
           const change = JSON.parse(process.argv[2]);
           const out = { ...store.read(), receipt: change && store.apply(change), claimed: store.claim().length };
           store.close();
           console.log(JSON.stringify(out));`,
          dir,
          JSON.stringify(replay ?? null),
        ],
        { cwd: checkout, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }
      )
    ) as { revision: number; tree: Tree; receipt?: number; claimed: number };
}

test("the old server fails closed on migrated data and reopens a legacy copy with every later edit", (t) => {
  const old = baselineReader(t);
  const { dir, file } = scratch(t);
  const { tree, asked } = legacyFolio(file);
  if (old) assert.deepEqual(old(dir).tree, tree);
  let store = workspace("test", dir);
  store.claim();
  store.finish(asked.runId, { text: "Answered after the migration" });
  const later = ask(store.read().tree!, "Queued after the migration");
  store.apply(later.change);
  const current = store.read();
  store.close();

  // It can neither read the folio nor seed over it.
  if (old) assert.throws(() => old(dir), /Invalid stored workspace/);
  const raw = new DatabaseSync(file);
  assert.throws(() => legacyRead(raw));
  raw.close();

  const back = join(dir, "back");
  mkdirSync(back);
  const copy = databaseFile("test", back);
  const before = state(file);
  legacyCopy(file, copy);
  assert.deepEqual(state(file), before);
  assert.deepEqual(state(copy).tables, ["changes", "jobs", "workspace"]);
  assert.equal(state(copy).version, 0);
  assert.throws(() => legacyCopy(file, copy), /already exists/);
  if (old) {
    // Same ids, order and content at the same revision. An offline queue
    // replays to its receipt, the finished job stays finished and only the
    // one still queued runs.
    const reopened = old(back, later.change);
    // The baseline decoder has no authorship fields. Verify the legacy view
    // here and the complete metadata in the copy with today's decoder below.
    const legacy = structuredClone(current.tree!);
    for (const b of Object.values(legacy.blocks)) {
      delete b.author;
      delete b.generation;
    }
    assert.deepEqual(reopened.tree, legacy);
    assert.equal(reopened.revision, current.revision);
    assert.equal(reopened.receipt, current.revision);
    assert.equal(reopened.claimed, 1);
  } else t.diagnostic("baseline commit unavailable: checked with legacyRead");
  const reread = new DatabaseSync(copy);
  assert.deepEqual(legacyRead(reread).tree, current.tree);
  reread.close();

  // Rolled forward again, the copy is a new history for every reader.
  store = workspace("test", back);
  t.after(() => store.close());
  assert.deepEqual(store.read().tree, current.tree);
  assert.notEqual(store.head().epoch, current.epoch);
});

test("the file command resolves a relative project like the server", () => {
  const home = tempDir("folio-file-");
  const file = execFileSync(
    process.execPath,
    ["src/server/migration.ts", "file", "./nested/../project/"],
    { encoding: "utf8", env: { ...process.env, HOME: home } }
  );
  assert.equal(
    file.trim(),
    databaseFile(
      join(process.cwd(), "project"),
      join(home, ".folio", "projects")
    )
  );
});

test("the commands refuse a running project, and a restore rotates the history", (t) => {
  const { dir, file } = scratch(t);
  const store = workspace("test", dir);
  store.save({ revision: 0, tree: outline() });
  const edit = change(outline(), (tree) => {
    tree.blocks.a.text = "Backed up";
  });
  store.apply(edit);
  store.own();
  const target = join(dir, "backup.sqlite");
  assert.throws(() => backupDatabase(file, target), /Stop the Folio server/);
  assert.throws(() => legacyCopy(file, target), /Stop the Folio server/);
  assert.equal(existsSync(target), false);
  store.close();

  backupDatabase(file, target);
  let next = workspace("test", dir);
  const backed = next.read();
  // Same revision number, different content: the restore must not pass for it.
  rename(next, "Written after the backup");
  rename(next, "And again");
  next.close();
  const aside = restoreDatabase(target, file);
  next = workspace("test", dir);
  t.after(() => next.close());
  const restored = next.read();
  assert.deepEqual(restored.tree, backed.tree);
  assert.equal(restored.revision, backed.revision);
  assert.notEqual(restored.epoch, backed.epoch);
  assert.equal(next.changes(backed.revision, backed.epoch), "gone");
  rename(next, "Diverged");
  assert.equal(next.apply(edit), backed.revision);
  assert.equal(next.read().tree!.blocks.a.text, "Diverged");
  assert.equal(next.changes(backed.revision + 1, backed.epoch), "gone");
  const replaced = new DatabaseSync(aside);
  assert.equal(
    replaced.prepare("SELECT revision FROM workspace").get()!.revision,
    backed.revision + 2
  );
  replaced.close();
});

test("the routes carry the epoch, page through changes and refuse another protocol before writing", async (t) => {
  const { store } = saved(t);
  const front = await bindLoopback();
  const { origin } = front;
  const server = http({ origin, store, project: "test" });
  front.serve(server);
  t.after(() => {
    front.server.closeAllConnections();
    front.server.close();
  });
  const post = (route: string, body: unknown, version?: string) =>
    fetch(origin + route, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: origin,
        ...(version ? { "X-Folio-Protocol": version } : {}),
      },
      body: JSON.stringify(body),
    });
  const first = store.read();
  const snapshot = await (await fetch(origin + "/workspace")).json();
  assert.deepEqual(snapshot, JSON.parse(JSON.stringify(first)));
  assert.equal(typeof snapshot.epoch, "string");
  const conditional = origin + "/workspace?since=1";
  assert.equal(
    (await fetch(conditional + "&epoch=" + first.epoch)).status,
    204
  );
  for (const suffix of ["", "&epoch=other"])
    assert.deepEqual(
      await (await fetch(conditional + suffix)).json(),
      snapshot
    );
  const changes = (since: unknown, epoch = first.epoch) =>
    fetch(origin + "/changes?since=" + since + "&epoch=" + epoch);
  assert.equal((await changes(1)).status, 204);

  const edit = change(first.tree!, (next) => {
    next.blocks.a.text = "Over HTTP";
  });
  for (const version of [undefined, "1", "2", "3", "4", "6"]) {
    const refused = await post("/changes", edit, version);
    assert.equal(refused.status, 426);
    assert.equal(
      (await post("/workspace", { revision: 1, tree: outline() }, version))
        .status,
      426
    );
    assert.equal(
      (await post("/stop", { runId: crypto.randomUUID() }, version)).status,
      426
    );
  }
  assert.equal(store.head().revision, 1);
  // A repeated request returns its original receipt.
  for (const version of [protocol, protocol])
    assert.deepEqual(await (await post("/changes", edit, version)).json(), {
      epoch: first.epoch,
      revision: 2,
    });
  const page = await changes(1);
  assert.equal(page.status, 200);
  const sent: unknown = await page.json();
  // Replies decode with the published contract.
  Schema.decodeUnknownSync(Workspace.page)(sent);
  assert.deepEqual(sent, {
    epoch: first.epoch,
    head: 2,
    deltas: [
      {
        revision: 2,
        put: [{ ...first.tree!.blocks.a, text: "Over HTTP" }],
        del: [],
      },
    ],
  });
  for (const gone of [changes(3), changes(0), changes(1, "other")])
    assert.equal((await gone).status, 410);
  for (const bad of ["", "-1", "1.5", "x"])
    assert.equal((await changes(bad)).status, 400);

  const replaced = await post(
    "/workspace",
    { revision: 2, tree: outline() },
    protocol
  );
  const receipt = await replaced.json();
  assert.equal(receipt.revision, 3);
  assert.notEqual(receipt.epoch, first.epoch);
  assert.equal((await changes(2)).status, 410);
  assert.equal((await changes(3, receipt.epoch)).status, 204);
  assert.equal((await post("/changes", edit, protocol)).status, 409);
  assert.equal(store.read().tree!.blocks.a.text, "a");
  const fresh = { ...edit, id: crypto.randomUUID() };
  for (const request of [fresh, fresh])
    assert.deepEqual(await (await post("/changes", request, protocol)).json(), {
      epoch: receipt.epoch,
      revision: 4,
    });
  Schema.decodeUnknownSync(Workspace.saved)(receipt);
  Schema.decodeUnknownSync(Workspace.read)(snapshot);
});
