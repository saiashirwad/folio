import { fileURLToPath } from "node:url";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { Console, Context, Effect, Layer, Schema, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

export interface Trace {
  readonly name: string;
  readonly events: readonly {
    readonly action?: string | undefined;
    readonly args?: readonly string[];
    readonly state: object;
  }[];
}

const strings = Schema.Array(Schema.String);
const report = Schema.fromJsonString(
  Schema.Struct({
    outcome: Schema.Struct({ kind: Schema.Literal("matches") }),
    coverage: Schema.Struct({
      actions: strings,
      leaf_actions: strings,
      spec_fields: strings,
    }),
  })
);

// Only replay inputs, never predicted states. These drivers use parameterless actions.
const step = Schema.Struct({ action: Schema.String, args: Schema.Tuple([]) });
const generated = Schema.fromJsonString(
  Schema.Struct({
    opportunities: Schema.Array(
      Schema.Struct({
        replay: Schema.optional(
          Schema.Struct({
            expected: Schema.Literals(["allowed", "refused"]),
            prefix: Schema.Array(step),
            trigger: step,
          })
        ),
      })
    ),
  })
);

// disposableFolio restricts PATH to fake provider CLIs. Resolve the pinned
// Node entry point directly so the browser suite can keep that isolation.
const cli = fileURLToPath(import.meta.resolve("spock-cli/bin/spock"));

const make = Effect.gen(function* () {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  function run(args: string[], input = "") {
    return Effect.gen(function* () {
      const child = yield* spawner.spawn(
        ChildProcess.make(process.execPath, [cli, ...args], {
          stdin: Stream.make(new TextEncoder().encode(input)),
          stderr: "inherit",
        })
      );
      const output = yield* child.stdout.pipe(
        Stream.decodeText(),
        Stream.mkString
      );
      const code = yield* child.exitCode;
      if (code !== 0)
        return yield* Effect.fail(
          Error(`spock ${args.join(" ")} exited ${code}\n${output}\n${input}`)
        );
      return output;
    }).pipe(Effect.scoped, Effect.timeout("30 seconds"));
  }

  function check(spec: string) {
    return run(["check", spec, "--no-cache"]).pipe(
      Effect.flatMap((out) => Console.log(out.trim()))
    );
  }

  function generate<A extends string>(spec: string, actions: readonly A[]) {
    return Effect.gen(function* () {
      const output = yield* run(["generate", spec, "--search", "--json"]);
      const { opportunities } = yield* Schema.decodeEffect(generated)(output);
      const decode = Schema.decodeUnknownEffect(Schema.Literals(actions));
      // Different model writes can share a witness. Refused triggers may
      // cross a model bound, so they are not valid application inputs.
      const schedules = new Map<string, A[]>();
      for (const { replay } of opportunities) {
        if (replay?.expected !== "allowed") continue;
        const steps = yield* Effect.forEach(
          [...replay.prefix, replay.trigger],
          ({ action }) => decode(action.replace(/^State::/, ""))
        );
        schedules.set(steps.join(" → "), steps);
      }
      if (!schedules.size)
        return yield* Effect.fail(Error("No generated schedules for " + spec));
      return schedules;
    });
  }

  function trace(spec: string, sample: Trace, intermittent: readonly string[]) {
    return Effect.gen(function* () {
      const { events } = sample;
      if (
        events.length < 2 ||
        events[0].action !== undefined ||
        events.slice(1).some((e) => !e.action)
      )
        return yield* Effect.fail(
          Error("Expected an initial state followed by named steps")
        );
      const input =
        events.map((event) => JSON.stringify(event)).join("\n") + "\n";
      const result = yield* run(
        ["trace", spec, "-", "--require-all-fields", "--json"],
        input
      );
      const { coverage } = yield* Schema.decodeEffect(report)(result);
      // Private sync fields are visible only at certain request boundaries.
      // The CLI still requires every field at least once per trace.
      for (const [i, event] of events.entries()) {
        for (const field of coverage.spec_fields) {
          if (
            !intermittent.includes(field) &&
            Reflect.get(event.state, field) === undefined
          )
            return yield* Effect.fail(
              Error(`Missing ${field} at line ${i + 1}`)
            );
        }
      }
      return coverage;
    }).pipe(
      Effect.mapError((error) =>
        Error(`${spec} / ${sample.name}: ${String(error)}`, { cause: error })
      )
    );
  }

  return { check, generate, trace };
});

export class Spock extends Context.Service<
  Spock,
  Effect.Success<typeof make>
>()("folio/test/Spock") {}
export const live = Layer.effect(Spock, make).pipe(
  Layer.provide(NodeServices.layer)
);

export function verify(
  spec: string,
  observe: Effect.Effect<readonly Trace[], unknown, Spock>,
  intermittent: readonly string[] = []
) {
  return Effect.gen(function* () {
    const spock = yield* Spock;
    yield* spock.check(spec);
    const samples = yield* observe;
    if (!samples.length)
      return yield* Effect.fail(Error(`No traces for ${spec}`));
    const missing = new Set<string>();
    const seen = new Set<string>();
    for (const sample of samples) {
      const coverage = yield* spock.trace(spec, sample, intermittent);
      for (const action of coverage.leaf_actions) missing.add(action);
      for (const action of coverage.actions) seen.add(action);
      yield* Console.log(
        `  ${sample.name} — ${sample.events.length} observations`
      );
    }
    for (const action of seen) missing.delete(action);
    if (missing.size)
      return yield* Effect.fail(
        Error(`${spec} missed actions: ${[...missing].join(", ")}`)
      );
  });
}
