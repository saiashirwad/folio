import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect } from "effect";

import { composer } from "./composer.ts";
import { editor } from "./editor.ts";
import { follower } from "./follower.ts";
import { job } from "./job.ts";
import { outline } from "./outline.ts";
import { history, store } from "./store.ts";
import { sync } from "./sync.ts";
import { live, type Spock, type Trace, verify } from "./verify.ts";

function run(program: Effect.Effect<void, unknown, Spock>) {
  return Effect.runPromise(program.pipe(Effect.provide(live)));
}

await test("project store repairs references after branch removal", () =>
  run(verify("tests/spock/store.spock", store)));

await test("edit history distinguishes restored and retyped content", () =>
  run(verify("tests/spock/history.spock", history)));

await test("Editor commit, cancellation and blur", () =>
  run(verify("tests/spock/editor.spock", editor)));

await test("Composer intents and preview", () =>
  run(verify("tests/spock/composer.spock", composer)));
await test("SQLite follower", () =>
  run(verify("tests/spock/follower.spock", Effect.sync(follower))));
await test("outline movement and zoom", () =>
  run(verify("tests/spock/outline.spock", Effect.sync(outline))));

await test("sync outbox across retries, reloads and restores", () =>
  run(
    verify("tests/spock/sync.spock", Effect.promise(sync), [
      "seen",
      "cursor",
      "receipt",
      "confirmed",
      "view",
    ])
  ));

await test("SQLite job lifecycle", () => run(job));

// A valid prefix makes failure on the fourth line specific to the second answer.
const spec = "tests/spock/job.spock";
const initial = {
  claims: 0,
  owned: true,
  failed: false,
  answers: 0,
  revision: 2,
};
const claimed = { ...initial, claims: 1 };
const done = { ...claimed, owned: false, answers: 1, revision: 3 };
const prefix = [
  { state: initial },
  { action: "claim", state: claimed },
  { action: "finish", state: done },
];

function reject(name: string, events: Trace["events"], expected: RegExp) {
  return assert.rejects(
    run(verify(spec, Effect.succeed([{ name, events }]))),
    expected
  );
}

await test("reject a duplicate answer at the offending step", () =>
  reject(
    "duplicate",
    [...prefix, { action: "finish", state: { ...done, answers: 2 } }],
    /"kind":"diverges","line":4/
  ));

await test("reject a partial observation even when earlier steps cover every field", () =>
  reject(
    "incomplete",
    [...prefix, { action: "replay", state: { answers: 1 } }],
    /Missing .* at line 4/
  ));

await test("reject a suite that silently loses action coverage", () =>
  reject("prefix", prefix, /missed actions: .*cancel/));
