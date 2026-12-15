import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";

import { Result, Schema } from "effect";

import { Change, Conflict, equal, merge } from "../domain/changes.ts";
import { resolveModel, Start, type Answer } from "../domain/contract.ts";
import {
  applyDelta,
  indexTree,
  stage,
  type Delta,
  type Index,
  type Page,
  type Stage,
} from "../domain/indexed.ts";
import { finishAnswer } from "../domain/markdown.ts";
import { promptIn } from "../domain/prompt.ts";
import { runSettings, type Block, type Tree } from "../domain/tree.ts";
import {
  atomic,
  backup,
  canonical,
  claimProject,
  legacySnapshot,
  migrate,
  migrated,
  newEpoch,
  open,
  readTree,
  setRevision,
  setRoots,
  validate,
  writeTree,
} from "./rows.ts";

export { InvalidStoredWorkspace, InvalidTree } from "./rows.ts";
export class ProjectInUse extends Error {
  constructor(project: string) {
    super(
      "Folio is already running for " +
        project +
        ". Use that server or stop it first."
    );
  }
}
export function workspace(
  project: string,
  dir = join(homedir(), ".folio", "projects"),
  // How many revisions GET /changes can replay before a reader must take a snapshot.
  { history = 512 } = {}
) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const prefix = join(dir, createHash("sha256").update(project).digest("hex"));
  const file = prefix + ".sqlite";
  const db = open(file);
  let lock: DatabaseSync | undefined;
  function own() {
    lock ??= claimProject(file);
    if (!lock) throw new ProjectInUse(project);
  }
  try {
    if (!migrated(db)) {
      const legacy = legacySnapshot(db);
      if (legacy) {
        // A server from before the migration may still be writing. Its claim
        // refuses this one. Keep what it stored, WAL included, before moving it.
        own();
        backup(db, prefix + ".v1-r" + legacy.revision + ".sqlite");
      }
      migrate(db);
    }
    // Every edit polls the queue. Equal statuses are ordered by rowid (FIFO).
    db.exec("CREATE INDEX IF NOT EXISTS jobs_status ON jobs(status)");
  } catch (e) {
    db.close();
    throw e;
  } finally {
    lock?.close();
    lock = undefined;
  }

  // What SQLite has committed. Takes a write only after COMMIT.
  type State = { index: Index | null; revision: number; epoch: string };
  let cache: State | undefined;
  function head() {
    const row = db
      .prepare(
        "SELECT (SELECT revision FROM workspace) AS revision, (SELECT value FROM meta WHERE key='epoch') AS epoch"
      )
      .get()!;
    return { revision: Number(row.revision ?? 0), epoch: String(row.epoch) };
  }
  // One consistent view across statements, also inside a write transaction.
  function reading<A>(fn: () => A) {
    if (db.isTransaction) return fn();
    db.exec("BEGIN");
    try {
      return fn();
    } finally {
      db.exec("COMMIT");
    }
  }
  // Another connection may have written: reload when the stored head moved.
  function current() {
    return reading(() => {
      const at = head();
      if (cache?.revision === at.revision && cache.epoch === at.epoch)
        return cache;
      cache = {
        ...at,
        index: at.revision ? indexTree(readTree(db)) : null,
      };
      return cache;
    });
  }
  function read() {
    const { index, revision, epoch } = current();
    // A copy: the indexed tree changes in place with later revisions.
    const tree: Tree | null = index && {
      roots: [...index.tree.roots],
      blocks: { ...index.tree.blocks },
    };
    return { epoch, revision, tree };
  }
  // The after-images of every revision past `since`, or why there are none.
  function changes(since: number, epoch: string): Page | "current" | "gone" {
    return reading(() => {
      const at = head();
      if (epoch !== at.epoch || since > at.revision) return "gone";
      if (since === at.revision) return "current";
      const rows = db
        .prepare("SELECT delta FROM journal WHERE revision>? ORDER BY revision")
        .all(since);
      // Revisions are unique, so a full count is an unbroken run.
      if (rows.length !== at.revision - since) return "gone";
      return {
        epoch,
        head: at.revision,
        deltas: rows.map((row) => JSON.parse(String(row.delta)) as Delta),
      };
    });
  }

  type Tx = {
    revision: number;
    // Absent until a first snapshot is saved.
    staged: Stage | undefined;
    // Stores what is staged as this transaction's one revision and returns it,
    // or the current revision when nothing changed. Nothing staged later is kept.
    flush: () => number;
    replace: (tree: Tree) => number;
  };
  function transaction<A>(fn: (tx: Tx) => A) {
    let publish = () => {};
    const result = atomic(db, () => {
      const state = current();
      const staged = state.index ? stage(state.index) : undefined;
      const version = state.revision + 1;
      let flushed: number | undefined;
      const flush = () => (flushed ??= store());
      function store() {
        if (!staged || !state.index) return state.revision;
        staged.seal();
        const { put, del, roots } = staged.delta();
        if (!put.length && !del.length && !roots) return state.revision;
        const upsert = db.prepare("INSERT OR REPLACE INTO blocks VALUES(?,?)");
        // Publish exactly what is stored, which is what a fresh read decodes.
        const delta: Delta = {
          revision: version,
          put: put.map((b) => {
            const { block, json } = canonical(b);
            upsert.run(block.id, json);
            return block;
          }),
          del,
          ...(roots ? { roots } : {}),
        };
        const drop = db.prepare("DELETE FROM blocks WHERE id=?");
        for (const id of del) drop.run(id);
        if (roots) setRoots(db, roots);
        db.prepare("INSERT OR REPLACE INTO journal VALUES(?,?)").run(
          version,
          JSON.stringify(delta)
        );
        db.prepare("DELETE FROM journal WHERE revision<=?").run(
          version - history
        );
        setRevision(db, version);
        const { index } = state;
        publish = () => {
          applyDelta(index, delta);
          state.revision = version;
        };
        return version;
      }
      function replace(tree: Tree) {
        writeTree(db, tree);
        setRevision(db, version);
        // Earlier cursors and deltas describe a tree that is gone.
        newEpoch(db);
        // Keep the IDs so a retry cannot start an old job again. Unlike a
        // restore, this snapshot need not include any of the receipted edits.
        db.prepare("INSERT OR REPLACE INTO meta VALUES('replacedAt',?)").run(
          version
        );
        publish = () => {
          cache = undefined;
        };
        return (flushed = version);
      }
      const value = fn({ revision: state.revision, staged, flush, replace });
      flush();
      return value;
    });
    publish();
    return result;
  }
  function save(value: unknown) {
    const input = validate(value);
    return transaction((tx) => {
      if (tx.revision !== input.revision) return false;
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
      return tx.replace(input.tree);
    });
  }
  if (!head().revision && existsSync(prefix + ".json")) {
    const legacy = validate(JSON.parse(readFileSync(prefix + ".json", "utf8")));
    save({ ...legacy, revision: 0 });
  }
  function apply(value: unknown) {
    const change = Schema.decodeUnknownSync(Change)(value);
    return transaction(({ staged, flush }) => {
      const prior = db
        .prepare(
          "SELECT revision, (SELECT value FROM meta WHERE key='replacedAt') AS replacedAt FROM changes WHERE id=?"
        )
        .get(change.id);
      if (prior) {
        const revision = Number(prior.revision);
        if (revision < Number(prior.replacedAt)) throw new Conflict();
        return revision;
      }
      if (!staged) throw new Conflict();
      const before = new Map<string, Block | undefined>();
      for (const [, b] of change.blocks)
        if (b) before.set(b.id, staged.get(b.id));
      merge(staged, change);
      for (const [, b] of change.blocks) {
        if (!b) continue;
        const old = before.get(b.id),
          merged = staged.get(b.id);
        if (!merged) continue; // Already removed with its parent.
        if (old?.runId && old.runId !== merged.runId) throw new Conflict();
        if (old?.runId && !equal(merged.rewrite, old.rewrite))
          throw new Conflict();
        if (!merged.runId || merged.runId === old?.runId) continue;
        const next = { ...merged };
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
          runId: merged.runId,
          prompt: promptIn(staged, b.id),
        });
        if (Result.isFailure(model) || input.prompt.length > 500000) {
          next.state = "error";
          next.error = Result.isFailure(model)
            ? model.failure
            : "Request too large. Select fewer sources.";
          delete next.runId;
        } else
          db.prepare("INSERT INTO jobs VALUES(?,?,?,NULL,'queued')").run(
            merged.runId,
            b.id,
            JSON.stringify({ ...input, model: model.success })
          );
        staged.put(next);
      }
      // The receipt outlives the journal: a replay gets this revision back.
      const version = flush();
      db.prepare("INSERT INTO changes VALUES(?,?)").run(change.id, version);
      return version;
    });
  }
  // Changes the block a job still owns. False once the job has left `status`.
  // `change` gets a copy of the block in a tree of its own, where the answer's
  // new blocks land. Later jobs in the same transaction read what it staged.
  function update(
    { staged }: Tx,
    id: string,
    status: "queued" | "running",
    change: (b: Block, branch: Tree, request: unknown) => void
  ) {
    const job = db
      .prepare("SELECT block,request FROM jobs WHERE id=? AND status=?")
      .get(id, status);
    if (!job) return false;
    const owner = staged?.get(String(job.block));
    if (staged && owner?.runId === id) {
      const b = structuredClone(owner);
      const branch: Tree = { roots: [], blocks: { [b.id]: b } };
      // Branch rewrites own copies of the descendants, including folded rows.
      if (b.rewrite?.selection) {
        for (const row of b.rewrite.selection) {
          const selected = staged.get(row.id);
          if (selected && row.id !== b.id)
            branch.blocks[row.id] = { ...selected };
        }
      } else if (b.rewrite?.branch) {
        const pending = [...b.children];
        while (pending.length) {
          const child = staged.get(pending.pop()!)!;
          branch.blocks[child.id] = { ...child };
          for (const key of child.children) pending.push(key);
        }
      }
      change(b, branch, job.request);
      for (const block of Object.values(branch.blocks)) staged.put(block);
      staged.seal();
    }
    return true;
  }
  function settle(
    tx: Tx,
    id: string,
    status: "queued" | "running",
    result: Answer | { error: string; worktree?: string }
  ) {
    const found = update(tx, id, status, (b, branch, request) => {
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
        // Keep the resolved model that actually ran, without retaining the prompt.
        const job = decodeJob(request);
        finishAnswer(
          branch,
          b.id,
          result.text,
          id,
          Result.isSuccess(job)
            ? {
                runId: id,
                provider: job.success.provider,
                model: job.success.model,
              }
            : undefined
        );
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
    transaction((tx) => settle(tx, id, "running", result));
  }
  // Saved while the run is live, so a crash cannot lose the path.
  function keep(id: string, worktree: string) {
    transaction((tx) =>
      update(tx, id, "running", (b) => {
        b.worktree = worktree;
      })
    );
  }
  // Stops a job that has no process yet. Returns the status it had.
  function cancel(id: string) {
    return transaction((tx) => {
      const status = db
        .prepare("SELECT status FROM jobs WHERE id=?")
        .get(id)?.status;
      if (status === "queued") settle(tx, id, "queued", { error: "Stopped." });
      return status;
    });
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
    return transaction((tx) => {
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
          settle(tx, String(row.id), "queued", {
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
    head,
    read,
    changes,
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
