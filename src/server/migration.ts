// Operator commands for the move to block rows and back. Each works on a
// stopped project and writes a new file. See docs/migration.md.
import { createHash, randomUUID } from "node:crypto";
import { existsSync, renameSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { equal } from "../domain/indexed.ts";
import {
  atomic,
  backup,
  claimProject,
  migrated,
  newEpoch,
  readTree,
  validate,
} from "./rows.ts";

export const databaseFile = (
  project: string,
  dir = join(homedir(), ".folio", "projects")
) => join(dir, createHash("sha256").update(project).digest("hex") + ".sqlite");

// Runs with the project's claim held, so no server writes meanwhile.
function withClaim<A>(file: string, fn: () => A) {
  if (!existsSync(file)) throw Error("No database at " + file);
  const lock = claimProject(file);
  if (!lock) throw Error("Stop the Folio server for this project first.");
  try {
    return fn();
  } finally {
    lock.close();
  }
}
function stopped<A>(file: string, fn: (db: DatabaseSync) => A) {
  return withClaim(file, () => {
    const db = new DatabaseSync(file);
    try {
      db.exec("PRAGMA busy_timeout=5000");
      return fn(db);
    } finally {
      db.close();
    }
  });
}
function fresh(target: string) {
  if (existsSync(target)) throw Error(target + " already exists");
}
// The tree as a server from before the migration reads it: decoded whole, with
// every block reachable once.
export function legacyRead(db: DatabaseSync) {
  const row = db.prepare("SELECT revision, tree FROM workspace").get();
  if (!row) return { revision: 0, tree: null };
  return validate({
    revision: row.revision,
    tree: JSON.parse(String(row.tree)),
  });
}

/** A verified copy of a stopped database, WAL contents included. */
export function backupDatabase(file: string, target: string) {
  fresh(target);
  stopped(file, (db) => backup(db, target));
}

/**
 * Writes `target`, a copy of a migrated database in the layout a server from
 * before the migration opens: the current tree in the workspace row at the
 * current revision, with jobs and receipts as they are. `file` is not changed.
 */
export function legacyCopy(file: string, target: string) {
  fresh(target);
  stopped(file, (db) => {
    if (!migrated(db)) throw Error("Not a migrated database: " + file);
    backup(db, target);
  });
  const copy = new DatabaseSync(target);
  try {
    const revision = Number(
      copy.prepare("SELECT revision FROM workspace").get()?.revision ?? 0
    );
    const tree = revision ? readTree(copy) : null;
    atomic(copy, () => {
      if (tree)
        copy.prepare("UPDATE workspace SET tree=?").run(JSON.stringify(tree));
      copy.exec(
        "DROP TABLE blocks; DROP TABLE meta; DROP TABLE journal; PRAGMA user_version=0"
      );
    });
    const old = legacyRead(copy);
    // Same ids, order and content, at the revision clients last saw.
    if (old.revision !== revision || !equal(old.tree, tree))
      throw Error("The copy does not read back as the current folio");
  } catch (e) {
    copy.close();
    rmSync(target, { force: true });
    throw e;
  }
  copy.close();
}

/**
 * Puts a backup in place of a stopped database. The replaced database is kept
 * beside it. Readers of the replaced history take a fresh snapshot: a restore
 * may reuse revision numbers for different content.
 */
export function restoreDatabase(from: string, file: string) {
  if (!existsSync(from)) throw Error("No backup at " + from);
  if (!file.endsWith(".sqlite")) throw Error("Expected a .sqlite destination");
  return withClaim(file, () => {
    const aside = file.replace(
      /\.sqlite$/,
      ".replaced-" + randomUUID() + ".sqlite"
    );
    const incoming = aside + ".restoring";
    try {
      const source = new DatabaseSync(from, { readOnly: true });
      try {
        backup(source, incoming);
      } finally {
        source.close();
      }
      const next = new DatabaseSync(incoming);
      try {
        if (migrated(next)) {
          readTree(next);
          atomic(next, () => newEpoch(next));
        } else legacyRead(next);
        next.exec("PRAGMA journal_mode=DELETE");
      } finally {
        next.close();
      }
      const current = new DatabaseSync(file);
      try {
        backup(current, aside);
        current.exec("PRAGMA journal_mode=DELETE");
      } finally {
        current.close();
      }
      // Keep the original path valid until the replacement is ready.
      renameSync(incoming, file);
      return aside;
    } finally {
      rmSync(incoming, { force: true });
    }
  });
}

if (import.meta.main) {
  const [command, a, b] = process.argv.slice(2);
  if (command === "file" && a) console.log(databaseFile(resolve(a)));
  else if (command === "backup" && a && b) backupDatabase(a, b);
  else if (command === "legacy" && a && b) legacyCopy(a, b);
  else if (command === "restore" && a && b)
    console.log("Replaced database kept at " + restoreDatabase(a, b));
  else {
    console.error(
      "Usage: node src/server/migration.ts file <project> | backup <db> <copy> | legacy <db> <copy> | restore <backup> <db>"
    );
    process.exitCode = 1;
  }
}
