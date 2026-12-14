import { chmodSync, existsSync, renameSync, rmSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

import { Schema } from "effect";

import { equal } from "../domain/indexed.ts";
import { intact, type Block, type Tree } from "../domain/tree.ts";
import { BlockSchema, Workspace } from "../domain/workspace.ts";

export class InvalidTree extends Error {}
export class InvalidStoredWorkspace extends Error {
  constructor(cause: unknown) {
    super("Invalid stored workspace", { cause });
  }
}

// user_version of a database whose blocks live in rows.
export const rowsVersion = 2;
// What the workspace row holds once they do. A server from before the
// migration cannot decode it, so it stops instead of serving or replacing it.
export const tombstone = '{"folio":"blocks are stored in rows"}';

const decodeBlock = Schema.decodeUnknownSync(BlockSchema);
// The block as a fresh read of its row would decode it, and that row's text.
export function canonical(b: Block): { block: Block; json: string } {
  const block = decodeBlock(JSON.parse(JSON.stringify(b)));
  return { block, json: JSON.stringify(block) };
}

// Reject broken references, duplicate parents and cycles before replacing the saved tree.
export function validate(value: unknown): { tree: Tree; revision: number } {
  const { tree, revision } = Schema.decodeUnknownSync(Workspace.save)(value);
  if (
    Object.keys(tree.blocks).some((id) =>
      Object.hasOwn(Object.prototype, id)
    ) ||
    !intact(tree)
  )
    throw new InvalidTree("Invalid tree");
  return { revision, tree };
}

// An open transaction in a second database is a process's claim on a project.
// The OS drops it when the process exits, however it exits. Undefined when
// another process holds it.
export function claimProject(file: string) {
  const lock = new DatabaseSync(file.replace(/\.sqlite$/, ".lock.sqlite"));
  try {
    // The timeout lets one of two simultaneous starts win instead of neither.
    lock.exec("PRAGMA busy_timeout=1000; BEGIN EXCLUSIVE");
    return lock;
  } catch (e) {
    lock.close();
    // 5 is SQLITE_BUSY: another process holds the transaction.
    if (e instanceof Error && "errcode" in e && e.errcode === 5) return;
    throw e;
  }
}
export function open(file: string) {
  const db = new DatabaseSync(file);
  chmodSync(file, 0o600);
  // The first three tables keep their layout: a server from before the
  // migration inserts into them by position.
  db.exec(`
    PRAGMA busy_timeout=5000;
    PRAGMA journal_mode=WAL;
    PRAGMA synchronous=FULL;
    CREATE TABLE IF NOT EXISTS workspace(id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL, tree TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS changes(id TEXT PRIMARY KEY, revision INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY, block TEXT NOT NULL, request TEXT, owner INTEGER, status TEXT NOT NULL);
  `);
  return db;
}
export function atomic<A>(db: DatabaseSync, fn: () => A) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = fn();
    db.exec("COMMIT");
    return result;
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}
const userVersion = (db: DatabaseSync) =>
  Number(db.prepare("PRAGMA user_version").get()!.user_version);
// The snapshot a server from before the migration left, if one is stored.
export function legacySnapshot(db: DatabaseSync) {
  const row = db.prepare("SELECT revision, tree FROM workspace").get();
  if (!row || row.tree === tombstone) return;
  return { revision: Number(row.revision), tree: String(row.tree) };
}
export const migrated = (db: DatabaseSync) =>
  userVersion(db) === rowsVersion && !legacySnapshot(db);

export function setRoots(db: DatabaseSync, roots: string[]) {
  db.prepare("INSERT OR REPLACE INTO meta VALUES('roots',?)").run(
    JSON.stringify(roots)
  );
}
export function setRevision(db: DatabaseSync, revision: number) {
  db.prepare("INSERT OR REPLACE INTO workspace VALUES(1,?,?)").run(
    revision,
    tombstone
  );
}
// Starts a history no earlier cursor or delta belongs to.
export function newEpoch(db: DatabaseSync) {
  db.prepare("INSERT OR REPLACE INTO meta VALUES('epoch',?)").run(
    crypto.randomUUID()
  );
  db.exec("DELETE FROM journal");
}
export function writeTree(db: DatabaseSync, tree: Tree) {
  db.exec("DELETE FROM blocks");
  const insert = db.prepare("INSERT INTO blocks VALUES(?,?)");
  for (const b of Object.values(tree.blocks))
    insert.run(b.id, canonical(b).json);
  setRoots(db, tree.roots);
}
// The stored tree, checked as a whole. Throws when rows and order disagree.
export function readTree(db: DatabaseSync): Tree {
  try {
    const blocks: Record<string, unknown> = {};
    for (const row of db.prepare("SELECT id, json FROM blocks").all()) {
      const id = String(row.id);
      if (Object.hasOwn(Object.prototype, id)) throw new InvalidTree(id);
      blocks[id] = JSON.parse(String(row.json));
    }
    const roots = db.prepare("SELECT value FROM meta WHERE key='roots'").get();
    return validate({
      revision: 0,
      tree: { roots: JSON.parse(String(roots?.value ?? "[]")), blocks },
    }).tree;
  } catch (cause) {
    throw new InvalidStoredWorkspace(cause);
  }
}

// Moves a stored snapshot into block rows, all or nothing. Jobs and receipts
// are not touched. Safe to repeat, and a failure leaves the database as it was.
export function migrate(db: DatabaseSync) {
  atomic(db, () => {
    if (userVersion(db) > rowsVersion)
      throw new InvalidStoredWorkspace(Error("Written by a newer Folio"));
    db.exec(`
      CREATE TABLE IF NOT EXISTS blocks(id TEXT PRIMARY KEY, json TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS journal(revision INTEGER PRIMARY KEY, delta TEXT NOT NULL);
    `);
    const legacy = legacySnapshot(db);
    if (legacy) {
      // Rows beside a snapshot mean an older server wrote after the migration.
      // Neither copy can be taken as the whole folio.
      if (db.prepare("SELECT 1 FROM blocks LIMIT 1").get())
        throw new InvalidStoredWorkspace(
          Error("A snapshot was saved beside migrated rows")
        );
      let tree: Tree;
      try {
        ({ tree } = validate({
          revision: legacy.revision,
          tree: JSON.parse(legacy.tree),
        }));
      } catch (cause) {
        throw new InvalidStoredWorkspace(cause);
      }
      writeTree(db, tree);
      if (!equal(readTree(db), tree))
        throw new InvalidStoredWorkspace(Error("Rows differ from snapshot"));
      setRevision(db, legacy.revision);
      newEpoch(db);
    } else if (!db.prepare("SELECT 1 FROM meta WHERE key='epoch'").get())
      newEpoch(db);
    // Last: an interrupted migration is still a database of the old version.
    db.exec("PRAGMA user_version=" + rowsVersion);
  });
}

// A consistent copy that includes what is still in the write-ahead log.
// An existing file is kept: its name says which state it holds.
export function backup(db: DatabaseSync, target: string) {
  if (existsSync(target)) return;
  const partial = target + ".partial";
  rmSync(partial, { force: true });
  db.prepare("VACUUM INTO ?").run(partial);
  const copy = new DatabaseSync(partial);
  try {
    const check = copy.prepare("PRAGMA integrity_check").get();
    if (check?.integrity_check !== "ok")
      throw Error("Backup failed its integrity check: " + partial);
  } finally {
    copy.close();
  }
  chmodSync(partial, 0o600);
  renameSync(partial, target);
}
