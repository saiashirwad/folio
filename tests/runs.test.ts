import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";

import { Effect } from "effect";

import { diff } from "../src/domain/changes.ts";
import { insert, type Tree } from "../src/domain/tree.ts";
import { protocol } from "../src/domain/workspace.ts";
import { http } from "../src/server/http.ts";
import { createRuns } from "../src/server/runs.ts";
import { workspace } from "../src/server/workspace.ts";

// Real CLIs are never reached: PATH puts a fake `codex` first. It reports each
// start, then does what the test writes into its mailbox.
const root = realpathSync(mkdtempSync(join(tmpdir(), "folio-runs-")));
const bin = join(root, "bin"),
  home = join(root, "home"),
  repo = join(root, "repo"),
  calls = join(root, "calls");
const saved = { PATH: process.env.PATH, HOME: process.env.HOME };

before(() => {
  for (const dir of [bin, home, repo]) mkdirSync(dir);
  writeFileSync(
    join(bin, "codex"),
    `#!/bin/sh
prompt=$(cat)
name=\${prompt##*job:}
host=$PPID
pwd > "${calls}/$name"
while ! test -f "${calls}/$name.do"; do kill -0 "$host" 2>/dev/null || exit; sleep 0.03; done
. "${calls}/$name.do"
`,
    { mode: 0o755 }
  );
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      ["-c", "user.name=t", "-c", "user.email=t@t", ...args],
      { cwd: repo }
    );
  git("init", "-q");
  writeFileSync(join(repo, "a.txt"), "a");
  git("add", ".");
  git("commit", "-qm", "init");
  Object.assign(process.env, { PATH: `${bin}:${saved.PATH}`, HOME: home });
});
after(() => {
  Object.assign(process.env, saved);
  rmSync(root, { recursive: true, force: true });
});

const answer = (name: string) =>
  writeFileSync(
    join(calls, name + ".do"),
    `echo '{"type":"item.completed","item":{"type":"agent_message","phase":"final_answer","text":"Reply ${name}"}}'`
  );
const crash = (name: string) =>
  writeFileSync(join(calls, name + ".do"), "echo boom >&2; exit 3");
const started = () =>
  readdirSync(calls)
    .filter((name) => !name.includes("."))
    .toSorted();

async function until(check: () => boolean, what: string) {
  for (let i = 0; i < 400; i++) {
    if (check()) return;
    await sleep(30);
  }
  throw Error("Timed out waiting for " + what);
}

function host(t: TestContext, limit?: number) {
  rmSync(calls, { recursive: true, force: true });
  mkdirSync(calls);
  const data = mkdtempSync(join(root, "db-"));
  const store = workspace(repo, data);
  const runs = createRuns(repo, limit);
  const tree: Tree = { blocks: {}, roots: [] };
  insert(tree, "root", "Root", undefined, "r");
  store.save({ tree, revision: 0 });
  t.after(async () => {
    await Effect.runPromise(runs.shutdown());
    store.close();
  });
  function change(edit: (tree: Tree) => void) {
    const current = store.read().tree!;
    const next = structuredClone(current);
    edit(next);
    store.apply(diff(current, next));
  }
  // Queues a question, as /changes does before it drains.
  function ask(name: string, write = false) {
    const runId = crypto.randomUUID();
    change((next) =>
      Object.assign(insert(next, "question", "job:" + name, "r", name), {
        runId,
        state: "running",
        settings: { provider: "codex", model: "", write },
      })
    );
    return runId;
  }
  const block = (id: string) => store.read().tree!.blocks[id];
  const settled = (id: string) =>
    until(() => block(id).state !== "running", id + " to settle");
  const stop = (runId: string) => Effect.runPromise(runs.stop(runId, store));
  return { data, store, runs, ask, change, block, settled, stop };
}

test("jobs leave the queue oldest first and never exceed the limit", async (t) => {
  const { store, runs, ask, block, settled } = host(t, 2);
  for (const name of ["a", "b", "c", "d"]) ask(name);
  runs.drain(store);
  runs.drain(store);
  await until(() => started().length === 2, "two runs");
  await sleep(150);
  assert.deepEqual(started(), ["a", "b"]);
  answer("b");
  await until(() => started().length === 3, "the freed slot");
  assert.deepEqual(started(), ["a", "b", "c"]);
  assert.equal(block("d").state, "running");
  for (const name of ["a", "c", "d"]) answer(name);
  for (const name of ["a", "b", "c", "d"]) await settled(name);
  assert.equal(block(block("d").children[0]).text, "Reply d");
});

test("Stop settles a queued job without starting it and may be repeated", async (t) => {
  const { store, runs, ask, block, settled, stop } = host(t, 1);
  const first = ask("a"),
    queued = ask("b", true);
  runs.drain(store);
  await until(() => started().length === 1, "the first run");
  assert.equal(await stop(queued), "stopped");
  assert.equal(await stop(queued), "stopped");
  assert.equal(block("b").error, "Stopped.");
  assert.equal(block("b").worktree, undefined);
  assert.equal(block("b").runId, undefined);
  answer("a");
  await settled("a");
  // Completion wins: a late Stop changes nothing.
  const { revision } = store.read();
  assert.equal(await stop(first), "stopped");
  assert.equal(await stop(first), "stopped");
  assert.equal(store.read().revision, revision);
  assert.equal(block("a").state, undefined);
  assert.equal(await stop(crypto.randomUUID()), "unknown");
  await sleep(100);
  assert.deepEqual(started(), ["a"]);
});

test("a worktree path is saved before the model runs and survives success, error and Stop", async (t) => {
  const { store, runs, ask, change, block, settled, stop } = host(t);
  const ids = ["ok", "bad", "halt"];
  const [, , halt] = ids.map((name) => ask(name, true));
  runs.drain(store);
  await until(() => started().length === 3, "three runs");
  const paths = Object.fromEntries(
    ids.map((name) => [name, readFileSync(join(calls, name), "utf8").trim()])
  );
  // The fake is still waiting, so these were recorded while it ran.
  for (const name of ids) assert.equal(block(name).worktree, paths[name]);
  answer("ok");
  crash("bad");
  assert.equal(await stop(halt), "stopped");
  assert.equal(await stop(halt), "stopped");
  for (const name of ids) await settled(name);
  for (const name of ids) assert.equal(block(name).worktree, paths[name]);
  assert.equal(block("ok").error, undefined);
  for (const [name, message] of [
    ["bad", "codex failed (3): boom"],
    ["halt", "Stopped."],
  ]) {
    assert.equal(
      block(name).error,
      `${message} (worktree kept at ${paths[name]})`
    );
  }

  // A retry reports its own worktree, not the last attempt's.
  change((tree) => {
    Object.assign(tree.blocks.bad, {
      runId: crypto.randomUUID(),
      state: "running",
      error: undefined,
    });
  });
  assert.equal(block("bad").worktree, undefined);
});

test("a killed host leaves the worktree path for the next one", async (t) => {
  const { data, store, ask, block } = host(t);
  ask("a", true);
  const other = spawn(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `import {createRuns} from "./src/server/runs.ts";
       import {workspace} from "./src/server/workspace.ts";
       const [repo, data] = process.argv.slice(1);
       createRuns(repo).drain(workspace(repo, data));
       setInterval(() => {}, 1000);`,
      repo,
      data,
    ],
    { stdio: "inherit" }
  );
  t.after(() => other.kill("SIGKILL"));
  await until(() => existsSync(join(calls, "a")), "the run");
  const path = readFileSync(join(calls, "a"), "utf8").trim();
  const exited = once(other, "exit");
  other.kill("SIGKILL");
  await exited;
  store.recover();
  assert.equal(block("a").worktree, path);
  assert.equal(
    block("a").error,
    `Host restarted. Retry to run again. (worktree kept at ${path})`
  );
});

test("an answer is saved once the database works again, however long that takes", async (t) => {
  const { store, runs, ask, block, settled } = host(t, 1);
  ask("a");
  ask("b");
  let failures = 6;
  runs.drain({
    ...store,
    finish(id, result) {
      if (failures-- > 0) throw Error("database is locked");
      store.finish(id, result);
    },
  });
  answer("a");
  answer("b");
  await settled("a");
  assert.equal(block(block("a").children[0]).text, "Reply a");
  await settled("b");
});

test("a failed claim is retried without reporting the stopped run unsaved", async (t) => {
  const { store, runs, ask, block, settled } = host(t, 1);
  const first = ask("a");
  ask("b");
  let claims = 0;
  const flaky: typeof store = {
    ...store,
    claim(limit) {
      // The first claim starts "a". The next one, which refills its slot, fails.
      if (++claims === 2) throw Error("database is locked");
      return store.claim(limit);
    },
  };
  runs.drain(flaky);
  await until(() => started().length === 1, "the first run");
  assert.equal(await Effect.runPromise(runs.stop(first, flaky)), "stopped");
  assert.equal(block("a").error, "Stopped.");
  answer("b");
  await settled("b");
});

test("shutdown is bounded when nothing can be saved and starts nothing more", async (t) => {
  const { store, runs, ask, block } = host(t, 1);
  ask("a");
  ask("b");
  let attempts = 0;
  runs.drain({
    ...store,
    finish() {
      attempts++;
      throw Error("disk is full");
    },
  });
  answer("a");
  await until(() => attempts > 1, "retries");
  const begin = Date.now();
  await Effect.runPromise(runs.shutdown());
  assert.ok(Date.now() - begin < 2500);
  runs.drain(store);
  await sleep(100);
  assert.deepEqual(started(), ["a"]);
  assert.equal(block("a").state, "running");
  assert.equal(store.claim().length, 1); // b stayed queued
});

test("shutdown stops live runs and leaves the queue for the next host", async (t) => {
  const { store, runs, ask, block } = host(t, 1);
  ask("a");
  ask("b");
  runs.drain(store);
  await until(() => started().length === 1, "the first run");
  await Effect.runPromise(runs.shutdown());
  assert.equal(block("a").error, "Stopped.");
  assert.deepEqual(started(), ["a"]);
  assert.equal(store.claim().length, 1);
});

test("POST /stop answers 200 for queued and finished jobs", async (t) => {
  const { store, runs, ask, block } = host(t);
  const runId = ask("a");
  const origin = "http://folio.test";
  const server = http({ origin, project: repo, store, runs });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const post = () =>
    new Promise<number>((resolve, reject) => {
      request(
        {
          host: "127.0.0.1",
          port: address.port,
          path: "/stop",
          method: "POST",
          headers: {
            host: "folio.test",
            origin,
            "X-Folio-Protocol": protocol,
            "content-type": "application/json",
          },
        },
        (res) => {
          res.resume();
          resolve(res.statusCode!);
        }
      )
        .on("error", reject)
        .end(JSON.stringify({ runId }));
    });
  assert.equal(await post(), 200);
  assert.equal(await post(), 200);
  assert.equal(block("a").error, "Stopped.");
});
