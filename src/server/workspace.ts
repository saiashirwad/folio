import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, chmodSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { Result, Schema } from "effect";

import {
  Change,
  applyChange,
  Conflict,
  dropStaleSummaries,
  equal,
} from "../domain/changes.ts";
import { resolveModel, Start, type Answer } from "../domain/contract.ts";
import { finishAnswer } from "../domain/markdown.ts";
import { promptFor } from "../domain/prompt.ts";
import { intact, runSettings, type Block, type Tree } from "../domain/tree.ts";
import { Workspace } from "../domain/workspace.ts";
export class InvalidTree extends Error {}
export class ProjectInUse extends Error {
  constructor(project: string) {
    super(
      "Folio is already running for " +
        project +
        ". Use that server or stop it first."
    );
  }
}
export class InvalidStoredWorkspace extends Error {
  constructor(cause: unknown) {
    super("Invalid stored workspace", { cause });
  }
}
// Reject broken references, duplicate parents and cycles before replacing the saved tree.
function validate(value: unknown): { tree: Tree; revision: number } {
  const { tree, revision } = Schema.decodeUnknownSync(Workspace.save)(value);
  if (!intact(tree)) throw new InvalidTree("Invalid tree");
  return { revision, tree };
}
export function workspace(
  project: string,
  dir = join(homedir(), ".folio", "projects")
) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const prefix = join(dir, createHash("sha256").update(project).digest("hex"));
  const db = new DatabaseSync(prefix + ".sqlite");
  chmodSync(prefix + ".sqlite", 0o600);
  db.exec(`
    PRAGMA busy_timeout=5000;
    PRAGMA journal_mode=WAL;
    PRAGMA synchronous=FULL;
    CREATE TABLE IF NOT EXISTS workspace(id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL, tree TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS changes(id TEXT PRIMARY KEY, revision INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY, block TEXT NOT NULL, request TEXT, owner INTEGER, status TEXT NOT NULL);
  `);
  let cache: { tree: Tree | null; revision: number } = {
    tree: null,
    revision: 0,
  };
  // The read cache takes a write only once SQLite has committed it.
  type Write = (tree: Tree, version: number) => number;
  function transaction<A>(fn: (write: Write) => A) {
    let written: typeof cache | undefined;
    function write(tree: Tree, version: number) {
      // Validate exactly what is stored, which is what a fresh read would decode.
      const json = JSON.stringify(tree);
      written = validate({ revision: version, tree: JSON.parse(json) });
      db.prepare("INSERT OR REPLACE INTO workspace VALUES(1,?,?)").run(
        version,
        json
      );
      return version;
    }
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn(write);
      db.exec("COMMIT");
      cache = written ?? cache;
      return result;
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  }
  const revision = () =>
    Number(db.prepare("SELECT revision FROM workspace").get()?.revision ?? 0);
  function read() {
    if (cache.revision !== revision()) {
      const row = db.prepare("SELECT revision, tree FROM workspace").get()!;
      try {
        const snapshot = validate({
          revision: row.revision,
          tree: JSON.parse(String(row.tree)),
        });
        if (!db.isTransaction) cache = snapshot;
        return snapshot;
      } catch (cause) {
        throw new InvalidStoredWorkspace(cause);
      }
    }
    return cache;
  }
  function save(value: unknown) {
    const input = validate(value);
    return transaction((write) => {
      if (revision() !== input.revision) return false;
      if (
        db
          .prepare("SELECT 1 FROM jobs WHERE status IN ('running','queued')")
          .get()
      )
        return false;
      // Importing an old browser snapshot must never execute an old request.
      for (const b of Object.values(input.tree.blocks))
        if (b.state === "running") {
          delete b.runId;
          b.state = "error";
          b.error =
            "Interrupted before migration. Check any worktree before retrying.";
        }
      return write(input.tree, input.revision + 1);
    });
  }
  if (!revision() && existsSync(prefix + ".json")) {
    const legacy = validate(JSON.parse(readFileSync(prefix + ".json", "utf8")));
    save({ ...legacy, revision: 0 });
  }
  function apply(value: unknown) {
    const change = Schema.decodeUnknownSync(Change)(value);
    return transaction((write) => {
      const prior = db
        .prepare("SELECT revision FROM changes WHERE id=?")
        .get(change.id);
      if (prior) return Number(prior.revision);
      const state = read();
      if (!state.tree) throw new Conflict();
      const tree = applyChange(state.tree, change);
      for (const [, b] of change.blocks) {
        if (!b) continue;
        const old = state.tree.blocks[b.id],
          next = tree.blocks[b.id];
        if (!next) continue; // Already removed with its parent.
        if (old?.runId && old.runId !== next.runId) throw new Conflict();
        if (old?.runId && !equal(next.rewrite, old.rewrite))
          throw new Conflict();
        if (!next.runId || next.runId === old?.runId) continue;
        // A retry must not report the previous attempt's worktree as its own.
        if (!next.rewrite) delete next.worktree;
        const settings = runSettings(next);
        if (
          next.state !== "running" ||
          !settings ||
          (!next.rewrite && !["root", "question"].includes(next.kind))
        )
          throw new Conflict();
        const model = resolveModel(settings);
        const input = Schema.decodeSync(Start)({
          ...settings,
          runId: next.runId,
          prompt: promptFor(tree, b.id),
        });
        if (Result.isFailure(model) || input.prompt.length > 500000) {
          next.state = "error";
          next.error = Result.isFailure(model)
            ? model.failure
            : "Request too large. Select fewer sources.";
          delete next.runId;
          continue;
        }
        db.prepare("INSERT INTO jobs VALUES(?,?,?,NULL,'queued')").run(
          next.runId,
          b.id,
          JSON.stringify({ ...input, model: model.success })
        );
      }
      const version = write(tree, state.revision + 1);
      db.prepare("INSERT INTO changes VALUES(?,?)").run(change.id, version);
      return version;
    });
  }
  // Changes the block a job still owns. False once the job has left `status`.
  function update(
    write: Write,
    id: string,
    status: "queued" | "running",
    change: (b: Block, tree: Tree) => void
  ) {
    const job = db
      .prepare("SELECT block FROM jobs WHERE id=? AND status=?")
      .get(id, status);
    if (!job) return false;
    const state = read(),
      tree = structuredClone(state.tree);
    const b = tree?.blocks[String(job.block)];
    if (tree && b?.runId === id) {
      change(b, tree);
      dropStaleSummaries(state.tree!, tree);
      write(tree, state.revision + 1);
    }
    return true;
  }
  function settle(
    write: Write,
    id: string,
    status: "queued" | "running",
    result: Answer | { error: string; worktree?: string }
  ) {
    const found = update(write, id, status, (b, tree) => {
      delete b.runId;
      if ("error" in result) {
        b.state = "error";
        delete b.staleRun;
        b.error = result.error;
        // A rewrite never writes, so any worktree on its block is older.
        if (b.rewrite) return;
        const worktree = result.worktree ?? b.worktree;
        if (worktree) {
          b.worktree = worktree;
          b.error += " (worktree kept at " + worktree + ")";
        } else if (status === "running" && b.settings?.write)
          // The host can die between creating a worktree and recording it.
          b.error += " Check ~/.folio/worktrees for partial edits.";
      } else {
        delete b.state;
        delete b.error;
        if (!b.rewrite) b.worktree = result.worktree;
        finishAnswer(tree, b.id, result.text, id);
      }
    });
    if (found)
      db.prepare(
        "UPDATE jobs SET status=?,request=NULL,owner=NULL WHERE id=?"
      ).run("error" in result ? "error" : "done", id);
  }
  function finish(
    id: string,
    result: Answer | { error: string; worktree?: string }
  ) {
    transaction((write) => settle(write, id, "running", result));
  }
  // Saved while the run is live, so a crash cannot lose the path.
  function keep(id: string, worktree: string) {
    transaction((write) =>
      update(write, id, "running", (b) => {
        b.worktree = worktree;
      })
    );
  }
  // Stops a job that has no process yet. Returns the status it had.
  function cancel(id: string) {
    return transaction((write) => {
      const status = db
        .prepare("SELECT status FROM jobs WHERE id=?")
        .get(id)?.status;
      if (status === "queued")
        settle(write, id, "queued", { error: "Stopped." });
      return status;
    });
  }
  // An open transaction in a second database is the server's claim on this
  // project. The OS drops it when the process exits, however it exits.
  let lock: DatabaseSync | undefined;
  function own() {
    if (lock) return;
    const next = new DatabaseSync(prefix + ".lock.sqlite");
    try {
      // The timeout lets one of two simultaneous starts win instead of neither.
      next.exec("PRAGMA busy_timeout=1000; BEGIN EXCLUSIVE");
    } catch (e) {
      next.close();
      // 5 is SQLITE_BUSY: another process holds the transaction.
      if (e instanceof Error && "errcode" in e && e.errcode === 5)
        throw new ProjectInUse(project);
      throw e;
    }
    lock = next;
  }
  // Only the owner runs jobs, so any still marked running have been abandoned.
  function recover() {
    own();
    for (const row of db
      .prepare("SELECT id FROM jobs WHERE status='running'")
      .all())
      finish(String(row.id), { error: "Host restarted. Retry to run again." });
  }
  const decodeJob = Schema.decodeUnknownResult(Schema.fromJsonString(Start));
  // Oldest first. An incompatible saved request must not block the queue.
  function claim(limit = -1) {
    own();
    return transaction((write) => {
      const jobs: (typeof Start.Type)[] = [];
      const next = db.prepare(
        "SELECT id, request FROM jobs WHERE status='queued' ORDER BY rowid LIMIT 1"
      );
      const start = db.prepare(
        "UPDATE jobs SET status='running', owner=? WHERE id=?"
      );
      while (limit < 0 || jobs.length < limit) {
        const row = next.get();
        if (!row) break;
        const input = decodeJob(row.request);
        if (Result.isFailure(input) || input.success.runId !== row.id) {
          settle(write, String(row.id), "queued", {
            error: "Cannot read this saved request. Retry to run again.",
          });
          continue;
        }
        start.run(process.pid, row.id);
        jobs.push(input.success);
      }
      return jobs;
    });
  }
  function close() {
    lock?.close();
    db.close();
  }
  return {
    read,
    save,
    apply,
    claim,
    keep,
    cancel,
    finish,
    own,
    recover,
    close,
  };
}
