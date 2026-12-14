import { Effect, Schema, Stream } from "effect";
import { ChildProcess } from "effect/process";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  type RequestData,
  type Answer,
  defaultModels,
} from "../domain/contract.ts";
import { withTools, visualNames } from "./tools.ts";

import { randomBytes } from "node:crypto";
import { homedir } from "node:os";
import { basename, join, relative, resolve } from "node:path";

const GO_PROVIDER = "opencode-go";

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
          rule(action, "*", "deny"),
        ),
      ],
    },
  },
};

const event = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      type: Schema.String,
      item: Schema.optional(
        Schema.Struct({
          type: Schema.String,
          text: Schema.optional(Schema.String),
          phase: Schema.optional(Schema.NullOr(Schema.String)),
        }),
      ),
      part: Schema.optional(
        Schema.Struct({ text: Schema.optional(Schema.String) }),
      ),
      error: Schema.optional(Schema.Unknown),
    }),
  ),
);

function message(error: unknown): string {
  if (typeof error === "string") return error;
  if (error && typeof error === "object") {
    if ("message" in error) return message(error.message);
    if ("data" in error) return message(error.data);
  }
  return "Agent failed";
}

// Consume the CLI event stream without exposing partial text, tool output or progress.
function answer(provider: string, lines: Stream.Stream<string, Error>) {
  return lines.pipe(
    Stream.filter((line) => !!line.trim()),
    Stream.runFoldEffect(
      () => "",
      (text, line) =>
        Effect.gen(function* () {
          const e = yield* event(line).pipe(
            Effect.mapError(() =>
              Error(provider + " returned an invalid event."),
            ),
          );
          if (provider === "codex") {
            if (e.type === "turn.failed")
              return yield* Effect.fail(Error(message(e.error)));
            return e.type === "item.completed" &&
              e.item?.type === "agent_message" &&
              (!e.item.phase || e.item.phase === "final_answer")
              ? (e.item.text ?? "")
              : text;
          }
          if (e.type === "error")
            return yield* Effect.fail(Error(message(e.error)));
          if (e.type === "step_start") return "";
          return e.type === "text" && e.part?.text
            ? text + "\n\n" + e.part.text
            : text;
        }),
    ),
  );
}

const exec = Effect.fn("Folio.exec")(function* (
  command: string,
  args: string[],
  cwd: string,
  env = process.env,
  stdin?: string,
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
        : e,
    ),
  );
  const lines = child.stdout.pipe(Stream.decodeText(), Stream.splitLines);
  const [code, output, err] = yield* Effect.all(
    [
      child.exitCode,
      command === "git"
        ? Stream.runFold(
            lines,
            () => "",
            (s, line) => s + line,
          )
        : answer(command, lines),
      child.stderr.pipe(
        Stream.decodeText(),
        Stream.runFold(
          () => "",
          (s, c) => (s + c).slice(-2000),
        ),
      ),
    ],
    { concurrency: "unbounded" },
  );
  if (code !== 0)
    return yield* Effect.fail(
      Error(command + " failed (" + code + "): " + err.trim()),
    );
  return output.trim();
}, Effect.scoped);

const addWorktree = Effect.fn("Folio.worktree")(function* (project: string) {
  const repo = yield* exec("git", ["rev-parse", "--show-toplevel"], project);
  const path = join(
    homedir(),
    ".folio",
    "worktrees",
    basename(repo) + "-" + randomBytes(4).toString("hex"),
  );
  if (!relative(repo, path).startsWith(".."))
    return yield* Effect.fail(Error("Worktree would be inside the repo"));
  yield* exec("git", ["worktree", "add", "--detach", path, "HEAD"], project);
  return path;
});

export function run(
  input: RequestData,
  project = resolve(process.env.FOLIO_PROJECT || "."),
): Effect.Effect<Answer, Error> {
  return withTools((url) =>
    Effect.gen(function* () {
      if (!input.prompt.trim())
        return yield* Effect.fail(Error("prompt is empty"));
      if (input.provider === "go") {
        if (input.write)
          return yield* Effect.fail(
            Error("writes are only allowed with the codex provider"),
          );
        const model =
          input.model.replace(/^opencode-go\//, "") || defaultModels.go;
        if (model.includes("/"))
          return yield* Effect.fail(
            Error(input.model + " is not an OpenCode Go model"),
          );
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
            GO_PROVIDER + "/" + model,
            "--",
            input.prompt,
          ],
          project,
          env,
        );
        if (!text)
          return yield* Effect.fail(Error("OpenCode returned no answer."));
        return { text };
      }
      if (input.provider !== "codex")
        return yield* Effect.fail(Error("unknown provider: " + input.provider));
      const worktree = input.write ? yield* addWorktree(project) : undefined;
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
      if (input.model === defaultModels.codex)
        args.push("-c", 'model_reasoning_effort="medium"');
      if (input.model) args.push("--model", input.model);
      const { OPENAI_API_KEY: _a, CODEX_API_KEY: _b, ...env } = process.env;
      const text = yield* exec(
        "codex",
        [...args, "-"],
        cwd,
        env,
        input.prompt,
      ).pipe(
        Effect.filterOrFail(Boolean, () => Error("Codex returned no answer.")),
        Effect.mapError((e) =>
          worktree
            ? Error(e.message + " (worktree kept at " + worktree + ")")
            : e,
        ),
      );
      return { text, worktree };
    }),
  ).pipe(Effect.provide(NodeServices.layer));
}
