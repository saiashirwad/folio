import { Data, Effect, Schema, Schedule } from "effect";

import { Ask } from "../../domain/contract.ts";
import type { Ports } from "../state/store.ts";

const block = (id: string) =>
  document.querySelector<HTMLElement>('[data-block="' + CSS.escape(id) + '"]');

class ConnectionError extends Data.TaggedError("ConnectionError")<{
  message: string;
  cause: unknown;
}> {}
function post(path: string, data: unknown) {
  return Effect.tryPromise({
    try: async (signal) => {
      const res = await fetch(path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal,
        body: JSON.stringify(data),
      });
      return { status: res.status, body: await res.json() };
    },
    catch: (cause) =>
      new ConnectionError({ message: "Connection lost.", cause }),
  });
}
export const browserPorts: Ports = {
  ask(runId, request) {
    // Only repeat the observation, never the command.
    const resume = post("/result", { runId }).pipe(
      Effect.retry({ schedule: Schedule.spaced("3 seconds") })
    );
    return (
      request
        ? post("/ask", { ...request, runId }).pipe(Effect.catch(() => resume))
        : resume
    ).pipe(
      Effect.flatMap(({ status, body }) =>
        status === 200
          ? Schema.decodeUnknownEffect(Ask.output)(body)
          : Schema.decodeUnknownEffect(Ask.failure)(body).pipe(
              Effect.flatMap(({ error }) => Effect.fail(Error(error)))
            )
      )
    );
  },
  stop(runId) {
    return post("/stop", { runId }).pipe(
      Effect.flatMap(({ status }) =>
        status === 409 || status === 200
          ? Effect.void
          : Effect.fail(Error("Could not stop this run."))
      )
    );
  },
  confirm: (message) => confirm(message),
  alert: (message) => alert(message),
  reveal(id) {
    requestAnimationFrame(() =>
      block(id)?.scrollIntoView({ block: "nearest" })
    );
  },
  scrollTop: () => document.querySelector("main")?.scrollTop || 0,
  scrollTo(top) {
    requestAnimationFrame(() =>
      document.querySelector("main")?.scrollTo(0, top)
    );
  },
};
