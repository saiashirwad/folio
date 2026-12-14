import { Effect, Schema } from "effect";
import { del, get, keys, set } from "idb-keyval";

import { Navigation } from "../../domain/preferences.ts";
import { visible, type Tree } from "../../domain/tree.ts";
import { TreeSchema } from "../../domain/workspace.ts";
import { restoreSession, type Session, type Stored } from "../state/session.ts";

const key = (version: number, project: string) =>
  "folio:v" + version + ":" + project;
const viewKey = (project: string) => "folio:view:" + project;
const pointer = "indexeddb";
const migrating = new Set<string>();

export type Saved = {
  session: Session;
  // This browser holds a saved folio, readable or not.
  exists: boolean;
  // Raw data we could not read. It must not be overwritten.
  damaged?: Stored;
};

// Throws on the broken references and cycles that would break rendering or import.
function check(tree: Tree) {
  Schema.decodeSync(TreeSchema)(tree);
  for (const root of tree.roots) visible(tree, root, true);
}

const decodeNavigation = Schema.decodeUnknownSync(
  Schema.fromJsonString(Navigation)
);
const readNavigation = (project: string) =>
  Effect.runSync(
    Effect.try(() =>
      decodeNavigation(localStorage.getItem(viewKey(project)))
    ).pipe(Effect.orElseSucceed(() => ({})))
  );

export const readStored = (project: string) =>
  Effect.tryPromise(async (): Promise<Saved> => {
    const id = key(3, project);
    const raw: Stored = {
      v3: localStorage.getItem(id),
      v2: localStorage.getItem(key(2, project)),
      v1: localStorage.getItem(key(1, project)),
    };
    const exists = Boolean(raw.v3 || raw.v2 || raw.v1);
    const navigation = readNavigation(project);
    try {
      if (raw.v3 === pointer) {
        const moved = await get<string>(id);
        if (!moved) throw Error("Missing saved folio");
        raw.v3 = moved;
      }
      const session = restoreSession(raw);
      check(session.tree);
      return { session: { ...session, ...navigation }, exists };
    } catch {
      const fresh = restoreSession({ v3: null, v2: null, v1: null });
      return {
        session: { ...fresh, ...navigation },
        exists,
        damaged: raw,
      };
    }
  });

// Server-backed tabs keep only where you were. The tree lives on the server.
export const saveNavigation = (project: string, navigation: Navigation) =>
  Effect.try(() =>
    localStorage.setItem(viewKey(project), JSON.stringify(navigation))
  );

// Keep the previous snapshot until the larger one has committed. Once moved,
// subsequent writes use the same IndexedDB store in transaction order.
export function saveSession(project: string, session: Session) {
  return Effect.tryPromise(async () => {
    const id = key(3, project);
    const data = JSON.stringify({ ...session, repaired: true });
    if (!migrating.has(id) && localStorage.getItem(id) !== pointer) {
      try {
        localStorage.setItem(id, data);
        return;
      } catch (e) {
        if (!(e instanceof DOMException && e.name === "QuotaExceededError"))
          throw e;
        migrating.add(id);
      }
    }
    await set(id, data);
    localStorage.setItem(id, pointer);
    migrating.delete(id);
  });
}

// Queued entries go to localStorage, which writes before this function yields.
// IndexedDB takes over once it is full.
export async function keepItem(name: string, data: string) {
  try {
    localStorage.setItem(name, data);
  } catch {
    await set(name, data);
  }
}

// Never fails: a leftover entry is replayed, and the server ignores repeats.
export async function dropItem(name: string) {
  try {
    localStorage.removeItem(name);
  } catch {
    // Still try IndexedDB.
  }
  try {
    await del(name);
  } catch {
    // Nothing else to clean up.
  }
}

// Entries from both stores, oldest first.
export async function readItems(prefix: string) {
  const found = new Map<string, string>();
  try {
    for (const name of await keys())
      if (typeof name === "string" && name.startsWith(prefix)) {
        const data = await get(name);
        found.set(
          name,
          typeof data === "string" ? data : String(JSON.stringify(data))
        );
      }
  } catch {
    // IndexedDB is unavailable. Its entries stay for a later load.
  }
  for (const name of Object.keys(localStorage))
    if (name.startsWith(prefix))
      found.set(name, localStorage.getItem(name) ?? "");
  return [...found].toSorted(([a], [b]) => (a < b ? -1 : 1));
}
