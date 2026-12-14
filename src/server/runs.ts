import { Cause, Data, Effect, Exit, Fiber, Option, Schedule } from "effect";

import type { Answer, Start } from "../domain/contract.ts";
import { run } from "./runner.ts";
import type { workspace } from "./workspace.ts";

type Store = ReturnType<typeof workspace>;
type Job = {
  // The CLI. Stop and shutdown interrupt it.
  agent: Fiber.Fiber<Answer, Error>;
  // Saves the outcome. Never interrupted, so a stopped run is still recorded.
  saved: Fiber.Fiber<void, unknown>;
};

class KeepError extends Data.TaggedError("KeepError")<{
  message: string;
  cause: unknown;
}> {}

function failure(cause: Cause.Cause<Error>) {
  if (Cause.hasInterrupts(cause)) return "Stopped.";
  const error = Cause.squash(cause);
  return (error instanceof Error ? error.message : String(error)).slice(-1800);
}

// Runs outlive connections. Only Stop or host shutdown interrupts one.
// SQLite holds the queue. At most `limit` jobs leave it at a time.
export function createRuns(project: string, limit = 4) {
  const jobs = new Map<string, Job>();
  let closing = false;
  // A busy or failing database is retried for as long as the host stays up.
  // Shutdown allows one more attempt, then leaves the job for recovery.
  const persist = (what: string, write: () => void) => {
    let logged = false;
    return Effect.try(write).pipe(
      Effect.tapError((e) => {
        if (logged) return Effect.void;
        logged = true;
        return Effect.logError(what, e);
      }),
      Effect.retry({
        schedule: Schedule.spaced("1 second"),
        while: () => !closing,
      })
    );
  };
  function drain(store: Store) {
    if (closing || jobs.size >= limit) return;
    for (const input of store.claim(limit - jobs.size)) start(input, store);
  }
  function start(input: typeof Start.Type, store: Store) {
    let worktree: string | undefined;
    const agent = Effect.runFork(
      run(input, project, (path) =>
        Effect.try({
          try: () => {
            worktree = path;
            store.keep(input.runId, path);
          },
          catch: (cause) =>
            new KeepError({ message: "Could not record the worktree.", cause }),
        })
      )
    );
    const saved = Effect.runFork(
      // Yield first: a run can fail before it is listed in `jobs`.
      Effect.yieldNow.pipe(
        Effect.andThen(Fiber.await(agent)),
        Effect.flatMap((exit) => {
          const result = Exit.isSuccess(exit)
            ? exit.value
            : { error: failure(exit.cause), ...(worktree && { worktree }) };
          return persist("Could not persist answer", () =>
            store.finish(input.runId, result)
          );
        }),
        Effect.ensuring(Effect.sync(() => jobs.delete(input.runId)))
      )
    );
    jobs.set(input.runId, { agent, saved });
    // Refill apart from `saved`, so a failed claim never reads as a lost answer.
    saved.addObserver(() => {
      Effect.runFork(
        persist("Could not start queued runs", () => drain(store))
      );
    });
  }
  return {
    drain,
    /** Safe to repeat: a run that already ended reports "stopped". */
    stop: (id: string, store: Store) =>
      Effect.gen(function* () {
        const job = jobs.get(id);
        if (!job) {
          const status = yield* Effect.try(() => store.cancel(id));
          // A "running" job without a fiber here is not ours to stop.
          return status === undefined || status === "running"
            ? "unknown"
            : "stopped";
        }
        yield* Fiber.interrupt(job.agent);
        const saved = yield* Fiber.await(job.saved).pipe(
          Effect.timeoutOption("5 seconds")
        );
        return Option.isSome(saved) && Exit.isSuccess(saved.value)
          ? "stopped"
          : "unsaved";
      }),
    /** Starts nothing further. Queued jobs stay in SQLite for the next host. */
    shutdown: () =>
      Effect.suspend(() => {
        closing = true;
        const active = [...jobs.values()];
        return Fiber.interruptAll(active.map((job) => job.agent)).pipe(
          Effect.andThen(Fiber.awaitAll(active.map((job) => job.saved))),
          Effect.asVoid
        );
      }),
  };
}
