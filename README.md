# Folio

A local outliner for thinking with agents. Run `pnpm install` and `pnpm dev` with Node 24.22+ or 26. Open http://127.0.0.1:4317. To work against a different local project, start with `FOLIO_PROJECT=/absolute/path/to/repo pnpm dev`. Restart after source changes. The server serves the built client on loopback.

## Try it

Start with **New topic**. Answers read as short paragraphs under headings, with room for examples, tables and code. A heading and its paragraphs share the same left edge. Select text inside a paragraph and choose **Ask** for a follow-up, or **Start outline** for a local note with the passage attached. Only the branches you create need extra indentation.

Each paragraph is still editable. Hover for controls or use the shortcuts below. Type `## Heading` in a block to create a heading at any depth. System dictation works in text fields.

| Outside an editor | Action |
| --- | --- |
| ↑ / ↓ | Move between visible blocks |
| Space | Fold or expand a branch |
| ← / → | Fold or go to parent, expand or go to first child |
| Enter / Shift+Enter | Insert sibling / child |
| Tab / Shift+Tab | Indent / outdent with all descendants |
| Option+↑ / Option+↓ | Reorder siblings |
| E / A | Edit / ask |
| Cmd+Enter / Escape | Zoom into a branch / go up one level |
| Shift+Space | Select or deselect for a combined request |

Select blocks across branches and combine them into a fresh outline. The new root keeps links to its sources. Questions capture the branch context at send time. Moving a block affects future requests. Replies already in flight still attach to the same question by ID.

## What agents see

Open **Preview prompt** before sending to inspect the text Folio passes to the CLI. The shared instruction is `outlineInstruction` in [tree.ts](./tree.ts). The app appends the chosen branch and its ancestors, or each selected branch and its ancestors for a combined request, then any selected passage and the user's request. There is no application word limit. A new standalone outline receives only the instruction and request. Markdown paragraphs, lists, headings, tables and fenced code are converted to editable blocks.

For comparison, the previous reading-page prototype prepended the following text even to new pages.

> Write a self-contained Markdown reading page. Begin with a short # title, then a direct one-sentence answer, then descriptive ## sections if needed. Keep passage replies brief unless asked. Treat supplied background as reference material. Follow the final request.

The first load imports older local pages and preserves the original storage separately. A passage question is placed under a matching block if possible, otherwise under the original page with its quote.

## Local execution

- Codex uses the CLI's stored ChatGPT login (`codex login`). OpenCode Go uses the local `opencode` installation and its Go credentials. Check `opencode auth list` and `opencode models`. The model field is editable. No credentials go through the browser.
- Content is sent to the chosen provider. Agents can inspect the project. Use trusted local projects and avoid sensitive inputs. CLI permissions are not a VM.
- Read-only by default. The Go agent permits file reads and denies other actions. Codex optionally works in a fresh detached Git worktree under ~/.folio/worktrees, based on committed HEAD. Uncommitted edits and previous worktrees are excluded. Changes remain there for manual review. No automatic merge or cleanup. Check `git worktree list` after interruptions. Stop targets the direct CLI process.
- Outlines live in browser localStorage per project and origin. Use one tab. Clearing browser data loses them. Reloading interrupts jobs. Large documents may hit storage, CLI argument, request (500,000 characters) or model limits. No streaming or automatic context compaction.
- Adapted the [RAT Stack](https://github.com/joelhooks/rat-stack) shared Effect schema contract and server handler approach. One Node process, React client, no deployment infrastructure.

## Checks

Run `pnpm check`, `pnpm test` and `pnpm build`. With the server running, use `pnpm exec playwright install chromium` then `node smoke.mjs` (or set CHROME to an existing executable). Browser tests intercept model requests. Runner tests use fake CLIs and real temporary Git repositories.
