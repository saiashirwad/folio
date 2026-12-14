import { Schema } from "effect";

import type { Tree } from "../../domain/tree.ts";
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
export async function connectWorkspace(project: string, initial: Tree) {
  const local = {
    tree: initial,
    save(_tree: Tree) {},
    listen(_fn: Listener) {
      return () => {};
    },
  };
  const response = await fetch("/workspace").catch(() => null);
  if (response?.status === 204) return local;
  if (!response?.ok) {
    status("Unable to load workspace.", "Reconnect");
    return null;
  }
  const snapshot = Schema.decodeUnknownSync(Workspace.read)(
    await response.json()
  );
  if (!snapshot.tree && location.protocol === "https:") {
    status("Open Folio on your computer first to share its outlines.", "Retry");
    return null;
  }
  let latest = snapshot.tree || initial;
  let revision = snapshot.revision;
  let synced = snapshot.tree;
  let listener: Listener | undefined;
  let busy = false,
    paused = false;
  let retry: ReturnType<typeof setTimeout> | undefined;
  async function update() {
    if (paused || busy || !listener) return;
    busy = true;
    let failed = false;
    try {
      const data = latest;
      const writing = data !== synced;
      const res = await fetch(
        "/workspace" + (writing ? "" : "?since=" + revision),
        writing
          ? {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ revision, tree: latest }),
            }
          : {}
      );
      if (res.status === 401) {
        paused = true;
        status("Pairing expired.", "Reconnect");
        return;
      }
      if (res.status === 409) {
        paused = true;
        status(
          "This outline changed on both devices. Save a copy of this device’s work before reloading.",
          "Download copy",
          () => {
            const a = document.createElement("a");
            a.href = URL.createObjectURL(
              new Blob([JSON.stringify({ project, tree: latest }, null, 2)], {
                type: "application/json",
              })
            );
            a.download = "folio-local.json";
            a.click();
            setTimeout(() => URL.revokeObjectURL(a.href), 5000);
            status(
              "Local copy saved. Reload to open the shared version.",
              "Reload"
            );
          }
        );
        return;
      }
      if (res.status === 413) {
        paused = true;
        status(
          "Workspace too large to sync. Keep this tab open to retain local changes."
        );
        return;
      }
      if (!res.ok) throw Error();
      status("");
      if (res.status === 204) return;
      if (writing) {
        revision = Schema.decodeUnknownSync(Workspace.saved)(
          await res.json()
        ).revision;
        synced = data;
        return;
      }
      const incoming = Schema.decodeUnknownSync(Workspace.read)(
        await res.json()
      );
      if (incoming.tree && latest === synced) {
        if (document.activeElement?.matches("textarea,input")) return;
        latest = incoming.tree;
        revision = incoming.revision;
        synced = latest;
        listener?.(latest);
      }
    } catch {
      failed = true;
      status(
        "Sync unavailable. Changes remain on this device while Folio reconnects."
      );
    } finally {
      busy = false;
      if (!paused) {
        clearTimeout(retry);
        retry = setTimeout(
          () => void update(),
          failed ? 5000 : latest !== synced ? 50 : 2200
        );
      }
    }
  }
  return {
    tree: latest,
    save(tree: Tree) {
      latest = tree;
      if (tree !== synced) void update();
    },
    listen(fn: Listener) {
      listener = fn;
      void update();
      return () => {
        clearTimeout(retry);
        listener = undefined;
      };
    },
  };
}
