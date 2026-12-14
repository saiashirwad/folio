import { chromium } from "playwright";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { workspace } from "../src/server/workspace.ts";
import { http } from "../src/server/http.ts";
import { createRuns } from "../src/server/runs.ts";
import { Effect } from "effect";
import { createServer } from "node:net";
const tmp = mkdtempSync(join(tmpdir(), "folio-jobs-"));
const browser = await chromium.launch({ executablePath: process.env.CHROME });
const probe = createServer().listen(0, "127.0.0.1");
await once(probe, "listening");
const address = probe.address();
assert.ok(address && typeof address !== "string");
const origin = "http://127.0.0.1:" + address.port;
await new Promise<void>((done) => probe.close(() => done()));
const runs = createRuns(tmp);
const server = http({ origin, project: tmp, runs, store: workspace(tmp, tmp) });
try {
  writeFileSync(
    join(tmp, "codex"),
    `#!/bin/sh
prompt=$(cat)
echo '{"type":"item.completed","item":{"type":"agent_message","phase":"commentary","text":"Hidden progress"}}'
case "$prompt" in
  *SlowNotebook*)
    echo started >> starts
    while ! test -f finish; do sleep 0.03; done ;;
  *CancelNotebook*)
    trap '' TERM
    sleep 45 &
    echo "$$ $!" > pids
    wait ;;
esac
echo '{"type":"item.completed","item":{"type":"agent_message","phase":"final_answer","text":"Only the final answer."}}'
echo '{"type":"turn.completed"}'
`,
    { mode: 0o755 },
  );
  process.env.PATH = tmp + ":" + process.env.PATH;
  server.listen(address.port, "127.0.0.1");
  await once(server, "listening");
  const p = await browser.newPage({ serviceWorkers: "block" });
  p.setDefaultTimeout(8500);
  await p.goto(origin);
  async function ask(title: string) {
    await p.locator(".bar .new").click();
    await p.locator(".composer textarea").fill(title);
    await p.locator(".composer textarea").press("Enter");
    await p.getByRole("button", { name: "Stop", exact: true }).waitFor();
  }
  async function file(name: string) {
    for (let i = 0; i < 100; i++) {
      try {
        return readFileSync(join(tmp, name), "utf8").trim();
      } catch {
        await p.waitForTimeout(30);
      }
    }
    throw Error("Missing " + name);
  }
  await ask("SlowNotebook");
  await file("starts");
  await ask("CancelNotebook");
  const pids = (await file("pids")).split(" ").map(Number);
  await p.getByRole("button", { name: "Stop", exact: true }).click();
  await p.getByText("Stopped.", { exact: true }).waitFor();
  for (const pid of pids)
    assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
  await p
    .locator(".roots li > button:first-child")
    .filter({ hasText: "SlowNotebook" })
    .click();
  const resume = p.waitForRequest("**/result");
  await p.reload();
  await resume;
  assert.equal(await p.getByText("Hidden progress").count(), 0);
  await p
    .locator(".roots li > button:first-child")
    .filter({ hasText: "undo" })
    .first()
    .click();
  writeFileSync(join(tmp, "finish"), "");
  await p.waitForFunction(() =>
    localStorage
      .getItem(
        Object.keys(localStorage).find((k) => k.startsWith("folio:v3:"))!,
      )
      ?.includes("Only the final answer."),
  );
  assert.equal(await p.getByText("Only the final answer.").count(), 0);
  await p
    .locator(".roots li > button:first-child")
    .filter({ hasText: "SlowNotebook" })
    .click();
  await p.getByText("Only the final answer.", { exact: true }).waitFor();
  assert.equal(await file("starts"), "started");
  console.log(
    "Notebook switching, reconnect, final-only output, scoped Stop and child cleanup passed",
  );
} finally {
  await browser.close();
  await Effect.runPromise(runs.shutdown());
  server.close();
  rmSync(tmp, { force: true, recursive: true });
}
