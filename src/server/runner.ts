import { Effect } from "effect";
import { withTools, visualNames } from "./tools.ts";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { homedir } from "node:os";
import { basename, join, relative } from "node:path";

export type RunInput = {
  provider: "codex" | "go";
  model: string;
  prompt: string;
  write: boolean;
};
export type RunResult = { text: string; worktree?: string };

const GO_PROVIDER = "opencode-go";
const GO_DEFAULT_MODEL = "muse-ember-1.1-free";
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

export async function run(
  input: RunInput,
  signal: AbortSignal,
): Promise<RunResult> {
  signal.throwIfAborted();
  if (!input.prompt.trim()) throw new Error("prompt is empty");
  return Effect.runPromise(withTools((url) => invoke(input, signal, url)));
}
async function invoke(
  input: RunInput,
  signal: AbortSignal,
  url: string,
): Promise<RunResult> {
  const project = process.env.FOLIO_PROJECT || process.cwd();

  if (input.provider === "go") {
    if (input.write)
      throw new Error("writes are only allowed with the codex provider");
    const model =
      input.model.replace(`${GO_PROVIDER}/`, "") || GO_DEFAULT_MODEL;
    if (model.includes("/"))
      throw new Error(`${input.model} is not an OpenCode Go model`);
    // --standalone: a private server is the only one that reads OPENCODE_CONFIG_CONTENT.
    const args = [
      "run",
      "--standalone",
      "--archived",
      "--format",
      "json",
      "--agent",
      GO_AGENT,
      "--model",
      `${GO_PROVIDER}/${model}`,
    ];
    const env = {
      ...process.env,
      OPENCODE_CONFIG_CONTENT: JSON.stringify({
        ...GO_CONFIG,
        mcp: { servers: { folio: { type: "remote", url, oauth: false } } },
      }),
    };
    const output = await exec("opencode", [...args, "--", input.prompt], {
      cwd: project,
      env,
      signal,
    });
    const paragraphs: string[] = [];
    for (const line of output.split("\n")) {
      if (!line.trim()) continue;
      const event = JSON.parse(line);
      if (event.type === "error")
        throw Error(
          event.error?.message ||
            event.error?.data?.message ||
            "OpenCode failed",
        );
      if (event.type === "text" && event.part?.text)
        paragraphs.push(event.part.text);
    }
    const text = paragraphs.join("\n\n").trim();
    if (!text) throw Error("OpenCode returned no answer.");
    return { text };
  }
  if (input.provider !== "codex")
    throw new Error(`unknown provider: ${input.provider}`);

  const worktree = input.write ? await addWorktree(project, signal) : undefined;
  const args = [
    "--search",
    "exec",
    "-c",
    "mcp_servers.folio.url=" + JSON.stringify(url),
    "--sandbox",
    worktree ? "workspace-write" : "read-only",
    "--cd",
    worktree ?? project,
  ];
  args.push("--skip-git-repo-check", "--color", "never");
  if (!worktree) args.push("--ephemeral");
  if (input.model) args.push("--model", input.model);
  // Without API keys in the environment Codex falls back to the stored ChatGPT login.
  const { OPENAI_API_KEY: _a, CODEX_API_KEY: _b, ...env } = process.env;
  try {
    // "-" makes Codex read the prompt from stdin.
    const text = await exec("codex", [...args, "-"], {
      cwd: worktree ?? project,
      env,
      signal,
      stdin: input.prompt,
    });
    if (!text) throw Error("Codex returned no answer.");
    return { text, worktree };
  } catch (error) {
    if (worktree && error instanceof Error)
      error.message += ` (worktree kept at ${worktree})`;
    throw error;
  }
}

/** New detached worktree of HEAD under the home directory. Never merged or removed here. */
async function addWorktree(
  project: string,
  signal: AbortSignal,
): Promise<string> {
  const git = (...args: string[]) =>
    exec("git", args, { cwd: project, signal });
  const repo = await git("rev-parse", "--show-toplevel");
  const path = join(
    homedir(),
    ".folio",
    "worktrees",
    `${basename(repo)}-${randomBytes(4).toString("hex")}`,
  );
  if (!relative(repo, path).startsWith(".."))
    throw new Error(`worktree ${path} would be inside the repo ${repo}`);
  await git("worktree", "add", "--detach", path, "HEAD");
  return path;
}

type ExecOptions = {
  cwd: string;
  signal: AbortSignal;
  env?: NodeJS.ProcessEnv;
  stdin?: string;
};

/** Runs a command and resolves with trimmed stdout. Aborting kills the child and rejects with an AbortError. */
function exec(
  command: string,
  args: string[],
  { stdin = "", ...options }: ExecOptions,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, options);
    let out = "";
    let err = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => (out += chunk));
    child.stderr.setEncoding("utf8").on("data", (chunk) => (err += chunk));
    child.stdin.on("error", () => {}); // the child may exit before reading stdin
    child.stdin.end(stdin);
    child.on("error", (error: NodeJS.ErrnoException) =>
      reject(
        error.code === "ENOENT"
          ? new Error(
              `${command} is not installed or ${options.cwd} does not exist`,
            )
          : error,
      ),
    );
    child.on("close", (code, killedBy) => {
      const plain = (text: string) =>
        text.replace(/\x1b\[[0-9;]*m/g, "").trim(); // opencode colors even with NO_COLOR
      if (code === 0) return resolve(plain(out));
      reject(
        new Error(
          `${command} failed (${code ?? killedBy}): ${(plain(err) || plain(out)).slice(-2000)}`,
        ),
      );
    });
  });
}
