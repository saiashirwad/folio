// Run with Node after the standalone build. The copied binary sees only two
// shell fakes on PATH, an empty project and a throwaway home.
import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { get } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import type { Page } from "playwright";

import { launchBrowser } from "./browser.ts";

const tmp = mkdtempSync(join(tmpdir(), "folio-binary-"));
const project = join(tmp, "empty project");
const bin = join(tmp, "bin");
const executable = join(tmp, "folio");
const options = { cwd: tmp, env: { HOME: tmp, PATH: bin, TMPDIR: tmp } };
const remote = "https://mac.example.ts.net:8443";
const gateway = join(tmp, "gateway");
const started = join(tmp, "running");
let server: ChildProcess | undefined;
let log = "";
// Include early failures such as a missing browser or an interrupted test.
process.once("exit", () => {
  if (server?.exitCode === null && !server.signalCode) server.kill();
  rmSync(tmp, { recursive: true, force: true });
});

async function until(ready: () => boolean) {
  for (let i = 0; i < 240; i++) {
    if (ready()) return;
    if (server?.exitCode != null || server?.signalCode) break;
    await sleep(50);
  }
  assert.fail("Standalone host did not reach the expected state. " + log);
}

async function stop() {
  if (!server || server.exitCode !== null || server.signalCode) return;
  const done = once(server, "exit");
  const timeout = setTimeout(() => server?.kill("SIGKILL"), 8000);
  try {
    server.kill();
    await done;
    assert.notEqual(server.signalCode, "SIGKILL", "shutdown hung");
  } finally {
    clearTimeout(timeout);
  }
}

async function ask(page: Page, question: string) {
  await page.locator(".bar .new").click();
  const field = page.locator(".composer textarea");
  await field.fill(question);
  await field.press("Enter");
}

const browser = await launchBrowser();
try {
  copyFileSync("release/folio", executable);
  mkdirSync(project);
  mkdirSync(bin);
  writeFileSync(
    join(bin, "codex"),
    `#!/bin/sh
case "$(/bin/cat)" in
  *hold-request*)
    echo $$ > "$HOME/running"
    while kill -0 "$PPID"; do /bin/sleep 0.1; done ;;
  *fail-request*) echo 'intentional failure' >&2; exit 17 ;;
  *render-request*)
    printf '%s\\n' '{"type":"item.completed","item":{"type":"agent_message","phase":"final_answer","text":"Standalone answer.\\n\\n~~~html-live\\n<button>Embedded playground</button>\\n~~~"}}' ;;
  *) exit 1 ;;
esac
`,
    { mode: 0o755 }
  );
  writeFileSync(
    join(bin, "tailscale"),
    `#!/bin/sh
if [ "$1" = status ]; then
  echo '{"BackendState":"Running","Self":{"DNSName":"mac.example.ts.net."}}'
elif [ "$2" = status ]; then
  echo '{}'
else
  [ "$2" = "--https=8443" ] || exit 1
  echo "$3" > "$HOME/gateway"
  while kill -0 "$PPID"; do /bin/sleep 0.1; done
fi
`,
    { mode: 0o755 }
  );

  const probe = createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const address = probe.address();
  assert.ok(address && typeof address !== "string");
  const port = String(address.port);
  const origin = "http://127.0.0.1:" + port;
  await probe[Symbol.asyncDispose]();
  const start = async (...args: string[]) => {
    log = "";
    server = spawn(
      executable,
      ["serve", "--project", project, "--port", port, ...args],
      options
    );
    for (const stream of [server.stdout, server.stderr])
      stream!.on("data", (chunk) => {
        log += chunk;
      });
    await until(() => log.includes("Folio at " + origin));
  };
  const pair = () =>
    spawnSync(executable, ["pair", "--port", port], {
      ...options,
      encoding: "utf8",
      timeout: 15000,
    });
  await start();
  const disabled = pair();
  assert.notEqual(disabled.status, 0);
  assert.match(disabled.stderr, /Phone access is unavailable/);

  const page = await browser.newPage({ serviceWorkers: "block" });
  page.setDefaultTimeout(10000);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const script = page.waitForResponse(
    (r) => r.url().startsWith(origin + "/assets/") && r.url().endsWith(".js")
  );
  await page.goto(origin);
  assert.match((await script).headers()["cache-control"], /immutable/);
  for (const name of ["manifest.webmanifest", "icon-192.png", "sw.js"]) {
    const response = await page.request.get(origin + "/" + name);
    assert.ok(response.ok(), name);
    assert.ok((await response.body()).length);
  }
  assert.equal(
    (await page.request.get(origin + "/assets/missing.js")).status(),
    404
  );
  await page
    .getByText("Keep a history of edits", { exact: true })
    .first()
    .waitFor();
  await page.keyboard.press("Enter");
  const editor = page.getByLabel("Edit block");
  await editor.fill("Saved by the binary");
  const saved = page.waitForResponse(
    (r) =>
      r.url().endsWith("/changes") && r.request().method() === "POST" && r.ok()
  );
  await editor.press("Tab");
  await saved;
  await page
    .getByRole("button", { name: "Zoom into Saved by the binary" })
    .click();
  await page.waitForURL(/\/b\/[^/]+$/);
  const branch = new URL(page.url()).pathname;
  assert.match(branch, /^\/b\//);
  await page.reload();
  await page.locator(".head").getByText("Saved by the binary").waitFor();
  await page.close();
  await stop();
  await start("--phone");
  const fresh = await browser.newPage({ serviceWorkers: "block" });
  fresh.setDefaultTimeout(10000);
  fresh.on("pageerror", (e) => errors.push(e.message));
  await fresh.goto(origin + branch);
  await fresh.locator(".head").getByText("Saved by the binary").waitFor();

  // Stand in for Serve on loopback, preserving its private Host and Origin.
  await until(() => existsSync(gateway) && log.includes("Phone gateway:"));
  const target = readFileSync(gateway, "utf8").trim();
  assert.match(target, /^http:\/\/127\.0\.0\.1:\d+$/);
  const headers = { host: new URL(remote).host, origin: remote };
  const api = fresh.request;
  assert.equal(
    (await api.get(target + "/workspace", { headers })).status(),
    401
  );
  const pairing = pair();
  assert.equal(pairing.status, 0, pairing.stderr);
  assert.ok(pairing.stdout.includes(remote));
  const code = pairing.stdout.match(/code .*?: ([a-f0-9]{16})/)?.[1];
  assert.ok(code);
  assert.ok(!log.includes(code));
  const connect = () =>
    api.post(target + branch, { headers, form: { code }, maxRedirects: 0 });
  const accepted = await connect();
  assert.equal(accepted.status(), 303);
  assert.equal(accepted.headers().location, branch);
  assert.equal((await connect()).status(), 403);
  const cookie = accepted.headers()["set-cookie"].split(";")[0];
  assert.equal(
    (
      await api.get(target + "/workspace", { headers: { ...headers, cookie } })
    ).status(),
    200
  );

  const index = readdirSync("dist/assets").find((name) =>
    /^index-.*\.js$/.test(name)
  );
  for (const [accept, end] of [
    ["gzip, br", ".br"],
    ["gzip, br;q=0", ".gz"],
  ]) {
    const packed = await new Promise<{
      coding: string | undefined;
      body: Buffer;
    }>((resolve, reject) => {
      get(
        target + "/assets/" + index,
        { headers: { ...headers, cookie, "accept-encoding": accept } },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (chunk: Buffer) => chunks.push(chunk));
          res.on("end", () =>
            resolve({
              coding: res.headers["content-encoding"],
              body: Buffer.concat(chunks),
            })
          );
        }
      ).on("error", reject);
    });
    assert.equal(packed.coding, end === ".br" ? "br" : "gzip");
    assert.deepEqual(packed.body, readFileSync("dist/assets/" + index + end));
  }

  await ask(fresh, "render-request");
  await fresh.getByText("Standalone answer.", { exact: true }).waitFor();
  await fresh.frameLocator("iframe").getByText("Embedded playground").waitFor();
  await ask(fresh, "fail-request");
  await fresh.getByText(/intentional failure/).waitFor();
  await ask(fresh, "hold-request");
  await until(() => existsSync(started));
  await fresh.getByRole("button", { name: "Stop", exact: true }).click();
  await fresh.getByText("Stopped.", { exact: true }).waitFor();
  const pid = Number(readFileSync(started, "utf8"));
  assert.ok(Number.isInteger(pid) && pid > 0);
  await until(() => {
    try {
      process.kill(pid, 0);
      return false;
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === "ESRCH";
    }
  });
  rmSync(join(bin, "codex"));
  await ask(fresh, "missing-provider");
  await fresh.getByText(/codex is not installed/).waitFor();
  assert.deepEqual(errors, []);
  console.log(
    "Standalone app, assets, deep links, SQLite restart, pairing, Ask, failure and Stop passed"
  );
} finally {
  await browser.close();
  await stop();
}
