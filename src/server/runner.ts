import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, relative, resolve } from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect, Result, Schema, Stream } from "effect";
import { ChildProcess } from "effect/process";

import {
  type RequestData,
  type Answer,
  providers,
  resolveModel,
} from "../domain/contract.ts";
import { withTools, visualNames } from "./tools.ts";

const GO_AGENT = "folio-read";

// OpenCode resolves permissions last-match-wins and appends agent rules after the user's global
// ones, so this agent stays read-only even when the user config allows everything.
const rule = (action: string, resource: string, effect: "allow" | "deny") => ({
  action,
  resource,
  effect,
});
export const GO_CONFIG = {
  agents: {
    [GO_AGENT]: {
      mode: "primary",
      description: "Read-only replies for Folio",
      permissions: [
        rule("*", "*", "deny"),
        rule("read", "*", "allow"),
        rule("websearch", "*", "allow"),
        ...visualNames.map((name) => rule("folio_" + name, "*", "allow")),
        rule("read", "*.env", "deny"),
        rule("read", "*.env.*", "deny"),
        ...["edit", "shell", "subagent", "external_directory"].map((action) =>
          rule(action, "*", "deny")
        ),
      ],
    },
  },
};

const CliEvent = Schema.Struct({
  type: Schema.String,
  item: Schema.optional(
    Schema.Struct({
      type: Schema.String,
      text: Schema.optional(Schema.String),
      phase: Schema.optional(Schema.NullOr(Schema.String)),
    })
  ),
  part: Schema.optional(
    Schema.Struct({ text: Schema.optional(Schema.String) })
  ),
  error: Schema.optional(Schema.Unknown),
});
const decodeEvent = Schema.decodeUnknownEffect(Schema.fromJsonString(CliEvent));

function message(error: unknown): string {
  if (typeof error === "string") return error;
  if (error && typeof error === "object") {
    if ("message" in error) return message(error.message);
    if ("data" in error) return message(error.data);
  }
  return "Agent failed";
}

type Read = (
  lines: Stream.Stream<string, Error>
) => Effect.Effect<string, Error>;

const joinLines: Read = Stream.runFold(
  () => "",
  (text, line) => text + line
);

// Consume a CLI event stream without exposing partial text, tool output or progress.
const readEvents =
  (
    cli: string,
    step: (
      text: string,
      e: typeof CliEvent.Type
    ) => Effect.Effect<string, Error>
  ): Read =>
  (lines) =>
    lines.pipe(
      Stream.filter((line) => !!line.trim()),
      Stream.runFoldEffect(
        () => "",
        (text, line) =>
          decodeEvent(line).pipe(
            Effect.mapError(() => Error(cli + " returned an invalid event.")),
            Effect.flatMap((e) => step(text, e))
          )
      )
    );

const codexAnswer = readEvents("codex", (text, e) => {
  if (e.type === "turn.failed") return Effect.fail(Error(message(e.error)));
  return Effect.succeed(
    e.type === "item.completed" &&
      e.item?.type === "agent_message" &&
      (!e.item.phase || e.item.phase === "final_answer")
      ? (e.item.text ?? "")
      : text
  );
});

const goAnswer = readEvents("opencode", (text, e) => {
  if (e.type === "error") return Effect.fail(Error(message(e.error)));
  if (e.type === "step_start") return Effect.succeed("");
  return Effect.succeed(
    e.type === "text" && e.part?.text ? text + "\n\n" + e.part.text : text
  );
});

const exec = Effect.fn("Folio.exec")(function* (
  command: string,
  args: string[],
  cwd: string,
  read: Read = joinLines,
  env = process.env,
  stdin?: string
) {
  const child = yield* ChildProcess.make(command, args, {
    cwd,
    env,
    stdin:
      stdin === undefined
        ? "ignore"
        : Stream.make(new TextEncoder().encode(stdin)),
    forceKillAfter: "1 second",
  }).pipe(
    Effect.mapError((e) =>
      e.reason._tag === "NotFound"
        ? Error(command + " is not installed or " + cwd + " does not exist")
        : e
    )
  );
  const lines = child.stdout.pipe(Stream.decodeText(), Stream.splitLines);
  const [code, output, err] = yield* Effect.all(
    [
      child.exitCode,
      read(lines),
      child.stderr.pipe(
        Stream.decodeText(),
        Stream.runFold(
          () => "",
          (s, c) => (s + c).slice(-2000)
        )
      ),
    ],
    { concurrency: "unbounded" }
  );
  if (code !== 0)
    return yield* Effect.fail(
      Error(command + " failed (" + code + "): " + err.trim())
    );
  return output.trim();
}, Effect.scoped);

// Reports the path of a new worktree before anything can write into it.
type Keep = (worktree: string) => Effect.Effect<void, Error>;

const addWorktree = Effect.fn("Folio.worktree")(function* (
  project: string,
  keep: Keep
) {
  const repo = yield* exec("git", ["rev-parse", "--show-toplevel"], project);
  const path = join(
    homedir(),
    ".folio",
    "worktrees",
    basename(repo) + "-" + randomBytes(4).toString("hex")
  );
  if (!relative(repo, path).startsWith(".."))
    return yield* Effect.fail(Error("Worktree would be inside the repo"));
  // A failed or stopped checkout can still leave a directory behind.
  yield* exec(
    "git",
    ["worktree", "add", "--detach", path, "HEAD"],
    project
  ).pipe(Effect.onExit(() => (existsSync(path) ? keep(path) : Effect.void)));
  return path;
});

export function run(
  input: RequestData,
  project = resolve(process.env.FOLIO_PROJECT || "."),
  keep: Keep = () => Effect.void
): Effect.Effect<Answer, Error> {
  if (!input.prompt.trim()) return Effect.fail(Error("prompt is empty"));
  const resolved = resolveModel(input);
  if (Result.isFailure(resolved)) return Effect.fail(Error(resolved.failure));
  const model = resolved.success;
  return withTools((url) =>
    Effect.gen(function* () {
      if (input.provider === "go") {
        const env = {
          ...process.env,
          OPENCODE_CONFIG_CONTENT: JSON.stringify({
            ...GO_CONFIG,
            mcp: { servers: { folio: { type: "remote", url, oauth: false } } },
          }),
        };
        const text = yield* exec(
          "opencode",
          [
            "run",
            "--standalone",
            "--archived",
            "--format",
            "json",
            "--agent",
            GO_AGENT,
            "--model",
            providers.go.prefix + model,
            "--",
            input.prompt,
          ],
          project,
          goAnswer,
          env
        );
        if (!text)
          return yield* Effect.fail(Error("OpenCode returned no answer."));
        return { text };
      }
      const worktree = input.write
        ? yield* addWorktree(project, keep)
        : undefined;
      const cwd = worktree ?? project;
      const args = [
        "--search",
        "exec",
        "-c",
        "mcp_servers.folio.url=" + JSON.stringify(url),
        "--sandbox",
        worktree ? "workspace-write" : "read-only",
        "--cd",
        cwd,
        "--skip-git-repo-check",
        "--color",
        "never",
        "--json",
      ];
      if (!worktree) args.push("--ephemeral");
      if (model === providers.codex.model)
        args.push("-c", 'model_reasoning_effort="medium"');
      args.push("--model", model);
      const { OPENAI_API_KEY: _a, CODEX_API_KEY: _b, ...env } = process.env;
      const text = yield* exec(
        "codex",
        [...args, "-"],
        cwd,
        codexAnswer,
        env,
        input.prompt
      );
      if (!text) return yield* Effect.fail(Error("Codex returned no answer."));
      return { text, worktree };
    })
  ).pipe(Effect.provide(NodeServices.layer));
}
