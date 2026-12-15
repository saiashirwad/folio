# Folio

Read an agent’s answer like an article. Select a sentence to ask a follow-up, and the reply appears right below the passage. You can explore several questions at once, collapse a detour, or open a branch on its own.

Folio runs on your computer and uses your **Codex** or **OpenCode Go** login. The built-in examples work without a model account.

[Set up with an agent](#set-up-with-an-agent) · [Run locally](#run-locally) · [Keep it running on macOS](#keep-it-running-on-macos) · [Pair a phone](docs/guide.md#pair-a-phone) · [Open Folio Connect](https://folio.texoport.in/) · [Development](docs/development.md)

## Set up with an agent

Copy this into a coding agent with terminal access on your computer. It sets up local access and, on macOS, starts Folio automatically at login.

```text
Set up https://github.com/saiashirwad/folio on this computer.

1. Reuse the existing Folio checkout if present. Otherwise clone it into
   an unused directory. Preserve local edits and tell me the checkout path.
2. Check for Git, Node.js 24.22+ or 26 and pnpm 11. Use my existing
   version manager where possible. Read the checkout's README. Bun 1.4+
   is optional: without it, replace bun with node in the commands below.
3. From the checkout, run pnpm install --frozen-lockfile, pnpm build,
   then pnpm check. Resolve setup errors without changing the app.
4. Use the Folio checkout as the project unless I named another folder.
   Check port 4317 and any existing Folio service first. Reuse a healthy
   instance for this project. Don't replace a different service or kill
   another process. Pick a free port if needed.
5. On macOS use bun cli.ts service install --project "<path>" --port <port>.
   Use a distinct --label dev.folio.<name> if the default is already taken.
   Verify with bun cli.ts service status using the same label.
   Elsewhere run bun cli.ts serve with the same project and port in
   a terminal session that stays open.
6. Verify that / returns the app and /project returns the intended path
   at http://127.0.0.1:<port>. Check whether Codex or OpenCode is available.
   Keep access local. Don't request credentials, enable phone access,
   change provider settings or send a model request.
7. Give me the working URL, any login steps I still need, and the exact
   commands to stop and restart this instance.
```

## Standalone executable

On Apple Silicon, build once from the checkout with dependencies installed and Bun 1.4.5. The executable includes the web app, SQLite and the runtime. You can copy it to another Mac of the same architecture and run it without a checkout, Node.js or Bun.

```sh
pnpm build:binary
mkdir -p "$HOME/.local/bin"
install -m 755 release/folio "$HOME/.local/bin/folio"
"$HOME/.local/bin/folio" serve --project "/absolute/path/to/project"
```

With that folder on PATH, use `folio` in place of `bun cli.ts` throughout this guide. For example, `folio service install --project "/absolute/path/to/project" --phone` starts the login service with optional Tailscale access. Run `folio pair` for a code. Agent CLIs, Git for write worktrees and Tailscale for phone access remain external. Provider credentials and databases stay on the computer.

Keep a copy of the previous binary. To upgrade, wait for active jobs to finish, install the replacement at the same path and run `folio service restart`. To roll back across a storage format change, follow [migration and rollback](docs/migration.md) before starting the older executable. Local builds are not Developer ID signed or notarized. Gatekeeper may block downloaded copies. Build from reviewed source on the destination Mac if needed.

## Run locally

**Upgrading an existing folio?** Stop the old server first. The first launch backs up the SQLite snapshot and migrates it to block rows. Reload open tabs after upgrading. See [migration and rollback](docs/migration.md) before switching versions.

You’ll need Git, Node.js 24.22+ or 26 and pnpm 11. The CLI and server run together on Bun 1.4.5 or Node. Without Bun, type `node cli.ts` wherever these docs say `bun cli.ts`.

```sh
git clone https://github.com/saiashirwad/folio.git
cd folio
pnpm install --frozen-lockfile
pnpm build
bun cli.ts serve
```

Open **[http://127.0.0.1:4317](http://127.0.0.1:4317)**. Press Ctrl+C in the terminal to stop the server.

By default, agents work in the Folio checkout. To use another project, run `bun cli.ts serve --project "/absolute/path/to/project"`. Add `--port 4318` if the default port is busy. Only one server can run each project at a time.

> **Where your work lives**
>
> Folio saves sessions and answers in a project-specific SQLite database under `~/.folio/projects/`. When upgrading, open your original browser profile first to import your existing sessions. You can then open the same project in other tabs or [on a paired phone](docs/guide.md#pair-a-phone).

## Try it in a minute

1. Open **When will the queue drain?** under **Examples**. Move the worker slider and watch the estimate change.
2. Click a paragraph to edit it, or select a sentence and type to replace it. Choose **Ask** on the selection to explore it with an agent.
3. Point just left of a block and click **↗** to zoom in. **Copy link** saves its address. Use Back to return to the surrounding discussion.

For a deeper example, open **Should we split the service?** and compare **Steps**, **Flat** and **Focus** under **When to split**.

## Connect an agent

Choose one provider. Run its commands in a terminal under the same user account as Folio.

| Provider | Sign in | Verify |
| --- | --- | --- |
| Codex | `codex login` with ChatGPT | `codex login status` |
| OpenCode Go | `opencode auth login` and select OpenCode Go | `opencode auth list` and `opencode models` |

Open **New topic**, select the provider and choose a model available to your account. **Preview prompt** shows the context Folio sends. The selected provider processes your request and may use your subscription allowance.

Project access starts read-only. Codex can also write in a separate Git worktree based on the latest commit. Review changes there before merging. [See how agent execution works](docs/guide.md#agent-execution).

## Keep it running on macOS

Stop any foreground server on the same port first. From the built checkout, install a per-user LaunchAgent. It starts immediately and again at login.

```sh
bun cli.ts service install
bun cli.ts service status
```

| Task | Command |
| --- | --- |
| Use a different project | `bun cli.ts service install --project "/absolute/path/to/project"` |
| Restart after a server update | `bun cli.ts service restart` |
| Stop and remove automatic startup | `bun cli.ts service uninstall` |

Restarting interrupts active requests. After updating the checkout, run `pnpm install --frozen-lockfile` and `pnpm build`. Reinstall the service if you move the checkout or replace the runtime binary.

## More

- [Reading, keyboard shortcuts and interactive answers](docs/guide.md)
- [Private phone access with Tailscale](docs/guide.md#pair-a-phone)
- [Code layout, linting and browser tests](docs/development.md)
