# Folio

Folio is a personal reading and coding workspace. Answers read as prose. Select a passage to ask an agent a question or start an outline of your own. Follow-ups live under the passage, and each can become a new reading view.

## Run locally

Use Node 24.22+ or 26 and pnpm. Run `pnpm install`, then `pnpm dev` and visit http://127.0.0.1:4317. To inspect a different local checkout, start with `FOLIO_PROJECT=/absolute/path/to/repo pnpm dev`. The server serves a production build on loopback. Restart to pick up source changes.

The default is a local SPA. Before sharing a project, outlines live only in browser storage for that origin and project. Large folios move from localStorage to IndexedDB when the browser rejects a write for exceeding its quota. Use one tab. Clearing browser data loses unsynced work.

## Pair a phone

Phone mode uses [Tailscale Serve](https://tailscale.com/docs/features/tailscale-serve) for private HTTPS. The agent CLIs and project files stay on your computer. No public tunnel is needed.

1. Connect the computer and phone to the same tailnet. Allow HTTPS for Serve if prompted by Tailscale. Use an available tailnet port 8443. Stop any existing Folio server for this project, then run `pnpm phone` with the same project path and port as before.
2. Open or refresh the desktop URL in the original browser profile first. This seeds the shared workspace from that browser. The desktop server stores a project-specific snapshot under `~/.folio/projects/`. Future local runs also use that snapshot. A new browser will have an empty personal history, so check the desktop view first.
3. Open the printed HTTPS address on your phone. Choose **Add to Home Screen** or **Install app** from your browser. Launch Folio from the home screen and enter the single-use code printed in the computer terminal. A code lasts ten minutes. Press Enter in that terminal for another code.
4. Keep Folio and Tailscale running. Ctrl+C ends the server and its foreground proxy. Restarting requires a new pairing. Reopen the app to collect an answer while the host is still running. Offline navigation shows a reconnect page.

Pairing gives access to the entire chosen workspace, agent subscriptions and Codex worktree execution. Pair only a trusted phone. The remote port requires an authenticated cookie, including for project metadata and sync. The local browser on the Mac uses a separate loopback listener. No password or model key goes into the app URL.

The devices share the tree, including folds. Cursor, focus and model choices are local. Sync checks for changes every few seconds and saves edits immediately. Finish editing on one device before switching. If two devices write the same revision, the second save stops and offers a JSON download. There is no automatic merge. Reloading reads the computer’s version. The host accepts snapshots up to 10 million characters.

## Reading and editing

Open any sidebar **Example** to add an editable session. Try the queue simulator, a two-device editing conflict, or the service split discussion. The last example has 14 nested follow-ups under **When to split**. Search includes archived titles. Archiving keeps the full discussion and hides it from Active.

Use the reply layout selector to compare **Steps** (up to three indents), **Flat** (full width with depth labels) and **Focus** (one exchange with links to the parent and follow-ups).

Use **New topic** for a fresh request. Select text inside a paragraph and choose **Ask** or **Start outline**. A note makes no model call. Use system dictation in text fields. Select several blocks with Cmd-click, then **Combine** for a new topic with source links.

| Outside an editor   | Action                                            |
| ------------------- | ------------------------------------------------- |
| ↑ / ↓               | Move between visible blocks                       |
| Space               | Fold or expand a branch                           |
| ← / →               | Fold or go to parent, expand or go to first child |
| Enter / Shift+Enter | Insert sibling / child                            |
| Tab / Shift+Tab     | Indent / outdent with descendants                 |
| Option+↑ / Option+↓ | Reorder siblings                                  |
| E / A               | Edit / ask                                        |
| Cmd+Enter / Escape  | Zoom into a branch / go up one level              |
| Shift+Space         | Select or deselect for a combined request         |

Type `## Heading` in a block to create a heading. Markdown tables, fenced code and diagrams are single blocks. Use a `mermaid` fence for diagrams rendered exclusively by [Pele](https://pele.run) or a `text` fence to preserve ASCII drawings. Use **Source** to inspect a diagram and **Copy** for raw code. Invalid diagrams show the source. Inside fenced code and pipe tables, Enter inserts a line. Cmd/Ctrl+Enter saves.

## Interactive answers and images

Try asking “Show me how many packets I need to sell to break even. Give me a price slider, ₹8 cost per packet and ₹400 fixed costs.” You can ask a follow-up on the whole visual, just as you would on a paragraph.

- An `html-live` fence runs a self-contained HTML fragment with inline CSS and JavaScript. **Source** reveals the code, **Preview** returns to the same state and **Reset** starts over. Ordinary `html` fences stay code. The outline saves the source, so reloading or reopening a branch resets its controls.
- The preview runs in a sandboxed frame. Its scripts cannot read the parent document or local storage, and its content policy blocks fetches and external scripts. Generated scripts can still use CPU and memory. Keep sensitive inputs out of previews.
- Use an `svg` fence for a static illustration. Include a viewBox and the SVG namespace. Folio displays it as an image.
- Markdown such as `![Packet design](assets/packet.png)` loads a project-relative PNG, JPEG, GIF or WebP up to 10 MiB. The desktop serves the file to paired devices. Paths resolve against the configured project, so files created only in a detached worktree are unavailable. HTTPS images wait for a click before the browser contacts the named host.

## Agent execution

Folio gives each request a private, temporary MCP endpoint on loopback. The Effect AI toolkit advertises `render_html`, `render_mermaid` and `show_image` with their input schemas. Each tool returns a marker that the model places in its answer. Folio replaces it with a normal Markdown block and appends any unplaced visuals. The endpoint closes when the run ends. Pele validates Mermaid at tool time and draws it in the browser.

**Preview prompt** describes the selected provider’s tools. Codex gets live web search and its sandboxed command runner. OpenCode Go gets its native `websearch` tool and project reads, with shell and edits denied. Search queries can go to an external service and are subject to provider availability and billing. Folio does not change global CLI configuration.

- Codex uses the CLI’s ChatGPT login (`codex login`). OpenCode Go uses your installed `opencode` and Go credentials. Check `opencode auth list` and `opencode models`. Models are editable.
- Open **Preview prompt** to inspect what Folio sends. A single follow-up includes its branch and ancestors. Combined requests include each selected branch and its ancestors. A fresh topic starts with only a formatting instruction and your request. The CLI may supply its own instructions and tools. Use trusted projects and avoid sensitive inputs.
- Read-only by default. Go permits file reads. Codex optionally creates a detached worktree from committed HEAD in `~/.folio/worktrees`. Uncommitted edits and changes in other worktrees are excluded. Review and clean up worktrees manually. No automatic merge. On macOS, Stop interrupts the Effect fiber and terminates the CLI process group, escalating after a one-second grace period. Check `git worktree list` after interruptions. CLI permissions are not a VM.
- Requests are independent. Replies attach by ID even if they arrive out of order. Switching notebooks and reloading leave the host job running. Reconnect to the same host within 30 minutes of completion to retrieve the result. Host restarts interrupt active jobs. Large requests may exceed CLI, browser, provider or request limits. The host consumes CLI events internally. Only complete answers appear in the outline. There is no automatic compaction.

## Layout

The design borrows the shared Effect contracts and separate handlers from [RAT Stack](https://github.com/joelhooks/rat-stack). The client uses React and the Atom registry built into `effect/reactivity`.

- `src/domain` contains contracts, tree operations, Markdown import, migration and prompt assembly.
- `src/client/state` holds device-independent session state and actions.
- `src/client/web` binds React to that state and implements the browser view, local persistence and sync.
- `src/server` contains the CLI runner, HTTP handlers, pairing and snapshot storage. The root server entry selects local or phone mode.
- `public` holds the manifest, icons, pairing form and network-only service worker. Private responses never enter a service worker cache.

## Checks

Run `pnpm smoke:stress` after building to exercise 500 sessions, 32 levels of replies, storage recovery and the examples in a disposable workspace.

Run `pnpm check`, `pnpm test` and `pnpm build`. For browser tests, install Chromium with `pnpm exec playwright install chromium` or set CHROME to an existing executable. Run `pnpm smoke` and `pnpm smoke:visuals` against a local server using this repo as its project and run `pnpm smoke:phone` and `pnpm smoke:jobs` after building. The phone test needs OpenSSL and uses disposable local HTTPS with two browser contexts. It does not change Tailscale settings. Model requests in the reading workflow are intercepted. Runner tests use fake CLIs with real temporary Git repositories.
