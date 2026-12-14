import { Data, Effect, Result, Schema } from "effect";

import { protocol } from "../../domain/workspace.ts";
import type { Ports } from "../state/store.ts";

const block = (id: string) =>
  document.querySelector<HTMLElement>('[data-block="' + CSS.escape(id) + '"]');

// Every mutating request states the protocol, so the host can refuse old clients.
export const jsonHeaders = {
  "Content-Type": "application/json",
  "X-Folio-Protocol": protocol,
};

class StopError extends Data.TaggedError("StopError")<{
  message: string;
}> {}
const decodeError = Schema.decodeUnknownResult(
  Schema.Struct({ error: Schema.String })
);
export const browserPorts: Ports = {
  stop(runId) {
    return Effect.tryPromise({
      try: (signal) =>
        fetch("/stop", {
          method: "POST",
          headers: jsonHeaders,
          signal,
          body: JSON.stringify({ runId }),
        }),
      catch: () => new StopError({ message: "Connection lost." }),
    }).pipe(
      Effect.flatMap((res) => {
        if (res.ok) return Effect.void;
        return Effect.promise(() => res.json().catch(() => null)).pipe(
          Effect.flatMap((body) => {
            const decoded = decodeError(body);
            return Effect.fail(
              new StopError({
                message: Result.isSuccess(decoded)
                  ? decoded.success.error
                  : "Could not stop this run.",
              })
            );
          })
        );
      })
    );
  },
  confirm: (message) => confirm(message),
  alert: (message) => alert(message),
  reveal(id) {
    requestAnimationFrame(() =>
      block(id)?.scrollIntoView({ block: "nearest" })
    );
  },
  anchor() {
    const rows = [
      ...document.querySelectorAll<HTMLElement>("main .row[data-block]"),
    ];
    const row =
      rows.find(
        (r) =>
          r.classList.contains("active") &&
          r.getBoundingClientRect().top >= 44 &&
          r.getBoundingClientRect().top < innerHeight
      ) ??
      rows.find((r) => r.getBoundingClientRect().bottom > innerHeight * 0.35);
    return row?.dataset.block;
  },
  scrollTop: () => document.querySelector("main")?.scrollTop || 0,
  scrollTo(top) {
    requestAnimationFrame(() =>
      document.querySelector("main")?.scrollTo(0, top)
    );
  },
};
