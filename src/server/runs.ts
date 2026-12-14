import { Effect, Fiber, Exit, Cause, Schedule } from "effect";

import type { Answer, Start } from "../domain/contract.ts";
import { run } from "./runner.ts";
import type { workspace } from "./workspace.ts";

// Runs outlive connections. Only Stop or host shutdown interrupts one.
export function createRuns(project: string) {
  const jobs = new Map<string, Fiber.Fiber<Answer, Error>>();
  function start(
    input: typeof Start.Type,
    store: ReturnType<typeof workspace>
  ) {
    const job = Effect.runFork(
      run(input, project).pipe(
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
    );
    jobs.set(input.runId, job);
    job.addObserver(() => jobs.delete(input.runId));
  }
  return {
    drain(store: ReturnType<typeof workspace>) {
      for (const input of store.claim()) start(input, store);
    },
    get: (id: string) => jobs.get(id),
    shutdown: () => Fiber.interruptAll(jobs.values()),
  };
}
