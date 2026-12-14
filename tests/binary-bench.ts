// Opt in with node tests/binary-bench.ts after building dist/ and release/folio.
// Fresh process and browser context per run, shared OS cache, server-only RSS.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { diff, type Change } from "../src/domain/changes.ts";
import { insert, type Tree } from "../src/domain/tree.ts";
import { protocol } from "../src/domain/workspace.ts";
import { workspace } from "../src/server/workspace.ts";
import { launchBrowser } from "./browser.ts";
import { listen, tempDir } from "./disposable.ts";

const binary = resolve("release/folio");
const size = statSync(binary).size / 2 ** 20;
const browser = await launchBrowser();
const edits = 100;
const fixture: Tree = { roots: [], blocks: {} };
for (let i = 9; i >= 0; i--) {
  const root = insert(fixture, "root", "Topic " + i, undefined, "topic-" + i);
  for (let j = 0; j < 100; j++)
    insert(fixture, "note", "Paragraph " + j, root.id, i + "-" + j);
}

function rss(pid: number) {
  return (
    Number(
      execFileSync("ps", ["-o", "rss=", "-p", String(pid)], {
        encoding: "utf8",
      })
    ) / 1024
  );
}

async function measure(runtime: "Node" | "Bun") {
  const project = tempDir("folio-bench-");
  const store = workspace(project, join(project, ".folio", "projects"));
  try {
    assert.equal(store.save({ tree: fixture, revision: 0 }), 1);
  } finally {
    store.close();
  }
  const marker = join(project, "started");
  writeFileSync(
    join(project, "codex"),
    `#!/bin/sh
touch "$HOME/started"
cat >/dev/null
echo '{"type":"item.completed","item":{"type":"agent_message","phase":"final_answer","text":"Done."}}'
`,
    { mode: 0o755 }
  );
  const socket = createServer();
  const port = String(await listen(socket));
  const origin = "http://127.0.0.1:" + port;
  const page = await browser.newPage({ serviceWorkers: "block" });
  page.setDefaultTimeout(8000);
  socket.close();
  const start = performance.now();
  const child = spawn(
    runtime === "Node" ? process.execPath : binary,
    runtime === "Node"
      ? ["server.ts"]
      : ["serve", "--project", project, "--port", port],
    {
      env: {
        HOME: project,
        PATH: project + ":/usr/bin:/bin",
        FOLIO_PROJECT: project,
        PORT: port,
      },
      stdio: ["ignore", "pipe", "inherit"],
    }
  );
  const stopped = once(child, "exit");
  try {
    const [message] = await Promise.race([
      once(child.stdout, "data", { signal: AbortSignal.timeout(8000) }),
      stopped,
    ]);
    assert.ok(String(message).includes("Folio at " + origin), String(message));
    const ready = performance.now() - start;
    const pid = child.pid!;
    let peak = rss(pid);
    await page.goto(origin + "/b/topic-0");
    await page.locator('[data-block="0-99"]').waitFor();
    await page.keyboard.press("ArrowDown");
    await page.locator('.active[data-block="0-1"]').waitFor();
    const usable = performance.now() - start;
    peak = Math.max(peak, rss(pid));
    await sleep(300);
    const idle = rss(pid);
    peak = Math.max(peak, idle);

    async function post(change: Change) {
      const response = await fetch(origin + "/changes", {
        method: "POST",
        headers: {
          origin,
          "Content-Type": "application/json",
          "X-Folio-Protocol": protocol,
        },
        body: JSON.stringify(change),
        signal: AbortSignal.timeout(4000),
      });
      const result = await response.json();
      assert.equal(response.status, 200, JSON.stringify(result));
      return result.revision;
    }
    const times: number[] = [];
    const tree = structuredClone(fixture);
    const id = "0-0";
    for (let i = 0; i < edits; i++) {
      const before = tree.blocks[id];
      const after = { ...before, text: "Edited " + i };
      const change = {
        id: crypto.randomUUID(),
        blocks: [[before, after]],
      } as const;
      const sent = performance.now();
      assert.equal(await post(change), i + 2);
      times.push(performance.now() - sent);
      tree.blocks[id] = after;
      if (i % 20 === 19) peak = Math.max(peak, rss(pid));
    }
    const next = structuredClone(tree);
    const question = insert(next, "question", "What changed?", id);
    question.runId = crypto.randomUUID();
    question.state = "running";
    question.settings = { provider: "codex", model: "", write: false };
    const change = diff(tree, next);
    const submitted = performance.now();
    await post(change);
    while (!existsSync(marker)) {
      if (performance.now() - submitted > 5000)
        throw Error("Fake CLI did not start");
      await sleep(1);
    }
    const job = performance.now() - submitted;
    peak = Math.max(peak, rss(pid));
    await page.getByText("Done.", { exact: true }).waitFor();
    peak = Math.max(peak, rss(pid));
    times.sort((a, b) => a - b);
    return {
      readyMs: ready,
      usableMs: usable,
      idleMiB: idle,
      peakMiB: peak,
      editMs: times[49],
      p95Ms: times[94],
      editsPerSec: (edits * 1000) / times.reduce((sum, n) => sum + n, 0),
      jobMs: job,
    };
  } finally {
    child.kill();
    const timer = setTimeout(() => child.kill("SIGKILL"), 3000);
    await stopped;
    clearTimeout(timer);
    await page.close();
  }
}

try {
  console.log(
    "Binary",
    size.toFixed(1),
    "MiB. Medians of three launches, 1,010 blocks, 100 serial HTTP edits. RSS peak is sampled."
  );
  const runs: Record<string, Awaited<ReturnType<typeof measure>>[]> = {
    Node: [],
    Bun: [],
  };
  for (const runtime of ["Node", "Bun", "Bun", "Node", "Node", "Bun"] as const)
    runs[runtime].push(await measure(runtime));
  console.table(
    Object.fromEntries(
      Object.entries(runs).map(([runtime, results]) => [
        runtime,
        Object.fromEntries(
          Object.keys(results[0]).map((key) => {
            const values = results
              .map((row) => row[key as keyof typeof row])
              .sort((a, b) => a - b);
            return [key, Number(values[1].toFixed(2))];
          })
        ),
      ])
    )
  );
} finally {
  await browser.close();
}
