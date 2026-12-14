import { once } from "node:events";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { Effect } from "effect";

import { http } from "../src/server/http.ts";
import { createRuns } from "../src/server/runs.ts";
import { workspace } from "../src/server/workspace.ts";

// A real Folio host that cannot reach your data or agents: throwaway SQLite, an
// ephemeral port and a PATH whose only `codex` and `opencode` are fakes that
// wait for the test to answer. It needs a built app in dist/.
export async function disposableFolio() {
  const dir = mkdtempSync(join(tmpdir(), "folio-smoke-"));
  const bin = join(dir, "bin"),
    calls = join(dir, "calls");
  for (const path of [bin, calls]) mkdirSync(path);
  const fake = `#!/bin/sh
call=$(mktemp -d "${calls}/XXXXXX")
case "$0" in
  */opencode) for last; do :; done; printf '%s' "$last" > "$call/input" ;;
  *) cat > "$call/input" ;;
esac
echo "\${0##*/}" > "$call/cli"
mv "$call/input" "$call/prompt"
while ! test -f "$call/reply"; do sleep 0.03; done
cat "$call/reply"
`;
  for (const name of ["codex", "opencode"])
    writeFileSync(join(bin, name), fake, { mode: 0o755 });
  process.env.PATH = bin + ":/usr/bin:/bin";
  process.env.HOME = dir;

  const probe = createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const address = probe.address();
  if (!address || typeof address === "string") throw Error("No port");
  await probe[Symbol.asyncDispose]();
  const { port } = address;
  const origin = "http://127.0.0.1:" + port;

  async function serve(data: string) {
    const store = workspace(dir, data);
    const runs = createRuns(dir);
    const server = http({ origin, project: dir, store, runs });
    server.listen(port, "127.0.0.1");
    await once(server, "listening");
    return {
      store,
      async close() {
        await Effect.runPromise(runs.shutdown());
        server.closeAllConnections();
        await server[Symbol.asyncDispose]();
        store.close();
      },
    };
  }
  let host = await serve(dir);
  const seen = new Set<string>();

  return {
    origin,
    project: dir,
    get store() {
      return host.store;
    },
    started: () => readdirSync(calls).length,
    // The next agent run the host started, held until the test replies.
    async agent() {
      for (let tries = 0; tries < 300; tries++) {
        const id = readdirSync(calls).find(
          (name) => !seen.has(name) && existsSync(join(calls, name, "prompt"))
        );
        if (!id) {
          await sleep(30);
          continue;
        }
        seen.add(id);
        const call = join(calls, id);
        const cli = readFileSync(join(call, "cli"), "utf8").trim();
        return {
          cli,
          prompt: readFileSync(join(call, "prompt"), "utf8"),
          reply(text: string) {
            const event =
              cli === "codex"
                ? {
                    type: "item.completed",
                    item: {
                      type: "agent_message",
                      phase: "final_answer",
                      text,
                    },
                  }
                : { type: "text", part: { text } };
            writeFileSync(join(call, "draft"), JSON.stringify(event) + "\n");
            renameSync(join(call, "draft"), join(call, "reply"));
          },
        };
      }
      throw Error("No agent run started");
    },
    // Same address and project, empty database: only browsers still have the sessions.
    async reset() {
      await host.close();
      host = await serve(mkdtempSync(join(dir, "db-")));
    },
    async close() {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
