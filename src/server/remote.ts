import { once } from "node:events";
import { fileURLToPath } from "node:url";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect, Schema, Schedule, Stream } from "effect";
import { ChildProcess } from "effect/process";

import { assets } from "./assets.ts";
import { http } from "./http.ts";
import { pairing } from "./pair.ts";

const status = Schema.fromJsonString(
  Schema.Struct({
    BackendState: Schema.Literal("Running"),
    Self: Schema.Struct({ DNSName: Schema.String }),
  })
);

const tcp = Schema.optional(Schema.Record(Schema.String, Schema.Unknown));
const serveStatus = Schema.fromJsonString(
  Schema.Struct({
    TCP: tcp,
    Foreground: Schema.optional(
      Schema.Record(Schema.String, Schema.Struct({ TCP: tcp }))
    ),
  })
);

export function remote(
  options: Pick<Parameters<typeof http>[0], "project" | "runs" | "store">,
  localPort = 4317
) {
  // Outlives gateway retries, so paired phones keep their cookie until Folio restarts.
  const auth = pairing();
  let url: string | undefined;
  const pairCode = () => (url ? { url, code: auth.rotate() } : undefined);
  const connect = Effect.gen(function* () {
    const check = yield* ChildProcess.make("tailscale", ["status", "--json"], {
      stderr: "ignore",
    });
    const raw = yield* check.stdout.pipe(Stream.decodeText(), Stream.mkString);
    const info = yield* Schema.decodeEffect(status)(raw);
    const name = info.Self.DNSName.replace(/\.$/, "");
    if (!/^[a-z0-9.-]+$/i.test(name))
      return yield* Effect.fail(Error("No DNS name"));
    const routes = yield* ChildProcess.make(
      "tailscale",
      ["serve", "status", "--json"],
      { stderr: "ignore" }
    );
    const config = yield* Schema.decodeEffect(serveStatus)(
      yield* routes.stdout.pipe(Stream.decodeText(), Stream.mkString)
    );
    const listeners = [config, ...Object.values(config.Foreground ?? {})];
    const port = [8443, 10000].find((candidate) =>
      listeners.every(
        (listener) => !Object.hasOwn(listener.TCP ?? {}, candidate)
      )
    );
    if (!port)
      return yield* Effect.fail(Error("No available Folio HTTPS port"));
    const origin = "https://" + name + ":" + port;
    const gateway = http({ ...options, origin, auth });
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        url = undefined;
        auth.revokeCode();
        gateway.close();
        gateway.closeAllConnections();
      })
    );
    yield* Effect.tryPromise(async () => {
      gateway.listen(0, "127.0.0.1");
      await once(gateway, "listening");
    });
    const address = gateway.address();
    if (!address || typeof address === "string")
      return yield* Effect.fail(Error("No gateway"));
    const proxy = yield* ChildProcess.make(
      "tailscale",
      ["serve", "--https=" + port, "http://127.0.0.1:" + address.port],
      { stdout: "inherit", stderr: "inherit", forceKillAfter: "2 seconds" }
    );
    url = origin;
    const cli = assets
      ? `"${process.execPath}"`
      : `"${process.execPath}" "${fileURLToPath(new URL("../../cli.ts", import.meta.url))}"`;
    console.log(
      `Phone gateway: ${origin}. Open Folio on the computer first. Run ${cli} pair --port ${localPort} to get a code.`
    );
    if (process.stdin.isTTY && process.stdout.isTTY) {
      const show = () =>
        console.log("Single-use code (10 minutes): " + auth.rotate());
      show();
      process.stdin.on("data", show);
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          process.stdin.off("data", show);
          process.stdin.pause();
        })
      );
    }
    yield* proxy.exitCode;
    return yield* Effect.fail(Error("Serve exited"));
  });
  // A laptop can start up before the VPN. Retry only the private listener.
  const serve = connect.pipe(
    Effect.scoped,
    Effect.tapError(() =>
      Effect.sync(() =>
        console.error(
          "Phone gateway unavailable. Check Tailscale and ports 8443 and 10000. Retrying in 30 seconds."
        )
      )
    ),
    Effect.retry({ schedule: Schedule.spaced("30 seconds") }),
    Effect.provide(NodeServices.layer)
  );
  return { serve, pairCode };
}
