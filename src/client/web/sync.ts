import { Data, Effect, Schedule, Schema } from "effect";
import { get, set } from "idb-keyval";

import { Change, diff } from "../../domain/changes.ts";
import { adopt, type Tree } from "../../domain/tree.ts";
import { Workspace } from "../../domain/workspace.ts";
import { dropItem, keepItem, readItems, type Saved } from "./storage.ts";

type Listener = (tree: Tree) => void;
type Action = [label: string, run: () => void];
const reload = () => location.reload();
const reconnect: Action = ["Reconnect", reload];
const decodeChange = Schema.decodeUnknownSync(Schema.fromJsonString(Change));
class SaveError extends Data.TaggedError("SaveError")<{ message: string }> {}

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
    headers: { "Content-Type": "application/json" },
    body,
  });
// Undefined when the server has no workspace, or nothing newer than `since`.
async function read(since?: number) {
  const res = await fetch(
    since === undefined ? "/workspace" : "/workspace?since=" + since
  );
  if (res.status === 204) return;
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

  let latest = initial;
  let revision = 0;
  let paused = false;
  let warned = false;
  let unstored = false;
  const full = "Browser storage full. Keep this tab open until saved.";
  function warn(message: string) {
    warned = true;
    status(message);
  }

  let seq = 0;
  // Persist before dispatch. A reload can replay an unacknowledged change safely,
  // even if another tab has already sent it.
  const queue: {
    key: string;
    body: string;
    change: Change;
    stored: Promise<void>;
  }[] = [];
  function enqueue(change: Change) {
    const key =
      prefix +
      Date.now() +
      "-" +
      String(seq++).padStart(8, "0") +
      "-" +
      change.id;
    const body = JSON.stringify(change);
    const stored = keepItem(key, body).catch(() => {
      unstored = true;
      // A conflict message holds the only way out, so leave it up.
      if (!paused) warn(full);
    });
    queue.push({ key, body, change, stored });
  }
  async function setAside(key: string, body: string) {
    await keepItem(aside + key.slice(prefix.length), body);
    await dropItem(key);
  }
  function expired() {
    paused = true;
    status("Pairing expired.", reconnect);
  }
  async function useServer(exported: number, message: string) {
    if (queue.length !== exported) {
      conflict("You made more edits since that download. " + message);
      return;
    }
    if (!confirm("Set these unsynced changes aside and open the server copy?"))
      return;
    try {
      for (const { key, body } of queue) await setAside(key, body);
    } catch {
      if (!confirm("No room to keep a device copy. Discard the changes?"))
        return;
      await Promise.all(queue.map(({ key }) => dropItem(key)));
    }
    location.reload();
  }
  function conflict(message: string) {
    paused = true;
    status(message, [
      "Download changes",
      () => {
        const changes = queue.map((item) => item.change);
        download("folio-unsynced.json", { project, tree: latest, changes });
        status(
          "Keep this copy to recover your edits.",
          ["Use server copy", () => void useServer(changes.length, message)],
          ["Back", () => conflict(message)]
        );
      },
    ]);
  }
  async function send() {
    while (queue.length && !paused) {
      const { key, body, change, stored } = queue[0];
      await stored;
      const res = await post("/changes", body);
      if (res.status === 401) {
        expired();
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
      const saved = Schema.decodeUnknownSync(Workspace.saved)(await res.json());
      // A gap means another writer committed too. Fetch the combined tree.
      if (
        saved.revision === revision + 1 &&
        !change.blocks.some(([a, b]) => b?.runId && b.runId !== a?.runId)
      )
        revision = saved.revision;
      else revision = -1;
      // Acknowledged: failing to clean up must not stall the changes behind it.
      queue.shift();
      await dropItem(key);
    }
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
      try {
        const change = decodeChange(body);
        queue.push({ key, body, change, stored: Promise.resolve() });
      } catch {
        try {
          await setAside(key, body);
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
    if (!snapshot) throw Error("Missing workspace");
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
      if (!res.ok && res.status !== 409) throw Error("Migration failed");
      snapshot = await read();
    }
    if (!snapshot?.tree) throw Error("Missing workspace");
    latest = snapshot.tree;
    revision = snapshot.revision;
    // Send what earlier tabs queued first, so migration sees its effect.
    const stuck = await restoreQueue();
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
    snapshot = (await read(snapshot.revision)) ?? snapshot;
    if (!snapshot.tree) throw Error("Missing workspace");
    latest = snapshot.tree;
    revision = snapshot.revision;
    rest();
  } catch {
    status(
      "Unable to open your folio. Local changes are preserved.",
      reconnect
    );
    return null;
  }

  let listener: Listener | undefined;
  let active: Promise<void> | undefined;
  let timer: ReturnType<typeof setTimeout>;
  let failures = 0;
  async function update() {
    await send();
    if (paused) return;
    const res = await fetch("/workspace?since=" + revision);
    if (res.status === 401) {
      expired();
      return;
    }
    if (!res.ok) throw Error("Read failed");
    if (warned && !queue.length) {
      warned = unstored = false;
      rest();
    }
    if (res.status === 204) return;
    const incoming = Schema.decodeUnknownSync(Workspace.read)(await res.json());
    if (incoming.tree && !queue.length) {
      revision = incoming.revision;
      latest = incoming.tree;
      listener?.(latest);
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
          : queue.length
            ? 0
            : 900;
        if (!paused && listener) timer = setTimeout(sync, delay);
      });
  }
  const drain = Effect.tryPromise({
    try: async () => {
      sync();
      await active;
      if (paused || queue.length) throw Error("Still queued");
    },
    catch: () => new SaveError({ message: "Unable to save request." }),
  });
  return {
    tree: latest,
    flush: () =>
      drain.pipe(
        Effect.retry({
          schedule: Schedule.exponential("500 millis"),
          times: 4,
          while: () => !paused,
        })
      ),
    save(tree: Tree) {
      if (tree === latest) return;
      const change = diff(latest, tree);
      latest = tree;
      if (!change.roots && !change.blocks.length) return;
      enqueue(change);
      sync();
    },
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
