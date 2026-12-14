import { execFileSync, spawn } from "node:child_process";
import { resolve } from "node:path";
import { Effect } from "effect";
import { createRuns } from "./src/server/runs.ts";
import { http } from "./src/server/http.ts";
import { pairing } from "./src/server/pair.ts";
import { workspace } from "./src/server/workspace.ts";

const port = Number(process.env.PORT || 4317);
const loopback = "127.0.0.1";
const origin = "http://" + loopback + ":" + port;
const project = resolve(process.env.FOLIO_PROJECT || process.cwd());
const runs = createRuns(project);
const phone = process.argv.includes("--phone");
const shared = workspace(project);
const store = phone || shared.read().tree ? shared : undefined;
let remote = "";
if (phone) {
  const status = JSON.parse(
    execFileSync("tailscale", ["status", "--json"], { encoding: "utf8" }),
  );
  const dns = status.Self?.DNSName?.replace(/\.$/, "");
  if (status.BackendState !== "Running" || !dns) {
    console.error(
      "Tailscale is stopped. Connect this Mac to the same tailnet as your phone, then run pnpm phone again.",
    );
    process.exit(1);
  }
  remote = "https://" + dns + ":8443";
}
const local = http({ project, origin, store, runs });
let closePhone = () => {};
async function shutdown() {
  local.close();
  closePhone();
  await Effect.runPromise(runs.shutdown());
  process.exit();
}
process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
local.listen(port, loopback, () => {
  console.log("Folio at " + origin + " · " + project);
  if (!phone) return;
  const auth = pairing();
  const gateway = http({ project, origin: remote, store, auth, runs });
  gateway.listen(0, loopback, () => {
    const address = gateway.address();
    if (!address || typeof address === "string") throw Error("No gateway");
    const proxy = spawn(
      "tailscale",
      ["serve", "--https=8443", "http://" + loopback + ":" + address.port],
      { stdio: "inherit" },
    );
    console.log(
      "Open " +
        origin +
        " on the Mac first. Add " +
        remote +
        " to your phone’s home screen, then open it.",
    );
    const show = () =>
      console.log("Single-use code (10 minutes): " + auth.rotate());
    show();
    console.log("Press Enter for a new code. Ctrl+C stops phone access.");
    process.stdin.on("data", show);
    closePhone = () => {
      gateway.close();
      proxy.off("exit", shutdown);
      proxy.kill();
    };
    proxy.once("exit", shutdown);
  });
});
