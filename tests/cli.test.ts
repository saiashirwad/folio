import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type IncomingHttpHeaders } from "node:http";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";

import { parseStatus, plist } from "../src/cli/launchd.ts";

// Every process here uses an ephemeral port, a throwaway label and a temporary HOME,
// so a running Folio on 4317 and ~/Library/LaunchAgents stay untouched.
const cli = join(import.meta.dirname, "..", "cli.ts");
// Resolve before changing HOME so mise does not read the user's config as a new user.
const bun = spawnSync("bun", ["-e", "console.log(process.execPath)"], {
  encoding: "utf8",
}).stdout?.trim();
const needsBun = !bun && "bun is not installed";
const env = {
  ...process.env,
  // The real Node first, so a version-manager shim does not depend on HOME.
  PATH: dirname(process.execPath) + ":" + process.env.PATH,
};
function folio(args: string[], extra: Record<string, string> = {}) {
  const result = spawnSync(bun, [cli, ...args], {
    encoding: "utf8",
    env: { ...env, ...extra },
  });
  return { code: result.status, text: result.stdout + result.stderr };
}
async function freePort() {
  const probe = createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const address = probe.address();
  probe.close();
  await once(probe, "close");
  if (!address || typeof address === "string") throw Error("No port");
  return address.port;
}
async function answers(port: number) {
  for (let tries = 0; tries < 100; tries++) {
    try {
      return (await fetch("http://127.0.0.1:" + port + "/")).status;
    } catch {
      await new Promise((done) => {
        setTimeout(done, 100);
      });
    }
  }
  throw Error("Nothing answered on " + port);
}
// launchd starts the disposable service with the login user's home directory.
function scratchProject(t: { after(fn: () => void): void }) {
  const project = scratch(t);
  const file = join(
    homedir(),
    ".folio",
    "projects",
    createHash("sha256").update(project).digest("hex") + ".sqlite"
  );
  t.after(() => {
    for (const suffix of ["", "-wal", "-shm"])
      rmSync(file + suffix, { force: true });
  });
  return project;
}
function scratch(t: { after(fn: () => void): void }) {
  const dir = mkdtempSync(join(tmpdir(), "folio-cli-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("plist passes only PATH, PORT and FOLIO_PROJECT and escapes XML", () => {
  const text = plist({
    label: "dev.folio.test",
    node: "/opt/node",
    server: "/app/server.ts",
    project: "/work/a&b <c>",
    port: 5123,
    phone: true,
    path: "/shims:/usr/bin",
  });
  assert.match(
    text,
    /<array><string>\/opt\/node<\/string><string>\/app\/server.ts<\/string><string>--phone<\/string><\/array>/
  );
  assert.match(
    text,
    /<dict><key>PATH<\/key><string>\/shims:\/usr\/bin<\/string><key>PORT<\/key><string>5123<\/string><key>FOLIO_PROJECT<\/key><string>\/work\/a&amp;b &lt;c&gt;<\/string><\/dict>/
  );
  assert.doesNotMatch(text, /StandardOutPath/);
});

test("status reads state, pid and settings from launchctl print", () => {
  const print =
    "gui/501/dev.folio.test = {\n\tstate = running\n\targuments = {\n\t\t/opt/node\n\t\t/app/server.ts\n\t\t--phone\n\t}\n\tenvironment = {\n\t\tPORT => 5123\n\t\tFOLIO_PROJECT => /work/a b\n\t}\n\tpid = 42\n}\n";
  assert.deepEqual(parseStatus(print), {
    state: "running",
    pid: 42,
    port: 5123,
    project: "/work/a b",
    phone: true,
  });
  assert.deepEqual(parseStatus("x = {\n\tstate = not running\n}\n"), {
    state: "not running",
    pid: undefined,
    port: undefined,
    project: undefined,
    phone: false,
  });
});

test("flags reject bad ports, labels and projects", { skip: needsBun }, () => {
  for (const args of [
    ["serve", "--port", "70000"],
    ["serve", "--project", "/nonexistent-folio"],
    ["service", "status", "--label", "../escape"],
    ["service", "status", "--label", "com.apple.example"],
  ]) {
    const result = folio(args);
    assert.equal(result.code, 1, args.join(" "));
    assert.match(result.text, /Invalid value for flag/);
  }
});

test(
  "serve becomes the Node server on the chosen port and project",
  { skip: needsBun },
  async (t) => {
    const project = scratchProject(t);
    const port = await freePort();
    const child = spawn(
      bun,
      [cli, "serve", "--port", String(port), "--project", project],
      { env, stdio: ["ignore", "pipe", "inherit"] }
    );
    t.after(() => child.kill());
    const [line] = await once(child.stdout, "data");
    assert.match(
      String(line),
      new RegExp(`Folio at http://127\\.0\\.0\\.1:${port} · .*folio-cli-`)
    );
    assert.equal(await answers(port), 200);
    // execve keeps the pid, so the process the caller started is now Node itself.
    const command = execFileSync(
      "ps",
      ["-p", String(child.pid), "-o", "comm="],
      { encoding: "utf8" }
    );
    assert.match(command, /node/);
    child.kill();
    assert.deepEqual((await once(child, "exit"))[0], 0);
  }
);

test(
  "pair posts a same-origin JSON request and prints the code or the error",
  { skip: needsBun },
  async (t) => {
    let seen:
      | {
          url?: string;
          method?: string;
          headers: IncomingHttpHeaders;
          body: string;
        }
      | undefined;
    let reply: unknown = {
      url: "https://mac.example.ts.net:8443",
      code: "0123456789abcdef",
    };
    const host = createServer((req, res) => {
      let body = "";
      req.setEncoding("utf8");
      req.on("data", (chunk) => {
        body += chunk;
      });
      req.on("end", () => {
        seen = { url: req.url, method: req.method, headers: req.headers, body };
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify(reply));
      });
    }).listen(0, "127.0.0.1");
    t.after(() => host.close());
    await once(host, "listening");
    const address = host.address();
    if (!address || typeof address === "string") throw Error("No port");
    const port = String(address.port);
    // spawnSync would block the fake host's event loop.
    const pair = () =>
      new Promise<{ code: number | null; text: string }>((done) => {
        const child = spawn(bun, [cli, "pair", "--port", port], { env });
        let text = "";
        child.stdout.on("data", (chunk) => (text += chunk));
        child.stderr.on("data", (chunk) => (text += chunk));
        child.on("exit", (code) => done({ code, text }));
      });

    const ok = await pair();
    assert.equal(ok.code, 0, ok.text);
    assert.match(
      ok.text,
      /Open https:\/\/mac\.example\.ts\.net:8443 on your phone\./
    );
    assert.match(ok.text, /0123456789abcdef/);
    assert.equal(seen?.method + " " + seen?.url, "POST /pair-code");
    assert.equal(seen?.headers.origin, "http://127.0.0.1:" + port);
    assert.equal(seen?.headers["content-type"], "application/json");
    assert.equal(seen?.body, "{}");

    reply = { error: "Phone access is off" };
    const refused = await pair();
    assert.equal(refused.code, 1);
    assert.match(refused.text, /Phone access is off/);

    reply = { unexpected: true };
    const odd = await pair();
    assert.equal(odd.code, 1);
    assert.match(odd.text, /did not return a pairing code/);

    host.close();
    await once(host, "close");
    const down = await pair();
    assert.equal(down.code, 1);
    assert.match(down.text, /No Folio answered/);
  }
);

test(
  "service installs, reports, restarts and uninstalls under a throwaway label",
  {
    skip:
      needsBun || (process.platform !== "darwin" && "launchd is macOS only"),
  },
  async (t) => {
    const home = scratch(t);
    const project = scratchProject(t);
    const port = await freePort();
    const label = "dev.folio.test." + process.pid;
    const secret = "folio-test-secret-" + process.pid;
    const run = (...args: string[]) =>
      folio(["service", ...args, "--label", label], {
        HOME: home,
        FOLIO_TEST_TOKEN: secret,
      });
    t.after(() => run("uninstall"));
    const file = join(home, "Library", "LaunchAgents", label + ".plist");

    assert.match(run("status").text, /not installed/);
    assert.equal(run("restart").code, 1);

    const installed = run(
      "install",
      "--port",
      String(port),
      "--project",
      project
    );
    assert.equal(installed.code, 0, installed.text);
    const text = readFileSync(file, "utf8");
    assert.ok(
      !text.includes(secret),
      "environment secrets must stay out of the plist"
    );
    assert.ok(text.includes(env.PATH));
    assert.ok(!installed.text.includes(secret));
    assert.equal(await answers(port), 200);

    const running = run("status");
    assert.match(
      running.text,
      new RegExp(
        `${label}: running \\(pid \\d+\\) · http://127\\.0\\.0\\.1:${port} · `
      )
    );
    const pid = running.text.match(/pid (\d+)/)?.[1];

    assert.equal(run("restart").code, 0);
    assert.equal(await answers(port), 200);
    assert.notEqual(run("status").text.match(/pid (\d+)/)?.[1], pid);

    // Reinstalling over a loaded service replaces it instead of failing.
    assert.equal(
      run("install", "--port", String(port), "--project", project).code,
      0
    );
    assert.equal(await answers(port), 200);

    assert.equal(run("uninstall").code, 0);
    assert.equal(existsSync(file), false);
    assert.match(run("status").text, /not installed/);
    await assert.rejects(fetch("http://127.0.0.1:" + port + "/"));
    // Asked of launchd directly: the CLI's own report is not the evidence here.
    assert.ok(
      !execFileSync("launchctl", ["list"], { encoding: "utf8" }).includes(label)
    );
  }
);
