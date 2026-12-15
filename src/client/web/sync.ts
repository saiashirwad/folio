import { Data, Effect, Schedule, Schema } from "effect";
import { get, set } from "idb-keyval";

import { Change, diff, equal, mergeOrder } from "../../domain/changes.ts";
import { adopt, type Block, type Tree } from "../../domain/tree.ts";
import { Workspace } from "../../domain/workspace.ts";
import { jsonHeaders } from "./ports.ts";
import {
  clearQueued,
  dropItem,
  keepItem,
  readItems,
  type Saved,
} from "./storage.ts";

// `touched` names every block added, replaced or removed since the last call.
type Listener = (tree: Tree, touched: ReadonlySet<string>) => void;
type Action = [label: string, run: () => void];
const reload = () => location.reload();
const reconnect: Action = ["Reconnect", reload];
const decodeChange = Schema.decodeUnknownSync(Schema.fromJsonString(Change));
class SaveError extends Data.TaggedError("SaveError")<{ message: string }> {}

const blockIds = (change: Change) =>
  change.blocks.map(([a, b]) => (b ?? a)!.id);
// Shows a change on a tree it may not have been planned against. Display only:
// the queued bytes go to the host as written, and only the host merges or rejects
// them. Writes `tree.blocks` and returns the tree over them.
function show(tree: Tree, { blocks, roots }: Change): Tree {
  for (const [a, b] of blocks) {
    if (!b) {
      delete tree.blocks[a!.id];
      continue;
    }
    const current = tree.blocks[b.id];
    // An insertion already there was accepted, and may have been answered since.
    if (!a) {
      tree.blocks[b.id] = current ?? b;
      continue;
    }
    if (!current) continue;
    const next: Block = {
      ...current,
      children: mergeOrder(a.children, b.children, current.children, "preview"),
    };
    for (const key of new Set([...Object.keys(a), ...Object.keys(b)]) as Set<
      keyof Block
    >) {
      if (key === "children" || equal(a[key], b[key])) continue;
      if (b[key] === undefined) delete next[key];
      else Object.assign(next, { [key]: b[key] });
    }
    tree.blocks[b.id] = next;
  }
  return {
    roots: roots ? mergeOrder(...roots, tree.roots, "preview") : tree.roots,
    blocks: tree.blocks,
  };
}

if ("serviceWorker" in navigator)
  void navigator.serviceWorker.register("/sw.js").catch(() => {});
function status(text: string, ...actions: Action[]) {
  const box = document.getElementById("connection-status");
  if (!box) return;
  box.replaceChildren();
  if (!text) {
    box.removeAttribute("style");
    return;
  }
  box.style.cssText =
    "position:fixed;left:50%;transform:translateX(-50%);bottom:24px;z-index:50;width:min(85vw,36rem);color:white;background:#232b3b;border-radius:9px;padding:12px 16px;font:14px/1.5 system-ui;box-shadow:0 3px 18px #0002";
  box.append(text + " ");
  for (const [label, run] of actions) {
    const button = document.createElement("button");
    button.textContent = label;
    button.style.cssText =
      "display:inline;color:white;text-decoration:underline;cursor:pointer;margin-right:12px";
    button.onclick = run;
    box.append(button);
  }
}
function download(name: string, data: unknown) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(
    new Blob([JSON.stringify(data)], { type: "application/json" })
  );
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
const post = (route: string, body: string) =>
  fetch(route, {
    keepalive: new TextEncoder().encode(body).length < 60000,
    method: "POST",
    headers: jsonHeaders,
    body,
  });
async function read() {
  const res = await fetch("/workspace");
  if (!res.ok) throw Error("Cannot read folio");
  return Schema.decodeUnknownSync(Workspace.read)(await res.json());
}

export async function connectWorkspace(
  project: string,
  { session: { tree: initial }, exists, damaged }: Saved
) {
  const prefix = "folio:outbox:" + encodeURIComponent(project) + ":";
  // Changes that will not be sent again. Only an explicit choice deletes them.
  const aside = "folio:unsynced:" + encodeURIComponent(project) + ":";
  // Lasting messages wait here while connection warnings come and go.
  const notices: [string, ...Action[]][] = [];
  const rest = () => status(...(notices[0] ?? [""]));
  const dismiss = () => {
    notices.shift();
    rest();
  };
  const notify = (message: string, name: string, data: unknown) =>
    notices.push([
      message,
      ["Download", () => download(name, data)],
      ["Dismiss", dismiss],
    ]);
  const unreadable =
    "Couldn’t read this browser’s earlier saved folio. It has been left untouched.";

  // The host's tree as of `cursor`. Receipts never move the cursor.
  let confirmed: Tree = { roots: [], blocks: {} };
  let epoch = "";
  let cursor = 0;
  // `confirmed` plus queued changes. The dictionary is updated in place, so only
  // affected blocks are visited. Blocks are replaced, never mutated.
  let view: Tree = { roots: [], blocks: {} };
  let listener: Listener | undefined;
  let paused = false;
  let warned = false;
  let unstored = false;
  const full = "Browser storage full. Keep this tab open until saved.";
  function warn(message: string) {
    warned = true;
    status(message);
  }

  // Keys sort oldest first, even when the clock steps backwards.
  let stamp = 0;
  let seq = 0;
  // Persist before dispatch. A reload can replay an unacknowledged change safely,
  // even if another tab has already sent it.
  const queue: {
    key: string;
    body: string;
    change: Change;
    stored: Promise<"local" | "indexed" | void>;
    // The host has it. It stays queued until the cursor reaches this revision.
    receipt?: typeof Workspace.saved.Type;
  }[] = [];
  const unsent = () => queue.filter((item) => !item.receipt);
  function enqueue(change: Change) {
    stamp = Math.max(stamp, Date.now());
    const key =
      prefix + stamp + "-" + String(seq++).padStart(8, "0") + "-" + change.id;
    const body = JSON.stringify(change);
    // A private copy of what will be sent: callers cannot alter it.
    const copy: Change = JSON.parse(body);
    const stored = keepItem(key, body).catch(() => {
      unstored = true;
      // A conflict message holds the only way out, so leave it up.
      if (!paused) warn(full);
    });
    queue.push({ key, body, change: copy, stored });
    return copy;
  }
  // Rebuilds every block that may differ: what the host changed and what is still
  // queued. Unchanged blocks keep their references.
  function rebase(dirty: Set<string>, replaced = false) {
    for (const { change } of queue)
      for (const id of blockIds(change)) dirty.add(id);
    const before = new Map<string, Block | undefined>();
    for (const id of dirty) {
      before.set(id, view.blocks[id]);
      if (Object.hasOwn(confirmed.blocks, id))
        view.blocks[id] = confirmed.blocks[id];
      else delete view.blocks[id];
    }
    let next: Tree = { roots: confirmed.roots, blocks: view.blocks };
    for (const { change } of queue) next = show(next, change);
    const touched = new Set<string>();
    for (const [id, old] of before)
      if (!equal(old, view.blocks[id])) touched.add(id);
      else if (old) view.blocks[id] = old;
    const roots = equal(view.roots, next.roots) ? view.roots : next.roots;
    // Restoring even a byte-identical snapshot ends the old undo history.
    if (!replaced && !touched.size && roots === view.roots) return;
    view = { roots, blocks: view.blocks };
    listener?.(view, touched);
  }
  // Replaces the confirmed state. Returns the blocks that may have changed.
  function load(snapshot: typeof Workspace.read.Type) {
    const { tree } = snapshot;
    if (!tree) throw Error("Missing workspace");
    const dirty = new Set([
      ...Object.keys(confirmed.blocks),
      ...Object.keys(tree.blocks),
    ]);
    confirmed = tree;
    epoch = snapshot.epoch;
    cursor = snapshot.revision;
    // A receipt from another history says nothing about this one. Send again.
    for (const item of queue)
      if (item.receipt?.epoch !== epoch) delete item.receipt;
    return dirty;
  }
  const copyAside = (key: string, body: string) =>
    keepItem(aside + key.slice(prefix.length), body);
  function expired() {
    paused = true;
    status("Pairing expired.", reconnect);
  }
  function exportChanges(entries: typeof queue) {
    const changes = entries.map((item) => item.change);
    download("folio-unsynced.json", { project, tree: view, changes });
    return changes.length;
  }
  // Entries stay stored for the new client to send.
  function outdated() {
    paused = true;
    const actions: Action[] = [["Reload", reload]];
    if (unsent().length)
      actions.push(["Download changes", () => exportChanges(unsent())]);
    status("Folio was updated. Reload to continue.", ...actions);
  }
  async function useServer(exported: number, message: string) {
    const changed = () => {
      if (queue.length === exported) return false;
      conflict("You made more edits since that download. " + message);
      return true;
    };
    if (changed()) return;
    if (!confirm("Set these unsynced changes aside and open the server copy?"))
      return;
    const entries = queue.slice();
    status("Setting changes aside…");
    // Copy the whole batch before removing anything. If a copy fails and
    // the reader declines to discard, the original queue must stay intact.
    const local: string[] = [],
      indexed: string[] = [];
    for (const { key, stored } of entries) {
      const where = await stored;
      if (where === "local") local.push(key);
      if (where === "indexed") indexed.push(key);
    }
    try {
      for (const { key, body } of entries) await copyAside(key, body);
    } catch {
      if (changed()) return;
      if (!confirm("No room to keep a device copy. Discard the changes?")) {
        conflict(message);
        return;
      }
    }
    if (changed()) return;
    try {
      await clearQueued(local, indexed);
    } catch {
      status(
        "Could not clear queued edits. Keep this tab open.",
        ["Retry", () => void useServer(exported, message)],
        ["Back", () => conflict(message)]
      );
      return;
    }
    if (!changed()) location.reload();
  }
  function conflict(message: string) {
    paused = true;
    status(message, [
      "Download changes",
      () => {
        // A restore can invalidate earlier receipts before the next pull.
        // Include every unretired edit so reload cannot resend a set-aside edit.
        const exported = exportChanges(queue);
        status(
          "Keep this copy to recover your edits.",
          ["Use server copy", () => void useServer(exported, message)],
          ["Back", () => conflict(message)]
        );
      },
    ]);
  }
  async function send() {
    // Array iteration includes edits appended while awaiting a response.
    // Pull retires the acknowledged prefix only after this loop finishes.
    for (const item of queue) {
      if (paused) return;
      if (item.receipt) continue;
      await item.stored;
      const res = await post("/changes", item.body);
      if (res.status === 401) {
        expired();
        return;
      }
      if (res.status === 426) {
        outdated();
        return;
      }
      if ([400, 409, 413].includes(res.status)) {
        const reason =
          res.status === 409
            ? "Two edits conflict."
            : res.status === 413
              ? "This change is too large to save."
              : "Folio couldn't save this change.";
        conflict(
          reason +
            (unstored
              ? " Download your edits before closing this tab."
              : " Your changes are still on this device.")
        );
        return;
      }
      if (!res.ok) throw Error("Save failed");
      item.receipt = Schema.decodeUnknownSync(Workspace.saved)(
        await res.json()
      );
    }
  }
  // Advances the confirmed state, then retires what it now includes.
  async function pull() {
    const res = await fetch(
      "/changes?since=" + cursor + "&epoch=" + encodeURIComponent(epoch)
    );
    if (res.status === 401) {
      expired();
      return;
    }
    if (!res.ok && res.status !== 410) throw Error("Read failed");
    const previousEpoch = epoch;
    let dirty = new Set<string>();
    const page =
      res.status === 200
        ? Schema.decodeUnknownSync(Workspace.page)(await res.json())
        : undefined;
    const contiguous =
      page?.epoch === epoch &&
      page.deltas.every((delta, i) => delta.revision === cursor + i + 1) &&
      page.head === cursor + page.deltas.length;
    if (res.status === 410 || (page && !contiguous)) {
      dirty = load(await read());
    } else if (page) {
      for (const { put, del, roots } of page.deltas) {
        for (const block of put) {
          confirmed.blocks[block.id] = block;
          dirty.add(block.id);
        }
        for (const id of del) {
          delete confirmed.blocks[id];
          dirty.add(id);
        }
        if (roots) confirmed = { roots, blocks: confirmed.blocks };
      }
      cursor = page.head;
    }
    const retired: string[] = [];
    for (const { key, change, receipt } of queue) {
      if (receipt?.epoch !== epoch || receipt.revision > cursor) break;
      for (const id of blockIds(change)) dirty.add(id);
      retired.push(key);
    }
    if (retired.length) queue.splice(0, retired.length);
    if (res.status !== 204 || retired.length)
      rebase(dirty, epoch !== previousEpoch);
    // Acknowledged: failing to clean up must not stall the changes behind it.
    await Promise.all(retired.map((key) => dropItem(key)));
  }
  const seed = () =>
    post("/workspace", JSON.stringify({ revision: 0, tree: initial }));
  // Bring this browser's pre-SQLite sessions over. Only a server acknowledgement
  // marks it done, so an interrupted attempt is computed again from scratch.
  const migrated = "folio:sqlite:" + project;
  async function migrate() {
    if (await get(migrated)) return;
    if (exists) {
      const backup = "folio:before-sqlite:" + project;
      if (!(await get(backup))) await set(backup, initial);
      for (let attempt = 0; ; attempt++) {
        const shared = (await read())?.tree;
        if (!shared) throw Error("Missing workspace");
        const merged = adopt(shared, initial);
        if (merged === shared) break;
        const res = await post(
          "/changes",
          JSON.stringify(diff(shared, merged))
        );
        if (res.ok) break;
        // Another writer got there first: rebuild against its tree once.
        if (res.status !== 409 || attempt) throw Error("Migration failed");
      }
    }
    await set(migrated, true);
  }
  // Returns entries that could not even be moved aside.
  async function restoreQueue() {
    const stuck: [string, string][] = [];
    for (const [key, body] of await readItems(prefix)) {
      const [time, order] = key.slice(prefix.length).split("-");
      stamp = Math.max(stamp, Number(time) || 0);
      seq = Math.max(seq, (Number(order) || 0) + 1);
      try {
        const change = decodeChange(body);
        queue.push({
          key,
          body,
          change,
          stored: Promise.resolve(
            Object.hasOwn(localStorage, key) ? "local" : "indexed"
          ),
        });
      } catch {
        try {
          await copyAside(key, body);
          await dropItem(key);
        } catch {
          stuck.push([key, body]);
        }
      }
    }
    return stuck;
  }
  async function offerUnsynced(stuck: [string, string][]) {
    const entries = [...(await readItems(aside)), ...stuck];
    if (!entries.length) return;
    const remove = async () => {
      if (!confirm("Delete the set-aside changes from this device?")) return;
      await Promise.all(entries.map(([key]) => dropItem(key)));
      dismiss();
    };
    notices.push([
      "Unsynced changes are set aside on this device.",
      [
        "Download",
        () => {
          download("folio-set-aside.json", { project, entries });
          status(
            "Keep that file to recover them.",
            ["Delete device copy", () => void remove()],
            ["Keep", dismiss]
          );
        },
      ],
      ["Dismiss", dismiss],
    ]);
  }

  try {
    let snapshot = await read();
    if (!snapshot.tree) {
      if (location.protocol === "https:") {
        status("Open Folio on your computer first to share its outlines.", [
          "Retry",
          reload,
        ]);
        return null;
      }
      // Seeding the server without the saved folio has to be a choice.
      if (damaged) {
        status(
          unreadable,
          [
            "Download saved data",
            () => download("folio-damaged.json", damaged),
          ],
          [
            "Start without it",
            () => {
              if (confirm("Open a new folio and leave the saved data as is?"))
                void seed().finally(() => location.reload());
            },
          ]
        );
        return null;
      }
      const res = await seed();
      if (res.status === 426) {
        outdated();
        return null;
      }
      if (!res.ok && res.status !== 409) throw Error("Migration failed");
      snapshot = await read();
    }
    const dirty = load(snapshot);
    // Send what earlier tabs queued first, so migration sees its effect.
    const stuck = await restoreQueue();
    rebase(dirty);
    await send();
    if (paused) return null;
    if (location.protocol === "http:" && !damaged)
      try {
        await migrate();
      } catch {
        if (exists)
          notify(
            "Couldn’t import this browser’s earlier sessions. They’re still here; reload to retry.",
            "folio-before-sqlite.json",
            { project, tree: initial }
          );
      }
    const dismissed = "folio:ignored-damage:" + project;
    if (
      damaged &&
      !localStorage.getItem(dismissed) &&
      !(await get(migrated).catch(() => false))
    )
      notices.push([
        unreadable,
        ["Download", () => download("folio-damaged.json", damaged)],
        [
          "Dismiss",
          () => {
            Effect.runSync(
              Effect.ignore(
                Effect.try(() => localStorage.setItem(dismissed, "1"))
              )
            );
            dismiss();
          },
        ],
      ]);
    else if (!damaged && localStorage.getItem(dismissed))
      await dropItem(dismissed);
    await offerUnsynced(stuck);
    await pull();
    if (paused) return null;
    rest();
  } catch {
    status(
      "Unable to open your folio. Local changes are preserved.",
      reconnect
    );
    return null;
  }

  let active: Promise<void> | undefined;
  let timer: ReturnType<typeof setTimeout>;
  let failures = 0;
  async function update() {
    await send();
    if (paused) return;
    await pull();
    if (!paused && warned && !unsent().length) {
      warned = unstored = false;
      rest();
    }
  }
  function sync() {
    if (active || paused || !listener) return;
    clearTimeout(timer);
    active = update()
      .then(() => {
        failures = 0;
      })
      .catch(() => {
        failures++;
        warn(
          unstored
            ? full
            : "Reconnecting. Unsynced changes are queued on this device."
        );
      })
      .finally(() => {
        active = undefined;
        // Back off while unreachable. Focus and "online" retry at once.
        const delay = failures
          ? Math.min(3000 * 2 ** (failures - 1), 30000)
          : unsent().length
            ? 0
            : 900;
        if (!paused && listener) timer = setTimeout(sync, delay);
      });
  }
  const drain = Effect.tryPromise({
    try: async () => {
      // A request added during a pull missed that cycle's send phase.
      if (active) await active;
      if (!paused && queue.some((item) => !item.receipt)) {
        sync();
        await active;
      }
      if (paused || unsent().length) throw Error("Still queued");
    },
    catch: () => new SaveError({ message: "Unable to save request." }),
  });
  // Takes a change planned against `tree`, which it returns updated.
  function submit(change: Change) {
    if (!change.roots && !change.blocks.length) return view;
    view = show(view, enqueue(change));
    sync();
    return view;
  }
  return {
    get epoch() {
      return epoch;
    },
    // Confirmed state plus queued changes.
    get tree() {
      return view;
    },
    submit,
    // Resolves once the host has received every submitted change.
    flush: () =>
      drain.pipe(
        Effect.retry({
          schedule: Schedule.exponential("500 millis"),
          times: 4,
          while: () => !paused,
        })
      ),
    listen(fn: Listener) {
      listener = fn;
      sync();
      window.addEventListener("focus", sync);
      window.addEventListener("online", sync);
      return () => {
        clearTimeout(timer);
        listener = undefined;
        window.removeEventListener("focus", sync);
        window.removeEventListener("online", sync);
      };
    },
  };
}
