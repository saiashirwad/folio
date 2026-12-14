import { Effect, Fiber, Exit, Cause, Schedule } from "effect";

import type { Answer, Start } from "../domain/contract.ts";
import { run } from "./runner.ts";
import type { workspace } from "./workspace.ts";

// A connection observes a run. Only Stop or host shutdown interrupts its scope.
export function createRuns(project: string) {
  const jobs = new Map<string, Fiber.Fiber<Answer, Error>>();
  function start(
    input: typeof Start.Type,
    store?: ReturnType<typeof workspace>
  ) {
    const existing = jobs.get(input.runId);
    if (existing) return existing;
    const task = run(input, project);
    const job = Effect.runFork(
      store
        ? task.pipe(
            Effect.onExit((exit) => {
              const cause = Exit.isFailure(exit)
                ? Cause.squash(exit.cause)
                : undefined;
              const result = Exit.isSuccess(exit)
                ? exit.value
                : {
                    error: Cause.hasInterrupts(exit.cause)
                      ? "Stopped."
                      : (cause instanceof Error
                          ? cause.message
                          : String(cause)
                        ).slice(-1800),
                  };
              return Effect.try(() => store.finish(input.runId, result)).pipe(
                Effect.tapError((e) =>
                  Effect.logError("Could not persist answer", e)
                ),
                Effect.retry({
                  schedule: Schedule.spaced("1 second"),
                  times: 4,
                }),
                Effect.orDie
              );
            })
          )
        : task
    );
    jobs.set(input.runId, job);
    job.addObserver(() => {
      if (store) {
        jobs.delete(input.runId);
        return;
      }
      // Leave a short reconnect window even if the tab was closed at completion.
      setTimeout(() => jobs.delete(input.runId), 30 * 60_000).unref();
    });
    return job;
  }
  return {
    start,
    drain(store: ReturnType<typeof workspace>) {
      for (const input of store.claim()) start(input, store);
    },
    get: (id: string) => jobs.get(id),
    shutdown: () => Fiber.interruptAll(jobs.values()),
  };
}
