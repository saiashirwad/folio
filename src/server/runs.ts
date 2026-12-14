import { Effect, Fiber } from "effect";

import type { Answer, Start } from "../domain/contract.ts";
import { run } from "./runner.ts";

// A connection observes a run. Only Stop or host shutdown interrupts its scope.
export function createRuns(project: string) {
  const jobs = new Map<string, Fiber.Fiber<Answer, Error>>();
  return {
    start(input: typeof Start.Type) {
      const existing = jobs.get(input.runId);
      if (existing) return existing;
      const job = Effect.runFork(run(input, project));
      jobs.set(input.runId, job);
      job.addObserver(() => {
        // Leave a short reconnect window even if the tab was closed at completion.
        setTimeout(() => jobs.delete(input.runId), 30 * 60_000).unref();
      });
      return job;
    },
    get: (id: string) => jobs.get(id),
    shutdown: () => Fiber.interruptAll(jobs.values()),
  };
}
