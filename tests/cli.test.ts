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
  HOME: tempDir("folio-cli-home-"),
  // The real Node first, so a version-manager shim does not depend on HOME.
  PATH: dirname(process.execPath) + ":" + process.env.PATH,
};
function folio(
  runtime: string,
  args: string[],
  { cwd = root, ...extra }: Record<string, string> = {}
) {
  const result = spawnSync(
    runtime,
    runtime === process.env.FOLIO_TEST_BINARY
      ? args
      : [join(cwd, "cli.ts"), ...args],
    {
      encoding: "utf8",
      timeout: 30_000,
      killSignal: "SIGKILL",
      env: { ...env, ...extra },
    }
  );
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
// Deliberately omit server.ts: both runtimes serve directly from cli.ts.
// A missing dist/ tests the source checkout before a build.
function checkout() {
  const dir = scratch();
  for (const entry of ["cli.ts", "package.json", "src"])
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

test("service arguments support a source checkout and standalone Folio", () => {
  const service = {
    label: "dev.folio.test",
    project: "/work/a&b <c>",
    port: 5123,
    path: "/shims:/usr/bin",
  };
  const source = plist({
    ...service,
    executable: "/opt/node",
    cli: "/app/cli.ts",
    phone: true,
  });
  const binary = plist({ ...service, executable: "/opt/folio", phone: false });
  const project = "/work/a&amp;b &lt;c&gt;";
  const args = (xml: string) => {
    const list = xml.match(/<key>ProgramArguments<\/key><array>(.*?)<\/array>/);
    assert.ok(list);
    return Array.from(
      list[1].matchAll(/<string>(.*?)<\/string>/g),
      (arg) => arg[1]
    );
  };
  const flags = ["serve", "--project", project, "--port", "5123"];
  assert.deepEqual(args(source), [
    "/opt/node",
    "/app/cli.ts",
    ...flags,
    "--phone",
  ]);
  assert.deepEqual(args(binary), ["/opt/folio", ...flags]);
  for (const text of [source, binary]) {
    assert.match(
      text,
      /<dict><key>PATH<\/key><string>\/shims:\/usr\/bin<\/string><key>PORT<\/key><string>5123<\/string><key>FOLIO_PROJECT<\/key><string>\/work\/a&amp;b &lt;c&gt;<\/string><\/dict>/
    );
    assert.doesNotMatch(text, /StandardOutPath/);
  }
});

test("status reads state, pid and settings from launchctl print", () => {
  const print =
    "gui/501/dev.folio.test = {\n\tstate = running\n\targuments = {\n\t\t/opt/node\n\t\t/app/cli.ts\n\t\tserve\n\t\t--project\n\t\t/work/a b\n\t\t--port\n\t\t5123\n\t\t--phone\n\t}\n\tenvironment = {\n\t\tPORT => 5123\n\t\tFOLIO_PROJECT => /work/a b\n\t}\n\tpid = 42\n}\n";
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

  test(name + " serve requires a built web app in a source checkout", () => {
    const dir = checkout();
    const unbuilt = folio(runtime, ["serve", "--project", dir], {
      cwd: dir,
      HOME: dir,
    });
    assert.equal(unbuilt.code, 1, unbuilt.text);
    assert.match(unbuilt.text, /web app is not built/);
  });

  for (const signal of ["SIGTERM", "SIGINT"] as const) {
    test(
      `${name} serves the requested project in process and stops on ${signal}`,
      { timeout: 30_000 },
      async (t) => {
        const dir = checkout();
        build(dir);
        const home = scratch();
        const port = await freePort();
        const origin = "http://127.0.0.1:" + port;
        const child = spawn(
          runtime,
          [
            join(dir, "cli.ts"),
            "serve",
            "--port",
            String(port),
            "--project",
            dir,
          ],
          {
            env: { ...env, HOME: home },
          }
        );
        t.after(() => {
          if (child.exitCode === null && child.signalCode === null)
            child.kill("SIGKILL");
        });
        let log = "";
        for (const stream of [child.stdout, child.stderr])
          stream.on("data", (chunk) => (log += chunk));
        const exit = once(child, "exit");
        assert.equal(await answers(port), 200, log);
        assert.ok(log.includes("Folio at " + origin), log);
        const get = (route: string) => fetch(origin + route);
        assert.deepEqual(await (await get("/project")).json(), {
          project: dir,
        });
        assert.equal(
          await (await get("/b/demo")).text(),
          "<title>Folio</title>"
        );
        assert.equal((await get("/b/a/b")).status, 404);
        child.kill(signal);
        // NodeRuntime interrupts the root Effect and waits for its finalizers.
        assert.deepEqual(await exit, [130, null], log);
        await assert.rejects(get("/"));
      }
    );
  }

  test(
    name + " serve reports a port already in use",
    { timeout: 30_000 },
    async (t) => {
      const dir = checkout();
      build(dir);
      const taken = createServer().listen(0, "127.0.0.1");
      t.after(() => taken.close());
      await once(taken, "listening");
      const address = taken.address();
      if (!address || typeof address === "string") throw Error("No port");
      const result = folio(
        runtime,
        ["serve", "--port", String(address.port), "--project", dir],
        { cwd: dir, HOME: dir }
      );
      assert.equal(result.code, 1, result.text);
      assert.match(result.text, /Could not start Folio/);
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
      folio(
        process.env.FOLIO_TEST_BINARY || process.execPath,
        ["service", ...args, "--label", label],
        {
          HOME: home,
          FOLIO_TEST_TOKEN: secret,
        }
      );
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
