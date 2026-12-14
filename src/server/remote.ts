import { once } from "node:events";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect, Schema, Schedule, Stream } from "effect";
import { ChildProcess } from "effect/process";

import { http } from "./http.ts";
import { pairing } from "./pair.ts";

const status = Schema.fromJsonString(
  Schema.Struct({
    BackendState: Schema.Literal("Running"),
    Self: Schema.Struct({ DNSName: Schema.String }),
  })
);

export function remote(
  options: Pick<Parameters<typeof http>[0], "project" | "runs" | "store">
) {
  let current: { url: string; auth: ReturnType<typeof pairing> } | undefined;
  const pairCode = () =>
    current && { url: current.url, code: current.auth.rotate() };
  const connect = Effect.gen(function* () {
    const check = yield* ChildProcess.make("tailscale", ["status", "--json"], {
      stderr: "ignore",
    });
    const raw = yield* check.stdout.pipe(Stream.decodeText(), Stream.mkString);
    const info = yield* Schema.decodeEffect(status)(raw);
    const name = info.Self.DNSName.replace(/\.$/, "");
    if (!/^[a-z0-9.-]+$/i.test(name))
      return yield* Effect.fail(Error("No DNS name"));
    const url = "https://" + name + ":8443";
    const auth = pairing();
    const gateway = http({ ...options, origin: url, auth });
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        current = undefined;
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
      ["serve", "--https=8443", "http://127.0.0.1:" + address.port],
      { stdout: "inherit", stderr: "inherit", forceKillAfter: "2 seconds" }
    );
    current = { url, auth };
    console.log(
      "Phone gateway: " +
        url +
        ". Open Folio on the Mac first. Run bun cli.ts pair to get a code."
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
          "Phone gateway unavailable. Check Tailscale and port 8443. Retrying in 30 seconds."
        )
      )
    ),
    Effect.retry({ schedule: Schedule.spaced("30 seconds") }),
    Effect.provide(NodeServices.layer)
  );
  return { serve, pairCode };
}
