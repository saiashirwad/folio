import { Effect, Schema } from "effect";
import { get, set, del, keys } from "idb-keyval";

import { diff, type Change } from "../../domain/changes.ts";
import { visible, type Tree } from "../../domain/tree.ts";
import { Workspace } from "../../domain/workspace.ts";

type Listener = (tree: Tree) => void;

if ("serviceWorker" in navigator)
  void navigator.serviceWorker.register("/sw.js").catch(() => {});
function status(text: string, action?: string, click?: () => void) {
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
  if (action) {
    const button = document.createElement("button");
    button.textContent = action;
    button.style.cssText =
      "display:inline;color:white;text-decoration:underline;cursor:pointer";
    button.onclick = click || (() => location.reload());
    box.append(button);
  }
}
export async function connectWorkspace(
  project: string,
  initial: Tree,
  hasSavedSession: boolean
) {
  const local = {
    managed: false as const,
    tree: initial,
    save(_tree: Tree) {},
    listen(_fn: Listener) {
      return () => {};
    },
  };
  const prefix = "folio:outbox:" + encodeURIComponent(project) + ":";
  let seq = 0;
  // Persist before dispatch. A reload can replay an unacknowledged change safely,
  // even if another tab has already sent it.
  const queue: { key: string; change: Change; stored: Promise<void> }[] = [];
  function enqueue(change: Change) {
    const key =
      prefix +
      Date.now() +
      "-" +
      String(seq++).padStart(8, "0") +
      "-" +
      change.id;
    const data = JSON.stringify(change);
    let stored = Promise.resolve();
    try {
      localStorage.setItem(key, data);
    } catch {
      stored = set(key, data).catch(() =>
        status("Browser storage full. Keep this tab open until saved.")
      );
    }
    queue.push({ key, change, stored });
  }
  let paused = false;
  function conflict(message: string) {
    paused = true;
    status(message, "Download changes", () => {
      const a = document.createElement("a");
      a.href = URL.createObjectURL(
        new Blob(
          [
            JSON.stringify({
              project,
              tree: latest,
              changes: queue.map((item) => item.change),
            }),
          ],
          { type: "application/json" }
        )
      );
      a.download = "folio-unsynced.json";
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
      status("Keep this copy to recover your edits.", "Use server copy", () => {
        if (
          !confirm("Discard these unsynced changes and open the server copy?")
        )
          return;
        void Promise.all(
          queue.map(({ key }) => {
            localStorage.removeItem(key);
            return del(key);
          })
        ).then(() => location.reload());
      });
    });
  }
  let latest = initial;
  let revision = 0;
  async function send() {
    while (queue.length) {
      const { key, change, stored } = queue[0];
      await stored;
      const body = JSON.stringify(change);
      const res = await fetch("/changes", {
        keepalive: new TextEncoder().encode(body).length < 60000,
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body,
      });
      if (res.status === 401) {
        paused = true;
        status("Pairing expired.", "Reconnect");
        return;
      }
      if ([400, 409, 413].includes(res.status)) {
        conflict(
          res.status === 409
            ? "Two edits conflict. Your changes are still on this device."
            : "Folio couldn't save this change. Your local copy is intact."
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
      localStorage.removeItem(key);
      await del(key);
      queue.shift();
    }
  }
  const read = async () => {
    const res = await fetch("/workspace");
    if (res.status === 204) return;
    if (!res.ok) throw Error("Cannot read folio");
    return Schema.decodeUnknownSync(Workspace.read)(await res.json());
  };
  try {
    let snapshot = await read();
    if (!snapshot) return local;
    if (!snapshot.tree) {
      if (location.protocol === "https:") {
        status(
          "Open Folio on your computer first to share its outlines.",
          "Retry"
        );
        return null;
      }
      const seed = await fetch("/workspace", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ revision: 0, tree: initial }),
      });
      if (!seed.ok && seed.status !== 409) throw Error("Migration failed");
      snapshot = await read();
    }
    if (!snapshot?.tree) throw Error("Missing workspace");
    // A different browser may have initialized SQLite first. Preserve the
    // pre-migration copy, and bring over sessions unique to this profile once.
    const migration = "folio:sqlite:" + project;
    if (location.protocol === "http:" && !(await get(migration))) {
      if (hasSavedSession) {
        await set("folio:before-sqlite:" + project, initial);
        const remote = snapshot.tree;
        const merged: Tree = {
          roots: [...remote.roots],
          blocks: { ...remote.blocks },
        };
        for (const root of initial.roots) {
          const ids = visible(initial, root, true);
          if (ids.some((id) => Object.hasOwn(remote.blocks, id))) continue;
          merged.roots.push(root);
          for (const id of ids) {
            const b = { ...initial.blocks[id] };
            if (b.state === "running") {
              delete b.runId;
              b.state = "error";
              b.error =
                "Interrupted before migration. Check any worktree before retrying.";
            }
            merged.blocks[id] = b;
          }
        }
        if (merged.roots.length !== remote.roots.length) {
          for (const id of Object.keys(merged.blocks)) {
            const b = merged.blocks[id];
            if (!remote.blocks[id] && b.sources)
              b.sources = b.sources.filter((k) =>
                Object.hasOwn(merged.blocks, k)
              );
          }
          enqueue(diff(remote, merged));
          await queue[0].stored;
        }
      }
      await set(migration, true);
    }
    const pending = [...Object.keys(localStorage), ...(await keys<string>())]
      .filter((k) => typeof k === "string" && k.startsWith(prefix))
      .sort();
    for (const key of pending) {
      const data = localStorage.getItem(key) ?? (await get<string>(key));
      if (data && !queue.some((item) => item.key === key))
        queue.push({
          key,
          change: JSON.parse(data),
          stored: Promise.resolve(),
        });
    }
    if (queue.length) {
      await send();
      if (paused) return null;
      snapshot = await read();
    }
    if (!snapshot?.tree) throw Error("Missing workspace");
    latest = snapshot.tree;
    revision = snapshot.revision;
  } catch {
    status(
      "Unable to open your folio. Local changes are preserved.",
      "Reconnect"
    );
    return null;
  }

  let listener: Listener | undefined;
  let active: Promise<void> | undefined;
  let timer: ReturnType<typeof setTimeout>;
  async function update() {
    await send();
    if (paused) return;
    const res = await fetch("/workspace?since=" + revision);
    if (res.status === 401) {
      paused = true;
      status("Pairing expired.", "Reconnect");
      return;
    }
    if (!res.ok) throw Error("Read failed");
    status("");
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
    let failed = false;
    active = update()
      .catch(() => {
        failed = true;
        status("Reconnecting. Unsynced changes are queued on this device.");
      })
      .finally(() => {
        active = undefined;
        if (!paused && listener)
          timer = setTimeout(sync, failed ? 3000 : queue.length ? 0 : 900);
      });
  }
  return {
    managed: true as const,
    tree: latest,
    flush: () =>
      Effect.tryPromise(async () => {
        while (queue.length && !paused) {
          sync();
          await active;
          if (queue.length && !active)
            await new Promise<void>((resolve) => {
              setTimeout(resolve, 100);
            });
        }
        if (paused) throw Error("Unable to save request.");
      }),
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
