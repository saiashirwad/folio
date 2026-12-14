import { resolve } from "node:path";

import { Effect, Fiber } from "effect";

import { http } from "./src/server/http.ts";
import { remote } from "./src/server/remote.ts";
import { createRuns } from "./src/server/runs.ts";
import { workspace } from "./src/server/workspace.ts";

const port = Number(process.env.PORT || 4317);
const loopback = "127.0.0.1";
const origin = "http://" + loopback + ":" + port;
const project = resolve(process.env.FOLIO_PROJECT || process.cwd());
const runs = createRuns(project);
const phone = process.argv.includes("--phone");
const store = workspace(project);
const gateway = phone ? remote({ project, store, runs }, port) : undefined;
const local = http({
  project,
  origin,
  store,
  runs,
  ...(gateway && { pairCode: gateway.pairCode }),
});
let stopRemote: Effect.Effect<void> = Effect.void;
function shutdown() {
  local.close();
  Effect.runCallback(
    Effect.all([stopRemote, runs.shutdown()], { concurrency: "unbounded" }),
    { onExit: () => process.exit() }
  );
}
process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
local.once("error", (error) => {
  console.error("Could not start Folio at " + origin + ": " + error.message);
  process.exitCode = 1;
});
try {
  // Before listening, so a server without the project never takes a request.
  store.own();
  local.listen(port, loopback, () => {
    store.recover();
    runs.drain(store);
    console.log("Folio at " + origin + " · " + project);
    if (gateway) stopRemote = Fiber.interrupt(Effect.runFork(gateway.serve));
  });
} catch (error) {
  local.emit("error", error);
}
