# Folio

A single-user reading room for agent answers. Run `pnpm install` and `pnpm dev` with Node 24.22+ or 26. Open http://127.0.0.1:4317. To work against a different local project, start with `FOLIO_PROJECT=/absolute/path/to/repo pnpm dev`. Restart after source changes. The server serves the built client on loopback.

## Try it

The initial page and two margin questions are examples. Select a passage, type or use system dictation, and press Enter to ask. Shift+Enter inserts a newline. Save for later keeps a question locally without a model call. Keep reading while independent CLI runs finish. Click a highlight or margin question to read the reply. Open as page lets you repeat the process. The back link restores your place during this session.

Press ⌘I or Ctrl+I to review questions in reading order. Pick any subset, even across pages. Combine selected opens an editable prompt for a fresh page with links to its sources. An unanswered selection contributes its question and passage. New page starts without prior conversation. The current project still applies.

Try alternating Folio and chat for six long reads. After a ten-minute break, time how long it takes to recover two concerns, both source passages and a next action. Keep going if median recovery time halves without fewer completed reads. Watch whether you actually use Combine before investing in more relationships.

## Local execution

- Codex uses the CLI's stored ChatGPT login (`codex login`). OpenCode Go uses the local `opencode` installation and its Go credentials. Check `opencode auth list` and `opencode models`. The model field is editable. No credentials go through the browser.
- Passage requests include the entire immediate page, its prompt and the selected text. Synthesis includes only selected questions, quotations, page titles and available answers. Content is sent to the chosen provider. Agents can inspect the project. Use trusted local projects and avoid sensitive inputs. CLI permissions are not a VM.
- Read-only by default. The Go agent permits file reads and denies other actions. Codex optionally works in a fresh detached Git worktree under ~/.folio/worktrees, based on committed HEAD. Uncommitted edits and previous worktrees are excluded. Changes remain there for manual review. No automatic merge or cleanup. Check `git worktree list` after interruptions. Stop targets the direct CLI process.
- Pages live in browser localStorage per project and origin. Use one tab. Clearing browser data loses them. Reloading interrupts jobs. Large documents may hit storage, CLI argument, request (500,000 characters) or model limits. No streaming or automatic context compaction.
- Adapted the [RAT Stack](https://github.com/joelhooks/rat-stack) shared Effect schema contract and server handler approach. One Node process, React client, no deployment infrastructure.

## Checks

Run `pnpm check`, `pnpm test` and `pnpm build`. With the server running, use `pnpm exec playwright install chromium` then `node smoke.mjs` (or set CHROME to an existing executable). Browser tests intercept model requests. Runner tests use fake CLIs and real temporary Git repositories.
