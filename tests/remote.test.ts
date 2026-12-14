import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { request } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";

import { Effect } from "effect";
import { TestClock } from "effect/testing";

import { remote } from "../src/server/remote.ts";
import { createRuns } from "../src/server/runs.ts";
import { workspace } from "../src/server/workspace.ts";

for (const [online, occupied, port] of [
  [false, [], 0],
  [true, [], 8443],
  [true, [8443], 10000],
  [true, [8443, 10000], 0],
] as const) {
  test(
    "Local access with Tailscale " +
      (online ? "running, occupied ports " + occupied.join(",") : "stopped"),
    { timeout: 15000 },
    async (t) => {
      const tmp = mkdtempSync(join(tmpdir(), "folio-remote-"));
      t.after(() => rmSync(tmp, { recursive: true, force: true }));
      const listener = createServer().listen(0, "127.0.0.1");
      await once(listener, "listening");
      const address = listener.address();
      assert.ok(address && typeof address !== "string");
      const origin = "http://127.0.0.1:" + address.port;
      await listener[Symbol.asyncDispose]();
      writeFileSync(
        join(tmp, "tailscale"),
        `#!/bin/sh
if [ "$1" = status ]; then
  echo '{"BackendState":"${online ? "Running" : "Stopped"}","Self":{"DNSName":"mac.example.ts.net."}}'
  exit
fi
if [ "$2" = status ]; then
  echo '${JSON.stringify({ TCP: occupied.length ? { 8443: { HTTPS: true } } : {}, Foreground: occupied.length === 2 ? { other: { TCP: { 10000: { HTTPS: true } } } } : {} })}'
  exit
fi
[ "$2" = "--https=${port}" ] || exit 1
exec sleep 20
`,
        { mode: 0o755 }
      );
      const child = spawn(process.execPath, ["server.ts", "--phone"], {
        env: {
          ...process.env,
          PORT: String(address.port),
          HOME: tmp,
          FOLIO_PROJECT: tmp,
          PATH: tmp + ":" + process.env.PATH,
        },
      });
      t.after(async () => {
        if (child.exitCode === null && child.signalCode === null) {
          const exit = once(child, "exit");
          child.kill();
          await exit;
        }
      });
      let log = "";
      for (const stream of [child.stdout, child.stderr])
        stream.on("data", (chunk) => {
          log += chunk;
        });
      for (
        let i = 0;
        i < 150 &&
        !log.includes(port ? "Phone gateway:" : "gateway unavailable");
        i++
      )
        await sleep(50);
      assert.match(log, port ? /Phone gateway:/ : /gateway unavailable/);
      if (port) assert.ok(log.includes("pair --port " + address.port));
      const code = (from = origin) =>
        fetch(origin + "/pair-code", {
          method: "POST",
          headers: { origin: from, "content-type": "application/json" },
          body: "{}",
        });
      assert.equal((await code("https://other.example")).status, 403);
      const result = await code();
      assert.equal(result.status, port ? 200 : 503);
      if (port) {
        const data = await result.json();
        assert.equal(data.url, "https://mac.example.ts.net:" + port);
        assert.match(data.code, /^[a-f0-9]{16}$/);
        assert.ok(!log.includes(data.code));
        assert.notEqual((await (await code()).json()).code, data.code);
      }
      assert.equal((await fetch(origin + "/project")).status, 200);
    }
  );
}

async function until(done: () => boolean) {
  for (let tries = 0; tries < 200 && !done(); tries++) await sleep(25);
  assert.ok(done(), "Timed out waiting for the fake Tailscale");
}

test("a paired phone stays paired when Serve drops and reconnects", async (t) => {
  const tmp = mkdtempSync(join(tmpdir(), "folio-reconnect-"));
  const path = process.env.PATH;
  const store = workspace(tmp, tmp);
  const runs = createRuns(tmp);
  t.after(async () => {
    process.env.PATH = path;
    await Effect.runPromise(runs.shutdown());
    store.close();
    rmSync(tmp, { recursive: true, force: true });
  });
  // The first Serve exits once "drop" exists. The retry stays up.
  writeFileSync(
    join(tmp, "tailscale"),
    `#!/bin/sh
dir='${tmp}'
if [ "$1" = status ]; then
  echo '{"BackendState":"Running","Self":{"DNSName":"mac.example.ts.net."}}'
elif [ "$2" = status ]; then
  echo '{}'
else
  echo "$3" >> "$dir/targets"
  if [ ! -e "$dir/dropped" ]; then
    while [ ! -e "$dir/drop" ]; do sleep 0.05; done
    touch "$dir/dropped"
    exit 1
  fi
  exec sleep 20
fi
`,
    { mode: 0o755 }
  );
  process.env.PATH = tmp + ":" + path;
  const gateway = remote({
    project: tmp,
    store,
    runs,
  });
  const targets = () =>
    existsSync(join(tmp, "targets"))
      ? readFileSync(join(tmp, "targets"), "utf8").trim().split("\n")
      : [];
  // fetch cannot set Host, which the gateway checks against its tailnet name.
  const send = (route: string, cookie = "", code?: string) =>
    new Promise<{ status?: number; cookie?: string }>((done, reject) => {
      const host = "mac.example.ts.net:8443";
      const req = request(
        targets().at(-1) + route,
        {
          method: code ? "POST" : "GET",
          headers: { host, origin: "https://" + host, cookie },
        },
        (res) => {
          res.resume();
          done({
            status: res.statusCode,
            cookie: res.headers["set-cookie"]?.[0]?.split(";")[0],
          });
        }
      );
      req.on("error", reject);
      req.end(code && "code=" + code);
    });
  await Effect.runPromise(
    Effect.gen(function* () {
      yield* Effect.forkScoped(gateway.serve);
      const { cookie, unused } = yield* Effect.promise(async () => {
        await until(() => !!gateway.pairCode() && targets().length === 1);
        const paired = await send("/pair", "", gateway.pairCode()!.code);
        assert.equal(paired.status, 303);
        assert.equal((await send("/project", paired.cookie)).status, 200);
        const pendingCode = gateway.pairCode()!.code;
        writeFileSync(join(tmp, "drop"), "");
        return { cookie: paired.cookie!, unused: pendingCode };
      });
      for (let i = 0; i < 100 && targets().length < 2; i++) {
        yield* TestClock.adjust("30 seconds");
        yield* Effect.promise(() => sleep(25));
      }
      yield* Effect.promise(async () => {
        assert.equal(targets().length, 2);
        assert.equal((await send("/pair", "", unused)).status, 403);
        assert.equal((await send("/project", cookie)).status, 200);
        assert.equal((await send("/project")).status, 401);
      });
    }).pipe(Effect.scoped, Effect.provide(TestClock.layer()))
  );
});
