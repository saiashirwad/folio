import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer, type IncomingHttpHeaders } from "node:http";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";

import { parseStatus, plist } from "../src/cli/launchd.ts";
import { tempDir } from "./disposable.ts";

// Every process here uses an ephemeral port and a temporary HOME, so a running
// Folio and ~/Library/LaunchAgents stay untouched. The launchd test is opt-in.
const root = join(import.meta.dirname, "..");
// Resolve before changing HOME so mise does not read the user's config as a new user.
const bun = spawnSync("bun", ["-e", "console.log(process.execPath)"], {
  encoding: "utf8",
}).stdout?.trim();
// Node is required and always runs the CLI. Bun runs it too where installed.
const runtimes = [
  ["node", process.execPath],
  ...(bun ? [["bun", bun] as const] : []),
] as const;
const env = {
  ...process.env,
  // The real Node first, so a version-manager shim does not depend on HOME.
  PATH: dirname(process.execPath) + ":" + process.env.PATH,
};
function folio(
  runtime: string,
  args: string[],
  { cwd = root, ...extra }: Record<string, string> = {}
) {
  const result = spawnSync(runtime, [join(cwd, "cli.ts"), ...args], {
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
function scratchProject() {
  const project = scratch();
  const file = join(
    homedir(),
    ".folio",
    "projects",
    createHash("sha256").update(project).digest("hex") + ".sqlite"
  );
  // At exit, so the uninstall hook has stopped the service first.
  process.once("exit", () => {
    for (const suffix of ["", "-wal", "-shm"])
      rmSync(file + suffix, { force: true });
    rmSync(file.replace(/sqlite$/, "lock.sqlite"), { force: true });
  });
  return project;
}
// Not a t.after hook: those run first-in first-out, which would delete a HOME
// while a later hook still has to stop what runs in it.
const scratch = () => tempDir("folio-cli-");
// A copy of the sources with no dist/, so serve is tested without a build.
function checkout() {
  const dir = scratch();
  for (const entry of ["cli.ts", "server.ts", "package.json", "src"])
    cpSync(join(root, entry), join(dir, entry), { recursive: true });
  symlinkSync(
    join(root, "node_modules"),
    join(dir, "node_modules"),
    "junction"
  );
  return dir;
}
function build(dir: string) {
  mkdirSync(join(dir, "dist"));
  writeFileSync(join(dir, "dist", "index.html"), "<title>Folio</title>");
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

for (const [name, runtime] of runtimes) {
  test(name + " rejects bad ports, labels and projects", () => {
    for (const args of [
      ["serve", "--port", "70000"],
      ["serve", "--project", "/nonexistent-folio"],
      ["service", "status", "--label", "../escape"],
      ["service", "status", "--label", "com.apple.example"],
    ]) {
      const result = folio(runtime, args);
      assert.equal(result.code, 1, args.join(" "));
      assert.match(result.text, /Invalid value for flag/);
    }
  });

  for (const [mode, preload, signal] of [
    ["execve", "", "SIGTERM"],
    ["no execve", "delete process.execve;", "SIGTERM"],
    [
      "refused execve",
      'process.execve = () => { throw Error("unsupported") };',
      "SIGINT",
    ],
  ] as const) {
    test(
      `${name} serve with ${mode} runs Node and stops on ${signal}`,
      { timeout: 30_000 },
      async (t) => {
        const dir = checkout();
        const home = scratch();
        const port = await freePort();
        const flags = ["serve", "--port", String(port), "--project", home];
        const unbuilt = folio(runtime, flags, { cwd: dir, HOME: home });
        assert.equal(unbuilt.code, 1);
        assert.match(unbuilt.text, /web app is not built/);
        build(dir);

        const hook = join(dir, "preload.mjs");
        writeFileSync(hook, preload);
        const args = [
          name === "bun" ? "--preload" : "--import",
          hook,
          join(dir, "cli.ts"),
          ...flags,
        ];
        // Its own process group, so SIGINT can reach CLI and server like Ctrl+C.
        const child = spawn(runtime, args, {
          env: { ...env, HOME: home },
          stdio: ["ignore", "pipe", "pipe"],
          detached: true,
        });
        const stop = () => {
          try {
            process.kill(-child.pid!, "SIGKILL");
          } catch {
            // Already gone.
          }
        };
        t.after(stop);
        let log = "";
        for (const stream of [child.stdout, child.stderr])
          stream.on("data", (chunk) => (log += chunk));
        assert.equal(await answers(port), 200);
        assert.match(
          log,
          new RegExp(`Folio at http://127\\.0\\.0\\.1:${port}`)
        );
        const get = (route: string) =>
          fetch("http://127.0.0.1:" + port + route);
        assert.equal((await get("/b/demo")).status, 200);
        assert.equal((await get("/b/a/b")).status, 404);
        // execve replaces the CLI. The fallback keeps it as the server's parent.
        const children = spawnSync("pgrep", ["-P", String(child.pid)], {
          encoding: "utf8",
        }).stdout.trim();
        assert.equal(!!children, mode !== "execve", log);

        const exit = once(child, "exit");
        if (signal === "SIGINT") process.kill(-child.pid!, signal);
        else child.kill(signal);
        // An interrupted fallback reports 130. The exec'd server exits cleanly.
        assert.equal((await exit)[0], mode === "execve" ? 0 : 130, log);
        await assert.rejects(get("/"));
      }
    );
  }

  test(
    name + " serve fallback passes on the server's failure",
    { timeout: 30_000 },
    async (t) => {
      const dir = checkout();
      build(dir);
      const hook = join(dir, "preload.mjs");
      writeFileSync(hook, "delete process.execve;");
      const taken = createServer().listen(0, "127.0.0.1");
      t.after(() => taken.close());
      await once(taken, "listening");
      const address = taken.address();
      if (!address || typeof address === "string") throw Error("No port");
      const result = spawnSync(
        runtime,
        [
          name === "bun" ? "--preload" : "--import",
          hook,
          join(dir, "cli.ts"),
          "serve",
          "--port",
          String(address.port),
          "--project",
          dir,
        ],
        { encoding: "utf8", env: { ...env, HOME: dir } }
      );
      assert.equal(result.status, 1, result.stderr);
      assert.match(result.stderr, /Could not start Folio/);
    }
  );

  test(
    name + " pair posts a same-origin request and explains each failure",
    async (t) => {
      let seen:
        | {
            url?: string | undefined;
            method?: string | undefined;
            headers: IncomingHttpHeaders;
            body: string;
          }
        | undefined;
      let status = 200;
      let reply = JSON.stringify({
        url: "https://mac.example.ts.net:8443",
        code: "0123456789abcdef",
      });
      const host = createServer((req, res) => {
        let body = "";
        req.setEncoding("utf8");
        req.on("data", (chunk) => {
          body += chunk;
        });
        req.on("end", () => {
          seen = {
            url: req.url,
            method: req.method,
            headers: req.headers,
            body,
          };
          res.writeHead(status);
          res.end(reply);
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
          const child = spawn(
            runtime,
            [join(root, "cli.ts"), "pair", "--port", port],
            { env }
          );
          let text = "";
          child.stdout.on("data", (chunk) => (text += chunk));
          child.stderr.on("data", (chunk) => (text += chunk));
          child.on("close", (code) => done({ code, text }));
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

      status = 503;
      reply = JSON.stringify({ error: "Phone access is off" });
      const refused = await pair();
      assert.equal(refused.code, 1);
      assert.match(refused.text, /Phone access is off/);

      for (const [code, body] of [
        [200, "<html>Another app</html>"],
        [200, '{"unexpected":true}'],
        [404, '{"error":"Not found"}'],
      ] as const) {
        status = code;
        reply = body;
        const odd = await pair();
        assert.equal(odd.code, 1);
        assert.match(
          odd.text,
          new RegExp(`did not return a pairing code \\(HTTP ${code}\\)`)
        );
        assert.doesNotMatch(odd.text, /No Folio answered/);
      }

      host.closeAllConnections();
      host.close();
      await once(host, "close");
      const down = await pair();
      assert.equal(down.code, 1);
      assert.match(down.text, /No Folio answered/);
    }
  );
}

test(
  "service installs, reports, restarts and uninstalls under a throwaway label",
  {
    skip:
      (process.env.FOLIO_TEST_LAUNCHD !== "1" &&
        "set FOLIO_TEST_LAUNCHD=1 to load a disposable LaunchAgent") ||
      (process.platform !== "darwin" && "launchd is macOS only"),
  },
  async (t) => {
    const home = scratch();
    const project = scratchProject();
    const port = await freePort();
    const label = "dev.folio.test." + process.pid;
    const secret = "folio-test-secret-" + process.pid;
    const run = (...args: string[]) =>
      folio(process.execPath, ["service", ...args, "--label", label], {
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
