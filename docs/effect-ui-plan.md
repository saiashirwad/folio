# Folio cutover to Effect UI

[Issue 1](https://github.com/saiashirwad/folio/issues/1) replaces the Atom requirement. Ship one browser client. Keep Effect, the CLI, providers, gateway, launcher, URLs and playground format. No parallel store, React bridge or runtime flag.

## Freeze the comparison first

Inspected main at `1d99b9ba10f067f1965863a2c85549ec4a2549bf`. The tree, store and concurrency suites passed (42 tests) in a disposable checkout. At implementation start resolve latest main again, record its full SHA in `docs/benchmarks/` and capture production traces **before** changing code. Keep that baseline fixed. Reconcile later main changes before release and rerun affected cases.

Trace these observed paths separately. Their relative costs are unmeasured.

- `state/store.ts` clones the tree per change. `domain/tree.ts` rebuilds parents for path lookup. `web/sync.ts` calls `diff`, which enumerates both block dictionaries even though POST already sends pairs.
- `server/workspace.ts` serializes, parses and validates the snapshot on write and clones for job updates. GET `/workspace?since=N` returns 204 or a snapshot. Measure CPU, allocation, JSON bytes and SQLite/WAL bytes per action, including polling and job completion.

## Integration owner and dependency pin

Use [upstream 9a74c82](https://github.com/Effect-TS/ui/tree/9a74c8278e18ceea2ef0aa153d1b78fb69a8694a). Its published snapshot declares peer `effect ^4.1.4`. An isolated pnpm 11.13.0 install and clean frozen reinstall succeeded with Effect 4.2.1. The upstream counter and browser mount type-checked with TypeScript 7.0.2. This probe leaves Folio unchanged.

```sh
pnpm add -E effect@4.2.1 @effect/platform-node@4.2.1 @effect/ui@https://pkg.pr.new/Effect-TS/ui/@effect/ui@9a74c82
```

Keep strict mode, enable `exactOptionalPropertyTypes`, fix omitted fields and commit manifest and lockfile together. Upgrade by checking the candidate tarball's peer range and upstream examples, replacing the SHA in that command, aligning Effect packages if needed, reviewing integrity and running the clean verification below. The snapshot reports 0.0.0, so retain the URL pin.

Integration owns dependencies, config, benchmark harness, shared test fixtures and final entry switch. Publish the domain and sync signatures below first with a fixture for local edit, remote completion, duplicate acknowledgement and conflict. Both lanes use those fixtures in tests only. Merge data then UI on the integration branch and release together.

## Fable owns domain, persistence and transport

### Shared contract

Freeze the existing Block and Change schemas, including nullable before/after pairs. A typed operation (edit, insert, remove, move, fold, combine, rewrite, Ask, retry or completion) carries every generated ID. Plan against an indexed view. Only the server merges the original pairs into the authoritative state. Undo issues a fresh change.

```ts
type Index = {
  tree: Tree;
  parent: Map<string, string>;
  citedBy: Map<string, Set<string>>;
  runningIds: Set<string>;
};
type Delta = {
  revision: number;
  put: Block[];
  del: string[];
  roots?: string[];
};
type Page = { epoch: string; head: number; deltas: Delta[] };
type Receipt = { epoch: string; revision: number };
```

Keep the existing ID dictionary for direct lookup. In a write transaction, stage touched blocks, root order, parent and reverse citation changes in a sparse overlay. Later operations in that transaction read earlier writes. Check child existence, single ownership, reachability, cycles, surviving children and citations of removed blocks, and running block ownership. Walk old and new ancestor paths for summary invalidation. Use indexed paths for prompt construction too. After COMMIT publish the staged changes to the index. Reload on external revision mismatch. Test rollback after staged writes and settling two corrupt jobs in one claim.

### Delivery

- Retain POST /workspace for first-run and explicit snapshot replacement. Handle an empty revision-zero database, reset the epoch on replacement and keep browser v1/v2/v3 and IndexedDB imports with acknowledgement-only migration flags. Keep the service worker network-only.
- Bootstrap with GET /workspace returning the snapshot, revision and epoch. GET /changes?since=N&epoch=E returns contiguous after-images from N+1, 204 at head or 410 on epoch mismatch, ahead of head or missing history. Bound the journal and prune inside the transaction. Recover on 410 with a snapshot and pending replay.
- POST /changes sends the immutable original body and a protocol version header. Keep the header on other mutating requests too. Reject stale clients with 426 before writing. Persist affected rows, ordering, canonical corrections, job transitions, revision, delta and receipt atomically. Keep receipts beyond journal retention. Duplicate IDs receive the original revision. Assign canonical after-images directly to confirmed state.
- Keep the read cursor separate from receipts. Replay pending changes over confirmed state for display only. Retire a change after its receipt and a matching epoch cursor at or beyond that revision. On local conflict preserve the draft and the original queued bytes. A 409 keeps the queue recoverable for export, retry or explicit set-aside. Never send a rebased before-image.
- Own sync in project scope across navigation. Keep existing storage keys and both browser stores. Seed monotonic ordering from restored entries, serialize dependent edits and tolerate duplicate replay from two tabs. Warn on storage failure and keep sending from memory. Stop waits for its Ask to reach the host and surfaces the specific failure. Keep independent jobs concurrent.

### Acceptance fixtures

1. Two clients edit T0 to T1 and T2. In either order the second POST gets 409 even after a poll. The original request remains exportable.
2. Drop the response after a committed Ask, reload and replay the same bytes twice after journal pruning. Recover through 410. Expect one job, one answer, one receipt and no rollback of visible text.
3. Invalid model on retry yields a delta with an error, cleared obsolete worktree and invalidated branch summary. A different session completing must preserve local focus, draft, selection, scroll and frame.
4. Test storage exhaustion, immediate Stop, backwards clock between insert and edit, current cursor after restore, and concurrent child insertion during deletion. Count visits and bytes for a single edit, a many-source Ask and a wide sibling insertion separately.

## Sonnet owns Effect UI and browser behavior

- In `src/client/web/main.ts` launch `Layer.launch(BrowserHost.mount(App, {}, root)).pipe(Effect.runFork)` with project services provided. Import `BrowserHost` and `Html` from `@effect/ui/html`. Use `Html.component({...}).make({ init, update, view, ... })`, Schema models/props, `UiSchema.TaggedEnum`, pure `$.evolve`, `Command.Service` and `Subscription.make(name, deps, build)` from the [pinned guide](https://github.com/Effect-TS/ui/blob/9a74c8278e18ceea2ef0aa153d1b78fb69a8694a/LLMS.md).
- A project-scoped Context.Service owns the indexed workspace, pending overlay and ordered change stream. Command handlers use this service. Only the mounted App starts durable commands such as commit and Stop. Children emit intent. Keep recovery actions for download, set-aside, deletion, damaged import dismissal and starting empty. Keep history entries small and use the existing route adapter for own-key lookup, missing-block notices, editor settlement before Back and scroll memory on main.
- Project stable props for the current section. Reader owns the nested li, kids and guide skeleton and keys each Row body by ID. Preserve unchanged references and omit absent keys. Derive active, keyboard, selected, editing and composing flags per row. Compute visible source labels and revision links from indexed paths. Derive busy roots from running IDs and filter precomputed session labels synchronously. Keep settings outside the hidden sidebar.
- Keep drafts local. Report dirty transitions to App, settle once on blur or commit and recover a deleted target as a read-only new draft. Compute prompt preview only when open. Handle structured Tab with controlled text and caret, respect IME, and use scoped DOM listeners for native focus zones, passage selection and layout anchors. Test native keyboard activation and Back while editing.
- Cache Pele output by source separately from recoloring by theme and row surface. Update iframe colors in place. Check zero Markdown parses, Pele renders or frame reloads on cursor moves and zero workspace writes while typing. Verify rich block identity in a real browser. Component keys alone cannot guarantee iframe continuity across DOM reparenting.
- Share `domain/markdown.ts` unified/remark rules. Render safe nodes for GFM, footnotes, math, highlighted code, links, images and SVG. Keep raw HTML inert, remote image consent and sandbox state privacy intact. Lazy-load expensive renderers, use Pele alone for Mermaid and bound cached output by bytes with source/options/theme keys. Update frame themes in place. Start with containment and measured intrinsic sizes. Require traces before workers or windowing, including transfer/cancellation costs. Protect Find, selection, accessibility, anchors, deep links and focus.
- Port store assertions to pure update and `TestHost` tests from `@effect/ui/testing`. Fable owns protocol and migration tests. Integration switches `index.html`, removes old components, hooks, Atom registry, React dependencies/types, JSX and lint settings, updates AGENTS and README, and audits imports, pnpm graph and built chunks. Keep existing Playwright coverage.

## Migration and reversal

Rehearse on an isolated copy with fake agents. Quiesce writers, save a consistent SQLite backup (including WAL contents), verify integrity and retain old assets, schema version and browser queues. In one transaction decode and validate `workspace.tree`, populate `blocks(id, json)`, root order and revision metadata, initialize the journal at that revision, preserve jobs and receipts, compare reconstructed snapshot and set user_version last. Test interruption, corrupt input, repeat open and old unsent changes. Keep changes and jobs table layouts intact for positional legacy inserts. Put the journal in its own table. Replace the old workspace tree with a deliberately invalid tombstone at a positive revision so an old server fails closed. Test this with the baseline reader. Rotate the epoch on restore, including restores reusing revision numbers. Test reload handling for obsolete clients.

Before reopening writes, rollback by restoring verified backup and matching client/server assets. After writes, freeze again and back up the new database. Materialize current records into the legacy workspace row at current revision in a copy, retaining current jobs and receipts. Validate with the old reader, compare IDs/order/content, reopen offline queues and check duplicate replay before switching. If validation fails, stay on the new copy and preserve both backups. Never rewind accepted edits or rerun completed jobs.

## Release evidence

- Keep the 500-session, 32-level stress test. Seed 1,000 sessions and exactly 100,000 blocks with wide lists, articles, math, tables, code, Pele and interactive frames. Compare the same visible 20 paragraphs in small and large fixtures on identical hardware, browser, viewport and CPU settings with disposable databases and fake CLIs.
- Report median and p95 over at least 50 warm samples per scenario. Separate main-thread work from event-to-next-paint. Desktop p95 targets are under 4 ms for typing and cursor, 8 ms for fold, 5 ms for cached diagrams, 50 ms to loaded session content and 30 ms to filtered results. Report frame misses at native refresh including 8.3 ms at 120 Hz, cold start, first render, long tasks, retained memory after switching, payloads and writes separately. Include throttled mobile and real phone checks. Publish traces, bottlenecks and gaps for misses.
- Gate CI on counts and correctness. Typing causes zero workspace writes or unrelated Markdown renders. Cursor moves remount zero rich blocks. Single edits visit only affected records and paths. Background completion preserves editor, selection, scroll and frame state.
- From a clean checkout without dist run `pnpm install --frozen-lockfile`, `pnpm check`, `pnpm test`, `pnpm build`, `pnpm exec playwright install --with-deps chromium`, then `pnpm smoke` and each `pnpm smoke:<suffix>` in order — visuals, jobs, sync, cleanup, stress, phone, connect.
- Map issue acceptance cases to tests. Cover archive/restore, examples, prompts, themes/layouts, sibling/map/history links, pointer and keyboard editing, native controls, IME, undo, rewrites and summaries. Exercise both providers, preview parity, read-only and explicit writes, quizzes, brainstorming, playground revisions, Stop failure, retry, final-only output, reload and closed-tab completion. Exercise desktop/phone conflicts in both orders, lost acknowledgement, offline replay, expired pairing, PWA and private gateway launch.
