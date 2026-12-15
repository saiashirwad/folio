# Using Folio

[Back to setup](../README.md)

## Settings

Open **Settings** at the foot of the sidebar. Changes take effect immediately unless marked for startup.

- **Appearance** remembers separate light and dark palettes. Choose **System** to switch automatically. Folio includes T3 Code, T3 Chat, Grove, Ocean, Ember and Iris. Switching themes preserves an open playground’s controls.
- **Reading** adjusts text size, page width, code wrapping and the layout used next time Folio opens. Appearance and reading settings stay in this browser and update across tabs.
- **Agents** shares the composer’s provider and model choices for the current project in this browser. Write access always requires an explicit choice on a request.

## Reading and editing

Highlight text in a parent block or select its row to reveal the fold arrow. Point just left of the text for **↗** to zoom in. Zoom into any block or open a session to give it a stable `/b/<id>` address. Use **Copy link** in the toolbar, or navigate with browser Back and Forward. Opening `/` resumes your last view. A link points into the current project and does not include any content or credentials. To move a local link to your phone, use the same path on the paired HTTPS address. A first-time pairing preserves the destination.

Open any sidebar **Example** to add an editable session. Try the queue simulator, a two-device editing conflict, or the service split discussion. The last example has 14 nested follow-ups under **When to split**. Search includes archived titles. Archiving keeps the full discussion and hides it from Active.

Use the reply layout selector to compare **Steps** (indents adapt to the available width), **Flat** (full width with depth labels) and **Focus** (one exchange with links to the parent and follow-ups).

Use **New topic** for a fresh request. The agent names the session with its first reply. Expand **Original prompt** to read the full request and see which model ran it or click the title to rename it. Search matches both. Use system dictation in text fields.

Click text to edit its Markdown. Select a passage and type or paste to replace it. If a partial selection cuts through Markdown syntax or rendered math, Folio opens the source for review. Drag across rows to select whole blocks. Type to replace them in the first row, or press Backspace or Delete to remove them together. Unselected children stay under the nearest surviving ancestor. Deleting a single block also removes its descendants immediately. Cmd/Ctrl+Z undoes an outline change. Cmd/Ctrl+Shift+Z or Ctrl+Y redoes it. Each tab remembers up to 100 local outline changes. When you reload, Folio restores as many recent changes as fit in the tab’s session storage. Closing the tab or restoring a workspace backup ends that history. A new edit clears redo.

Click away to save, or press Escape to discard a draft. Use your usual undo shortcut while typing. Once the draft is back to its saved text, another undo steps back through the outline. Unsaved typing history stays in the current page. After saving, open **… → Version history** on a block to inspect and restore earlier versions. A restore also keeps the version it replaced. Folio keeps up to 20 earlier versions per block, fewer for large blocks. History syncs with your workspace. Removing sensitive text from a block can leave it in its history.

Hover over **…** to see who wrote the current version and whether a human edited an agent response. For new agent responses, history can also show the provider and model. Older blocks use the block kind to estimate authorship. History and generation metadata stay out of prompts.

Select a passage in either direction and choose **Ask** to attach a follow-up to its first block in reading order. Press Escape to clear a selection. To combine separate blocks as sources, Cmd-click each one and choose **Combine**.

Open the arrow beside **Ask** on a selection or the **…** menu on a block. These agent actions run read-only and survive a reload.

- **Rewrite…** on a parent includes every descendant, even inside folded branches. The agent can revise notes and answers in place. Questions, empty rows and busy blocks provide context only. **Undo rewrite** on the parent restores the rows changed by that run and leaves later edits alone. To change only part of a block, select the passage before choosing **Rewrite…**. For a selection that crosses Markdown formatting, use the whole block if Folio cannot locate the exact text. When you drag across rows, only highlighted blocks are included. Choose **Undo rewrite** on the first block to undo the group.
- **Summarize** shortens a passage within one block or a leaf immediately. On a parent it folds the branch and shows a summary. Expand to read the original, or choose **Remove summary** to discard the summary and keep the branch open. For multiple selected rows, it adds a short follow-up using only the highlighted text and leaves the originals intact.

- **Make a playground** asks for an interactive example with controls you can change.
- **Test me** asks for one prediction or application question. Choose **Answer** to get feedback on your reasoning.
- **Brainstorm** asks about one assumption or trade-off. Choose **Respond** to explore the implications.

These choices apply once. **Ask** still opens a blank prompt.

When zoomed in, use the arrows beside the breadcrumbs to open the previous sibling, parent or next sibling. Headings step between sections and questions step between follow-ups under the same parent. Hover an arrow to see its destination. Click a breadcrumb to choose a sibling at that level, or choose the checked item to open that ancestor. The first breadcrumb lists sessions. Use ↑ and ↓ to move, Enter to open and Escape to close.

In Steps and Flat, completed follow-ups show the answer inline. Click the speech bubble beside the first answer to show or hide the original prompt and selected passage. The depth button on the revealed prompt focuses that branch. Moving the keyboard cursor onto a hidden prompt shows it until the cursor leaves. Notes, running requests, failures and worktree paths stay visible. Focus keeps its branch links.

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

While editing prose, Enter creates a sibling after the current branch. Tab nests it under the preceding sibling. Shift+Tab moves it up one level, immediately after its former parent. Both keep the block in focus and move its children with it. Shift+Enter adds a line break. ↑ and ↓ save the draft and continue editing the previous or next visible node at the first or last line.

When a button or link has focus, Enter, Space and Tab belong to it.

Type `## Heading` in a block to create a heading. Markdown tables, fenced code and diagrams are single blocks. Use a `mermaid` fence for diagrams rendered exclusively by [Pele](https://pele.run) or a `text` fence to preserve ASCII drawings. Use **Source** below a diagram to inspect it. Invalid diagrams show the source. Inside fenced code, display math and pipe tables, Enter inserts a line. Cmd/Ctrl+Enter saves.

## Mathematics

Write inline math as `$e=d+c$` or `\(e=d+c\)`. For a display equation use `\[ ... \]` or put `$$` on its own line above and below the expression. KaTeX renders the equation locally. Edit the block to see its source. Selecting part of a rendered formula quotes the whole expression once as LaTeX.

Use GFM footnotes such as `Claim[^source]` with a matching `[^source]: Explanation` below the paragraph. Each block keeps the definitions it needs, so its notes and return links work when you zoom in or move the block.

## Interactive answers and images

**Ask about this state** captures the controls at the moment you click. Expand **Captured state** to review the values, then choose **Remove state** to send the source alone. Nothing is sent until you submit. The snapshot is saved with the question. Reloading a playground runs its source again from its initial values.

**Revise** opens a prompt for a new version. Try “Add a second line so I can compare the two strategies.” Folio keeps the original and adds the new playground as a child. Choose **Revisions** to visit a branch or **Previous** to return. Revising the original again creates a sibling version.

Native sliders, number inputs, checkboxes, selected radio buttons, selects and outputs are collected on request. For other simulation values, update `window.folioState = {steps, loss}` as the simulation runs. Only flat strings, numbers and booleans are included, up to 32 pairs of 160 characters each. The automatic collector skips free text, password and file inputs, and elements marked `data-private`. The playground can supply its own values, so review the snapshot before sending sensitive information.

Try asking “Show me how many packets I need to sell to break even. Give me a price slider, ₹8 cost per packet and ₹400 fixed costs.” You can ask a follow-up on the whole visual, just as you would on a paragraph.

- An `html-live` fence runs a self-contained HTML fragment with inline CSS and JavaScript. The reset arrow below the visual restarts just that playground. Use **Revise** to request changes. Ordinary `html` fences stay code. The outline saves the source, so reloading or reopening a branch resets its controls.
- The preview runs in a sandboxed frame. Its scripts cannot read the parent document or local storage, and its content policy blocks fetches and external scripts. Generated scripts can still use CPU and memory. Keep sensitive inputs out of previews.
- Use an `svg` fence for a static illustration. Include a viewBox and the SVG namespace. Folio displays it as an image.
- Markdown such as `![Packet design](assets/packet.png)` loads a project-relative PNG, JPEG, GIF or WebP up to 10 MiB. The desktop serves the file to paired devices. Paths resolve against the configured project, so files created only in a detached worktree are unavailable. HTTPS images wait for a click before the browser contacts the named host.

## Agent execution

Folio asks agents to prefer Mermaid for diagrams and reserve ASCII for explicit requests. For custom visuals, use CSS variables `--bg`, `--surface`, `--ink`, `--dim`, `--line`, `--accent` and `--onAccent`. Canvas scripts can listen for `foliothemechange` on the window and read the new colors with `getComputedStyle(document.documentElement)`. Folio styles native controls and offers optional classes for a responsive row of controls (`.controls`), a numeric result (`.metric`), chart labels (`.legend`) and a highlighted explanation (`.callout`). No imports are needed. Use `button.primary` for the main action. Native controls follow the active palette. Use `--accent` and `--you` for contrasting series and reserve custom colors for meaningful distinctions inside the drawing.

Folio gives each request a private, temporary MCP endpoint on loopback. Agents can call `visual_style` for drawing guidance. Playground requests and revisions receive it directly. The Effect AI toolkit also advertises `render_html`, `render_mermaid` and `show_image` with their input schemas. Each rendering tool returns a marker that the model places in its answer. Folio replaces it with a normal Markdown block and appends any unplaced visuals. The endpoint closes when the run ends. Pele validates Mermaid at tool time and draws it in the browser.

**Preview prompt** describes the selected provider’s tools. Codex gets live web search and its sandboxed command runner. OpenCode Go gets its native `websearch` tool and project reads, with shell and edits denied. Search queries can go to an external service and are subject to provider availability and billing. Folio does not change global CLI configuration.

- Codex uses the CLI’s ChatGPT login (`codex login`). OpenCode Go uses your installed `opencode` and Go credentials. Check `opencode auth list` and `opencode models`. Models are editable, and a blank model uses the provider’s default. Codex runs its default model with medium reasoning effort.
- Open **Options** to change the provider, model or access. When writing is enabled, **New worktree** stays visible even with options closed. Expand **Preview prompt** to inspect what Folio sends. A single follow-up includes its branch and ancestors. Combined requests include each selected branch and its ancestors. A fresh topic starts with only a formatting instruction and your request. The CLI may supply its own instructions and tools. Use trusted projects and avoid sensitive inputs.
- Read-only by default. Go permits file reads. Codex optionally creates a detached worktree from committed HEAD in `~/.folio/worktrees`. Uncommitted edits and changes in other worktrees are excluded. Review and clean up worktrees manually. No automatic merge. On macOS, Stop interrupts the Effect fiber and terminates the CLI process group, escalating after a one-second grace period. Check `git worktree list` after interruptions. CLI permissions are not a VM.
- The server saves a question and its job together in SQLite. You can close every browser window while the job runs. The server adds the complete answer to its branch once, even when several tabs are watching. It runs four requests at a time and queues the rest. Stop also cancels a queued request. A writable request shows its worktree path as soon as the worktree exists.
- The Mac must stay running. One server runs each project: a second one for the same project refuses to start, even on another port. A server restart picks up queued jobs. A CLI interrupted mid-run leaves a retryable question and is not run again. A crashed server can leave its CLI running, so check for that and for partial edits before retrying a write.

## Pair a phone

Phone mode uses [Tailscale Serve](https://tailscale.com/docs/features/tailscale-serve) for private HTTPS. The agent CLIs and project files stay on your computer. No public tunnel is needed.

1. Connect the computer and phone to the same tailnet. Allow HTTPS for Serve if prompted by Tailscale. Folio uses HTTPS port 8443 or, if occupied, 10000. It leaves existing routes alone. Stop any existing Folio server for this project, then run `bun cli.ts service install --phone` for background access or `pnpm phone` for foreground access with the same project path and port as before.
2. Open or refresh the desktop URL in the original browser profile first. Folio imports a previous JSON snapshot or initializes SQLite from that browser. The project path identifies the database.
3. Run `bun cli.ts pair` on the Mac (add `--port` for a custom port). Open the printed HTTPS address on your phone. Choose **Add to Home Screen** or **Install app** from your browser. Launch Folio from the home screen and enter the single-use code printed in the computer terminal. An unused code expires after ten minutes or when the private gateway disconnects. Paired phones stay signed in through gateway retries. Run the same command to replace a lost or expired code.
4. Keep Folio and Tailscale running. If Tailscale is unavailable at startup, the local server stays up and retries the gateway every 30 seconds. Ctrl+C ends a foreground server and its proxy. Reinstall the service without `--phone` to turn off remote access. A gateway that drops and reconnects keeps paired phones signed in. Restarting Folio requires a new pairing. Reopen the app to collect an answer while the host is still running. Offline navigation shows a reconnect page.

### Open a computer from Folio Connect

[Folio Connect](https://folio.texoport.in/) is an optional address book for private instances. It requires no Folio account. Both devices still need access to the same tailnet. Update and restart older Folio servers before using the launcher so they serve the private `/open` page.

1. Run `bun cli.ts pair` on the computer as described above. Paste **only the address** into Folio Connect. Its `/open` URL works too. Include the port and select **Remember** to keep it in this browser. If an older saved address has no port, click it and choose the port printed by `folio pair`. The launcher saves that choice on this device.
2. Choose **Open** and check that the address bar shows your computer’s exact `.ts.net` address and port printed by `folio pair` before entering the code. Never paste a code on the public site.
3. On later visits choose a saved computer. **Forget** removes the address from this browser. It does not revoke a paired session. Restart the private server to invalidate all pairing cookies.

Cloudflare receives ordinary requests for the public page and its assets. The launcher sends no server list, pairing code, workspace or agent credentials to Cloudflare. The browser opens the private address directly. You can always skip the launcher and use the private URL instead.

Pairing gives access to the entire chosen workspace, agent subscriptions and Codex worktree execution. Pair only a trusted phone. The remote port requires an authenticated cookie, including for project metadata and sync. The local browser on the Mac uses a separate loopback listener. No password or model key goes into the app URL.

The devices share the tree, including folds. Each tab keeps its current view. Changes queue in browser storage until the server acknowledges them. Reopening Folio from that browser retries unacknowledged changes. Independent edits merge, including questions asked under the same paragraph. If two devices change the same text, sync pauses and offers a download of the local changes. Save that copy before choosing the server version. The changes you set aside stay on that device until you delete them, as do queued changes that can no longer be read. Offline page loads still require reconnecting to the host.
