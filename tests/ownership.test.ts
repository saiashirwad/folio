import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";

import { diff } from "../src/domain/changes.ts";
import { insert, type Tree } from "../src/domain/tree.ts";
import { protocol } from "../src/domain/workspace.ts";
import { ProjectInUse, workspace } from "../src/server/workspace.ts";

const interrupted = /Host restarted\. Retry to run again\./;

function scratch(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "folio-owner-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function topic() {
  const tree: Tree = { blocks: {}, roots: [] };
  insert(tree, "root", "Root", undefined, "r");
  return tree;
}
function ask(tree: Tree, text: string, write = false) {
  const next = structuredClone(tree);
  const b = insert(next, "question", text, "r");
  b.runId = crypto.randomUUID();
  b.settings = { provider: "codex", model: "", write };
  b.state = "running";
  return { change: diff(tree, next), tree: next, id: b.id };
}

test("one workspace owns a project while others keep reading it", (t) => {
  const dir = scratch(t);
  const first = workspace("test", dir);
  first.save({ revision: 0, tree: topic() });
  first.own();
  first.own();
  const running = ask(first.read().tree!, "Running");
  first.apply(running.change);
  assert.equal(first.claim().length, 1);

  const other = workspace("test", dir);
  t.after(() => other.close());
  assert.equal(other.read().tree!.blocks[running.id].state, "running");
  assert.throws(() => other.own(), ProjectInUse);
  assert.throws(() => other.claim(), ProjectInUse);
  assert.throws(() => other.recover(), ProjectInUse);
  assert.equal(other.read().tree!.blocks[running.id].state, "running");

  // Another project in the same directory has its own lock.
  const elsewhere = workspace("elsewhere", dir);
  elsewhere.own();
  elsewhere.close();

  first.close();
  other.recover();
  assert.match(other.read().tree!.blocks[running.id].error!, interrupted);
});

// This process stands in for a recycled PID, and PID 1 answers EPERM.
for (const [name, pid] of [
  ["a live process", process.pid],
  ["another user's process", 1],
] as const)
  test("recovery ignores a recorded owner that is " + name, (t) => {
    const dir = scratch(t);
    const store = workspace("test", dir);
    t.after(() => store.close());
    store.save({ revision: 0, tree: topic() });
    const running = ask(store.read().tree!, "Write", true);
    store.apply(running.change);
    store.claim();
    const db = new DatabaseSync(
      join(dir, createHash("sha256").update("test").digest("hex") + ".sqlite")
    );
    db.prepare("UPDATE jobs SET owner=?").run(pid);
    db.close();
    const waiting = ask(store.read().tree!, "Queued");
    store.apply(waiting.change);

    store.recover();
    const { blocks } = store.read().tree!;
    assert.equal(blocks[running.id].state, "error");
    assert.match(blocks[running.id].error!, interrupted);
    assert.match(blocks[running.id].error!, /worktrees/);
    assert.equal(blocks[waiting.id].state, "running");
    assert.deepEqual(
      store.claim().map((job) => job.prompt.endsWith("Queued")),
      [true]
    );
  });

test("unreadable queued jobs leave the next slot free for a valid request", (t) => {
  const dir = scratch(t);
  const store = workspace("test", dir);
  t.after(() => store.close());
  store.save({ revision: 0, tree: topic() });
  const db = new DatabaseSync(
    join(dir, createHash("sha256").update("test").digest("hex") + ".sqlite")
  );
  t.after(() => db.close());
  const broken = [];
  for (const body of ["{", "{}"]) {
    const bad = ask(store.read().tree!, "Broken");
    store.apply(bad.change);
    db.prepare("UPDATE jobs SET request=? WHERE block=?").run(body, bad.id);
    broken.push(bad.id);
  }
  const good = ask(store.read().tree!, "Good");
  store.apply(good.change);
  assert.deepEqual(
    store.claim(1).map((job) => job.runId),
    [good.tree.blocks[good.id].runId]
  );
  for (const id of broken) {
    const b = store.read().tree!.blocks[id];
    assert.equal(b.state, "error");
    assert.match(b.error!, /Retry/);
    assert.equal(b.runId, undefined);
  }
  assert.deepEqual(store.claim(1), []);
});

async function freePort() {
  const probe = createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const address = probe.address();
  assert.ok(address && typeof address !== "string");
  await probe[Symbol.asyncDispose]();
  return address.port;
}
async function until(done: () => boolean, what: string) {
  for (let tries = 0; tries < 300; tries++) {
    if (done()) return;
    await sleep(25);
  }
  assert.fail("Timed out waiting for " + what);
}

test(
  "a second server leaves jobs alone and a crash releases them to the next",
  { timeout: 30_000 },
  async (t) => {
    const home = scratch(t);
    const project = scratch(t);
    const prompts = join(home, "prompts");
    const hung = join(home, "hung");
    // Records each run, then holds "Hang" open the way a slow agent would.
    writeFileSync(
      join(home, "codex"),
      `#!/bin/sh
prompt=$(cat)
case "$prompt" in *Hang) echo $$ > "${hung}" ;; esac
printf '%s\\n' "$prompt" | tail -n 1 >> "${prompts}"
case "$prompt" in *Hang) exec sleep 20 ;; esac
echo '{"type":"item.completed","item":{"type":"agent_message","phase":"final_answer","text":"Done."}}'
`,
      { mode: 0o755 }
    );
    const runs = () => {
      try {
        return readFileSync(prompts, "utf8").trim().split("\n");
      } catch {
        return [];
      }
    };
    async function start() {
      const port = await freePort();
      const origin = "http://127.0.0.1:" + port;
      const child = spawn(process.execPath, ["server.ts"], {
        cwd: join(import.meta.dirname, ".."),
        env: {
          ...process.env,
          HOME: home,
          PORT: String(port),
          FOLIO_PROJECT: project,
          PATH: home + ":" + process.env.PATH,
        },
      });
      let log = "";
      for (const stream of [child.stdout, child.stderr])
        stream.on("data", (chunk) => (log += chunk));
      const exit = once(child, "exit");
      t.after(() => child.kill("SIGKILL"));
      await until(
        () => /^Folio at /m.test(log) || child.exitCode !== null,
        "the server to start or refuse"
      );
      const post = (route: string, body: unknown) =>
        fetch(origin + route, {
          method: "POST",
          headers: {
            origin,
            "X-Folio-Protocol": protocol,
            "content-type": "application/json",
          },
          body: JSON.stringify(body),
        });
      return { child, exit, origin, post, log: () => log };
    }

    const first = await start();
    let tree = topic();
    assert.equal(
      (await first.post("/workspace", { revision: 0, tree })).status,
      200
    );
    const hang = ask(tree, "Hang", true);
    tree = hang.tree;
    // Write access needs a repository to make a worktree from.
    const git = (...args: string[]) =>
      execFileSync(
        "git",
        ["-c", "user.name=t", "-c", "user.email=t@t", ...args],
        { cwd: project }
      );
    git("init", "-q");
    git("commit", "-qm", "init", "--allow-empty");
    assert.equal((await first.post("/changes", hang.change)).status, 200);
    await until(() => runs().length === 1, "the first agent run");
    // The agent has its own process group and outlives a killed server.
    const agent = Number(readFileSync(hung, "utf8"));
    t.after(() => {
      try {
        process.kill(agent, "SIGKILL");
      } catch {
        // Already gone.
      }
    });

    // Queued, not yet claimed: the server only drains when a change reaches it.
    const store = workspace(project, join(home, ".folio", "projects"));
    t.after(() => store.close());
    const queued = ask(store.read().tree!, "Queued");
    store.apply(queued.change);

    const second = await start();
    assert.doesNotMatch(second.log(), /^Folio at /m);
    assert.equal((await second.exit)[0], 1, second.log());
    assert.match(second.log(), /Could not start Folio/);
    assert.match(second.log(), /already running for /);
    await assert.rejects(fetch(second.origin));
    const before = store.read().tree!.blocks;
    assert.equal(before[hang.id].state, "running");
    assert.equal(before[queued.id].state, "running");
    assert.deepEqual(runs(), ["Hang"]);

    first.child.kill("SIGKILL");
    await first.exit;
    const third = await start();
    assert.match(third.log(), /^Folio at /m);
    await until(
      () => !store.read().tree!.blocks[queued.id].state,
      "the queued job to finish"
    );
    const after = store.read().tree!.blocks;
    assert.equal(after[hang.id].state, "error");
    assert.equal(after[hang.id].runId, undefined);
    assert.match(after[hang.id].error!, interrupted);
    assert.equal(after[queued.id].children.length, 1);
    assert.deepEqual(runs(), ["Hang", "Queued"]);
    assert.throws(() => store.own(), ProjectInUse);

    third.child.kill("SIGTERM");
    await third.exit;
    store.own();
  }
);
