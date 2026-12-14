# Moving a folio to block rows, and back

[Back to development](development.md)

A server from before this change stores the whole folio as one JSON snapshot in the `workspace` row and rewrites it on every edit. The current server stores one row per block in `blocks`, the root order and history name in `meta`, and the after-images of recent revisions in `journal`. The `changes` (receipts) and `jobs` tables keep their layout, and so does the `workspace` row: it still holds the revision, but its `tree` is a marker the old server cannot decode.

Reload open tabs after upgrading. The new server rejects writes from older clients with HTTP 426. Queued edits stay in each browser’s storage for replay after reload.

## What the first start does

Opening a project with the current server migrates it once. There is nothing to run.

1. It takes the project's claim, so it refuses to start while an older server is still running for that project.
2. It writes a verified copy of the database, WAL contents included, next to it as `<hash>.v1-r<revision>.sqlite`. Keep this file until you are sure you will not go back.
3. In one transaction it decodes and checks the snapshot, writes the block rows and root order, reads them back and compares them with the snapshot, starts a new history (epoch) with an empty journal at the same revision, replaces the snapshot with the marker and sets `user_version` to 2 last.

A corrupt snapshot, a full disk or a crash leaves the database exactly as the old server wrote it, and the next start tries again. Jobs and receipts are not rewritten: a queued Ask still runs once, and a change sent before the migration still gets its old revision back.

After the migration an old server fails closed on this database. It cannot read the folio, seed over it or settle a job, and answers 500 until the matching database is put back.

## Going back

Find the database first. Stop the server before every command below: each one refuses while a server holds the project.

```sh
node src/server/migration.ts file /path/to/project
```

**Before any edit was saved by the new server**, put the automatic backup back and start the old server and its assets:

```sh
node src/server/migration.ts restore ~/.folio/projects/<hash>.v1-r<revision>.sqlite ~/.folio/projects/<hash>.sqlite
```

**After edits were saved**, the backup is behind. Do not restore it: that would drop accepted edits and could run finished jobs again. Take a backup of the current database, then build a copy in the old layout from it:

```sh
node src/server/migration.ts backup ~/.folio/projects/<hash>.sqlite ~/folio-rows-backup.sqlite
node src/server/migration.ts legacy ~/.folio/projects/<hash>.sqlite ~/folio-legacy.sqlite
node src/server/migration.ts restore ~/folio-legacy.sqlite ~/.folio/projects/<hash>.sqlite
```

`legacy` leaves the source untouched. It writes the current blocks into the `workspace` row of the copy at the current revision, keeps jobs and receipts, removes the new tables, then reads the copy back the way the old server does and compares ids, order and content. If that check fails it deletes the copy and you stay on the current database with both backups. With the old server on the copy, finished jobs stay finished, queued ones run once, and a browser's unsent changes replay to their receipts.

`restore` checks the incoming file, keeps the database it replaces as `<hash>.replaced-<uuid>.sqlite` and, when the incoming file is in the new layout, gives it a new epoch. A restore can reuse revision numbers for different content, so every reader of the replaced history is told its history is gone (410) and takes a fresh snapshot. Starting the current server on a legacy copy migrates it again, also under a new epoch.

Rehearse on a copy with fake agents before switching a real folio: `tests/rows.test.ts` runs this whole path, including the old server's own reader from the baseline commit when Git has it.

## Limits

- The journal keeps the last 512 revisions. A reader further behind, or from another epoch, takes a snapshot. Receipts are kept without limit.
- A block still stores its children as one list, so adding a child to a block with thousands of children rewrites that one row and sends it whole.
- Replacing the folio through `POST /workspace` rewrites every row and starts a new epoch.
