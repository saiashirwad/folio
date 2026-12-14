import { Data, Effect } from "effect";

import type { Ports } from "../state/store.ts";

const block = (id: string) =>
  document.querySelector<HTMLElement>('[data-block="' + CSS.escape(id) + '"]');

class StopError extends Data.TaggedError("StopError")<{
  message: string;
}> {}
export const browserPorts: Ports = {
  stop(runId) {
    return Effect.tryPromise({
      try: (signal) =>
        fetch("/stop", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal,
          body: JSON.stringify({ runId }),
        }),
      catch: () => new StopError({ message: "Connection lost." }),
    }).pipe(
      Effect.filterOrFail(
        (res) => res.ok,
        () => new StopError({ message: "Could not stop this run." })
      ),
      Effect.asVoid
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
