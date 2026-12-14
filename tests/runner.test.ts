import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import { Effect, Cause, Exit } from "effect";

import { GO_CONFIG, run as execute } from "../src/server/runner.ts";

// Fake `codex` and `opencode` on PATH stand in for the real CLIs: no network, no paid calls.
const root = realpathSync(mkdtempSync(join(tmpdir(), "folio-runner-")));
const bin = join(root, "bin");
const home = join(root, "home");
const repo = join(root, "repo");
const saved = {
  PATH: process.env.PATH,
  HOME: process.env.HOME,
  FOLIO_PROJECT: process.env.FOLIO_PROJECT,
};
async function run(
  input: Parameters<typeof execute>[0],
  signal: AbortSignal,
  keep?: Parameters<typeof execute>[2]
) {
  const exit = await Effect.runPromiseExit(execute(input, undefined, keep), {
    signal,
  });
  if (Exit.isSuccess(exit)) return exit.value;
  if (Cause.hasInterrupts(exit.cause))
    throw new DOMException("Stopped", "AbortError");
  throw Cause.squash(exit.cause);
}
const never = new AbortController().signal;

function fake(name: string, script: string) {
  writeFileSync(join(bin, name), `#!/bin/sh\n${script}\n`);
  chmodSync(join(bin, name), 0o755);
}
const echo =
  'echo "ARGS:$*"; echo "PWD:$(pwd)"; echo "CONFIG:$OPENCODE_CONFIG_CONTENT"; echo "KEY:$OPENAI_API_KEY"; cat';

const codexEcho = `(${echo}) | node -e 'console.log(JSON.stringify({type:"item.completed",item:{type:"agent_message",phase:"final_answer",text:require("fs").readFileSync(0,"utf8")}}))'`;
before(() => {
  for (const dir of [bin, home, repo]) mkdirSync(dir);
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      ["-c", "user.name=t", "-c", "user.email=t@t", ...args],
      { cwd: repo }
    );
  git("init", "-q");
  writeFileSync(join(repo, "a.txt"), "a");
  git("add", ".");
  git("commit", "-qm", "init");
  Object.assign(process.env, {
    PATH: `${bin}:${saved.PATH}`,
    HOME: home,
    FOLIO_PROJECT: repo,
    OPENAI_API_KEY: "sk-test",
  });
});
after(() => {
  Object.assign(process.env, saved);
  delete process.env.OPENAI_API_KEY;
  rmSync(root, { recursive: true, force: true });
});

test("codex read-only runs in the project with the prompt on stdin and no API key", async () => {
  fake("codex", codexEcho);
  const { text, worktree } = await run(
    { provider: "codex", model: "", prompt: "explain this", write: false },
    never
  );
  assert.equal(worktree, undefined);
  assert.match(
    text,
    new RegExp(
      `ARGS:--search exec -c mcp_servers.folio.url="http://127[.]0[.]0[.]1:[0-9]+/folio/[a-f0-9-]+" --sandbox read-only --cd ${repo} --skip-git-repo-check --color never --json --ephemeral -c model_reasoning_effort="medium" --model gpt-6[.]3-astra -\n`
    )
  );
  assert.match(text, new RegExp(`PWD:${repo}\n`));
  assert.match(text, /KEY:\n/);
  assert.match(text, /explain this$/);
  const withModel = await run(
    { provider: "codex", model: "gpt-x", prompt: "p", write: false },
    never
  );
  assert.match(withModel.text, /--model gpt-x -\n/);
});

test("models the provider cannot run are rejected before the CLI starts", async () => {
  fake("codex", "exit 9");
  fake("opencode", "exit 9");
  for (const [provider, model, expected] of [
    ["codex", "--yolo", /--yolo is not a Codex model/],
    ["codex", "two words", /is not a Codex model/],
    ["go", "openai/gpt-x", /is not an OpenCode Go model/],
    ["go", "opencode-go/a/b", /is not an OpenCode Go model/],
    ["go", "opencode-go/-x", /is not an OpenCode Go model/],
  ] as const)
    await assert.rejects(
      run({ provider, model, prompt: "p", write: false }, never),
      expected
    );
});

test("codex write runs workspace-write in a new detached worktree under home, repo untouched", async () => {
  fake("codex", `${codexEcho}; echo x > wrote.txt`);
  const input = {
    provider: "codex",
    model: "",
    prompt: "edit",
    write: true,
  } as const;
  const first = await run(input, never);
  const second = await run(input, never);
  assert.ok(first.worktree?.startsWith(join(home, ".folio", "worktrees")));
  assert.notEqual(first.worktree, second.worktree);
  assert.match(
    first.text,
    new RegExp(`--sandbox workspace-write --cd ${first.worktree} `)
  );
  assert.doesNotMatch(first.text, /--ephemeral/);
  assert.ok(existsSync(join(first.worktree!, "wrote.txt")));
  assert.ok(existsSync(join(first.worktree!, "a.txt")));
  assert.ok(!existsSync(join(repo, "wrote.txt")));
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", ["rev-parse", ...args], { cwd })
      .toString()
      .trim();
  assert.equal(git(first.worktree!, "--abbrev-ref", "HEAD"), "HEAD"); // detached
  assert.equal(git(first.worktree!, "HEAD"), git(repo, "HEAD"));
});

test("write fails outside a git repo and for the go provider", async () => {
  fake("codex", codexEcho);
  process.env.FOLIO_PROJECT = home;
  await assert.rejects(
    run({ provider: "codex", model: "", prompt: "p", write: true }, never),
    /git failed/
  );
  process.env.FOLIO_PROJECT = repo;
  await assert.rejects(
    run({ provider: "go", model: "", prompt: "p", write: true }, never),
    /only allowed with the codex/
  );
});

test("go runs the read-only agent with a default or normalized model", async () => {
  fake(
    "opencode",
    `echo '{"type":"retry"}'; (${echo}) | node -e 'console.log(JSON.stringify({type:"text",part:{text:require("fs").readFileSync(0,"utf8")}}))'`
  );
  const go = (model: string) =>
    run(
      { provider: "go", model, prompt: "--tricky prompt", write: false },
      never
    );
  const { text, worktree } = await go("");
  assert.equal(worktree, undefined);
  assert.match(
    text,
    /ARGS:run --standalone --archived --format json --agent folio-read --model opencode-go\/muse-ember-1.1-free -- --tricky prompt\n/
  );
  assert.match(text, new RegExp(`PWD:${repo}\n`));
  const { mcp, ...config } = JSON.parse(/CONFIG:(.*)/.exec(text)![1]);
  assert.deepEqual(config, GO_CONFIG);
  assert.match(mcp.servers.folio.url, /^http:\/\/127[.]0[.]0[.]1:\d+\/folio\//);
  assert.equal(mcp.servers.folio.type, "remote");
  assert.match((await go("kimi-k3")).text, /--model opencode-go\/kimi-k3 /);
  assert.match(
    (await go("opencode-go/kimi-k3#max")).text,
    /--model opencode-go\/kimi-k3#max /
  );
  await assert.rejects(go("openai/gpt-x"), /not an OpenCode Go model/);
});

test("go agent denies edits and shell as the last matching rules", () => {
  const rules = GO_CONFIG.agents["folio-read"].permissions;
  for (const action of ["edit", "shell", "subagent", "anything-else"]) {
    const last = rules.findLast(
      (r) => (r.action === action || r.action === "*") && r.resource === "*"
    );
    assert.equal(last?.effect, "deny", action);
  }
});

test("errors: non-zero exit, missing CLI, empty prompt, unknown provider", async () => {
  fake("codex", "cat >/dev/null; echo boom >&2; exit 3");
  const input = {
    provider: "codex",
    model: "",
    prompt: "p",
    write: false,
  } as const;
  await assert.rejects(run(input, never), /codex failed \(3\): boom/);
  const kept: string[] = [];
  await assert.rejects(
    run({ ...input, write: true }, never, (path) =>
      Effect.sync(() => void kept.push(path))
    ),
    /codex failed \(3\): boom$/
  );
  assert.equal(kept.length, 1);
  assert.ok(existsSync(join(kept[0], "a.txt")));
  rmSync(join(bin, "opencode"), { force: true });
  process.env.PATH = bin;
  await assert.rejects(
    run({ ...input, provider: "go" }, never),
    /opencode is not installed/
  );
  process.env.PATH = `${bin}:${saved.PATH}`;
  await assert.rejects(
    run({ ...input, prompt: " " }, never),
    /prompt is empty/
  );
  await assert.rejects(
    run({ ...input, provider: "x" as "go" }, never),
    /unknown provider/
  );
});

test("abort kills the child and rejects with an AbortError", async () => {
  fake("codex", "exec sleep 30");
  const input = {
    provider: "codex",
    model: "",
    prompt: "p",
    write: false,
  } as const;
  const controller = new AbortController();
  const started = Date.now();
  const pending = run(input, controller.signal);
  setTimeout(() => controller.abort(), 100);
  await assert.rejects(pending, { name: "AbortError" });
  assert.ok(Date.now() - started < 5000);
  await assert.rejects(run(input, AbortSignal.abort()), { name: "AbortError" });
});

test("Codex excludes commentary and tool traces and rejects malformed or failed runs", async () => {
  const input = {
    provider: "codex",
    model: "gpt-6.3-astra",
    prompt: "Explain",
    write: false,
  } as const;
  const emit = (events: unknown[]) =>
    fake(
      "codex",
      "cat >/dev/null\ncat <<'EVENTS'\n" +
        events.map((e) => JSON.stringify(e)).join("\n") +
        "\nEVENTS"
    );
  const progress = {
    type: "item.completed",
    item: { type: "agent_message", phase: "commentary", text: "Checking" },
  };
  emit([
    progress,
    {
      type: "item.completed",
      item: { type: "command_execution", text: "private" },
    },
    {
      type: "item.completed",
      item: { type: "agent_message", phase: "final_answer", text: "Complete." },
    },
    { type: "turn.completed" },
  ]);
  assert.equal((await run(input, never)).text, "Complete.");
  emit([progress]);
  await assert.rejects(run(input, never), /no answer/);
  emit([progress, { type: "turn.failed", error: { message: "Run failed" } }]);
  await assert.rejects(run(input, never), /Run failed/);
  fake("codex", "cat >/dev/null; echo 'unstructured output'");
  await assert.rejects(run(input, never), /invalid event/);
});
test("OpenCode returns only the final step after tool use", async () => {
  fake(
    "opencode",
    `echo '{"type":"step_start"}'
echo '{"type":"text","part":{"text":"Working"}}'
echo '{"type":"tool_use"}'
echo '{"type":"step_start"}'
echo '{"type":"text","part":{"text":"Answer"}}'`
  );
  assert.equal(
    (
      await run(
        { provider: "go", model: "", prompt: "Explain", write: false },
        never
      )
    ).text,
    "Answer"
  );
});
