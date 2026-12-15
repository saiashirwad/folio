# Verifying Folio with Spock

[Spock](https://github.com/leostera/spock/tree/v0.17.0) checks a bounded design and compares real executions with that design. Use it for behavior that depends on the order of events, such as a retry after a lost response or a new zoom after Back.

## Run locally

Use the [normal development setup](development.md#checks). The lockfile pins the CLI as a development dependency. No global install, solver, model account or running Folio instance is needed.

```sh
pnpm spock
pnpm build
pnpm exec playwright install chromium
pnpm spock:browser
```

If Chromium is already installed, set `CHROME` to its executable and skip the download. CI runs the first suite before the build and the browser suite after installing Chromium. The [ordinary tests and smoke workflows](development.md#checks) still cover behavior outside the models, including real IME, caret placement, layout, storage failure and process cleanup.

## What runs

Each row links to the model and its driver. The driver runs Folio and projects the observable result into a small state after each action.

| Model | Execution and checks | Bounds |
| --- | --- | --- |
| [Editor](../tests/spock/editor.spock) | [Effect UI with controlled animation frames](../tests/spock/editor.ts) checks Enter, indentation, removal, cancellation, composition and blur. A new edit can commit while a previous paint is pending. | One retained editor, up to three reports. Inputs represent empty, blank, plain or fenced text. |
| [Passage](../tests/spock/passage.spock) | [Chrome and SQLite](../tests/spock/passage.ts) compare selected Markdown offsets, rendered emphasis, native undo, typed and pasted replacements, cancellation, blur, restore, and reload. | One answer with a repeated bold word. Paste dispatches a browser event without touching the system clipboard. |
| [Writing](../tests/spock/writing.spock) | [Keyboard and focus](../tests/spock/writing.ts) check Enter, Tab, Shift+Tab, switching editors, Escape, clearing and immediately deleting notes, and persistence after reload. | One paragraph and one additional note. |
| [Review](../tests/spock/review.spock) | [Two browser contexts](../tests/spock/review.ts) drag across nested rows, delete, reload, undo, reload and redo while preserving an unselected leaf, edit both fields, and check for a single SQLite revision, intact children, preserved history and rejection of stale saves. | One selected parent and child, one unselected descendant and one competing edit. |
| [History](../tests/spock/history.spock) | [Store edits](../tests/spock/store.ts) compare retyping the original with restoring it, including authorship, cancellation and the order of prior versions. | One answer and five revisions. |
| [Project store](../tests/spock/store.spock) | [Store actions](../tests/spock/store.ts) exercise selection, cursor placement, folding, editing, removal and recovery of unsent follow-ups after remote updates. Check that recovered drafts lose write access and remote updates never echo back. | One topic, two branches and a leaf. The browser suite checks the live editor during a remote fold. |
| [Composer](../tests/spock/composer.spock) | [Effect UI TestHost](../tests/spock/composer.ts) checks send eligibility, ignored keys, exact submitted drafts, cancellation, lost combine sources, and preview announcements against rendered controls. | One component, two submits and two cancels. Parent behavior is outside the model. |
| [Outline](../tests/spock/outline.spock) | [Tree operations](../tests/spock/outline.ts) move a branch across siblings, fold its parent and try to move outside the zoom boundary. Each observation checks tree integrity and descendant visibility. | Two branches, one child and no summaries. |
| [Sync](../tests/spock/sync.spock) | [Client and SQLite store](../tests/spock/sync.ts) exercise lost acknowledgements, identical retries, edits during pull, queue order, reload, history pruning and backup restore with reused revisions. | One tab, two local inserts, one other writer, two epochs and two retained revisions. A controlled transport replaces HTTP and polling timers. |
| [Job](../tests/spock/job.spock) | [SQLite driver](../tests/spock/job.ts) counts returned claims, checks replay receipts and reads the owner's run ID, error, answer count and revision after cancellation, recovery and repeated completion. | One read-only question with a surviving owner and a plain-text answer. Recovery closes and reopens the database. |
| [Follower](../tests/spock/follower.spock) | [Two SQLite connections](../tests/spock/follower.ts) exercise incremental catch-up, pruning, replacement and snapshot refresh. The driver probes the oldest served cursor and compares the reconstructed tree with the host. | Two retained revisions, head through six, one replacement, sequential text edits. |
| [Navigation](../tests/spock/navigation.spock) | [Playwright](../tests/spock/navigation.ts) reads the address, rendered heading and Chromium history after zoom, Escape, Back and Forward. A new zoom drops forward history. | One three-block chain with up to three entries behind the current page. Requires the Chromium Navigation API. |

## Reading a result

1. `spock check` explores reachable states of the specified model and checks its invariants and step properties. A counterexample describes a design failure under the model's assumptions.
2. `spock trace` checks the initial observation and each named post-state. A divergence identifies the first inconsistent line. Compare its input and observed fields with the transition before changing either the code or the specification. Line one is the initial state.
3. The [Effect runner](../tests/spock/verify.ts) requires every field at every step except the sync fields that are only observable intermittently. Each trace must still cover every field, and the suite must exercise every leaf action for its model. [Negative controls](../tests/spock/core.test.ts) exercise a duplicate answer, an incomplete state and a missing action. Action coverage alone does not establish coverage of all orderings.

The sync driver reads the host journal and receipt table through a read-only SQLite connection. It sees the client cursor and epoch on pull requests, receipt values on responses and the confirmed tree when the outbox is empty. Spock infers possible states between observations. The [browser sync suite](../tests/sync-smoke.ts) separately exercises actual HTTP conflicts. When a restore invalidates an earlier receipt before a dependent edit is rejected, downloading and choosing the server copy must set aside the whole unretired queue. Otherwise reload can silently reapply the first edit. The browser tests also block a backup write and a queue deletion. Declining discard must preserve the original queue, and a failed deletion must allow retry. An export can include an already accepted edit if the client has not confirmed it by reading the host history.

The [editor](../tests/spock/editor.ts), [composer](../tests/spock/composer.ts) and [job](../tests/spock/job.ts) drivers ask Spock to find sequences that reach actions and exercise writes. Each distinct allowed sequence runs against a fresh component or SQLite workspace. The job driver repeats the final operation to test idempotency. Only action names come from the generator. Refused triggers can exceed model bounds, so the drivers exclude them. Re-run `pnpm spock` to reproduce the schedules or inspect the search with the pinned CLI.

```sh
pnpm exec spock generate tests/spock/job.spock --search --json
```

The model checker explores the model exhaustively within its bounds. Trace validation covers the recorded executions and projected fields. Neither guarantees every execution of Folio is correct.

## Adding a model

- Define a single bounded model in `tests/spock/<name>.spock`. Start with a failure you want to catch and define legal steps independently of Folio's implementation. Use `pnpm exec spock skill` for the pinned language reference and `pnpm exec spock fmt tests/spock` to format specs.
- Build a driver next to it returning named traces, each starting with `{ state }` and continuing with `{ action, state }`. Use flat fields and include `args` for parameterized actions. Capture actual values at a stable boundary, using barriers for asynchronous steps. Keep diagnostics safe by using synthetic IDs, counts and equality flags.
- Register the driver through `verify` in [core.test.ts](../tests/spock/core.test.ts) or [browser.ts](../tests/spock/browser.ts). Pass an Effect directly, use `Effect.sync` for synchronous fixtures or `Effect.promise` for Playwright. The test-only Spock layer owns CLI invocation, decoding and timeouts. Keep application code independent of it.
- Exercise the failure path by corrupting one observation and confirming the expected line fails. Turn any real counterexample into a deterministic regression schedule.
