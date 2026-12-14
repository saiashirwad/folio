import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";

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
      assert.equal((await fetch(origin + "/b/demo")).status, 200);
      assert.equal((await fetch(origin + "/b/a/b")).status, 404);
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
