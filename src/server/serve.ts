import { once } from "node:events";

import { Data, Effect } from "effect";

import { http } from "./http.ts";
import { remote } from "./remote.ts";
import { createRuns } from "./runs.ts";
import { workspace } from "./workspace.ts";

class StartupError extends Data.TaggedError("StartupError")<{
  message: string;
  cause: unknown;
}> {}

export const serveProject = Effect.fn("serveProject")(
  function* (project: string, port: number, phone: boolean) {
    const origin = "http://127.0.0.1:" + port;
    const store = yield* Effect.acquireRelease(
      Effect.try(() => workspace(project)),
      (db) => Effect.sync(() => db.close())
    );
    yield* Effect.try(() => store.own());
    const runs = createRuns(project);
    yield* Effect.addFinalizer(() => runs.shutdown());
    const gateway = phone ? remote({ project, store, runs }, port) : undefined;
    const local = http({
      project,
      origin,
      store,
      runs,
      ...(gateway && { pairCode: gateway.pairCode }),
    });
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        local.close();
        local.closeAllConnections();
      })
    );
    yield* Effect.tryPromise(async () => {
      local.listen(port, "127.0.0.1");
      await once(local, "listening");
    });
    yield* Effect.try(() => {
      store.recover();
      runs.drain(store);
    });
    console.log("Folio at " + origin + " · " + project);
    if (gateway) yield* Effect.forkScoped(gateway.serve);
    return yield* Effect.never;
  },
  Effect.scoped,
  Effect.mapError(
    ({ cause }) =>
      new StartupError({
        message:
          cause instanceof Error ? cause.message : "Server startup failed.",
        cause,
      })
  )
);
