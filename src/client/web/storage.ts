import { Effect, Schema } from "effect";
import { del, delMany, get, keys, set } from "idb-keyval";

import { Navigation } from "../../domain/preferences.ts";
import { intact, type Tree } from "../../domain/tree.ts";
import { BlockSchema, TreeSchema } from "../../domain/workspace.ts";
import { restoreSession, type Session, type Stored } from "../state/session.ts";
import { historyLimit, type OutlineHistory } from "../state/undo.ts";

const side = Schema.NullOr(BlockSchema);
const stack = Schema.Array(
  Schema.Struct({
    blocks: Schema.Array(Schema.Tuple([side, side])),
  })
).check(Schema.isMaxLength(historyLimit));
const decodeHistory = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({ epoch: Schema.String, past: stack, future: stack })
  )
);

// Checkpoint at navigation, never on the typing or sync path. Consume
// the checkpoint once. A failed or blocked cache leaves in-memory undo intact.
export function bindHistory(
  project: string,
  epoch: () => string,
  history: OutlineHistory
) {
  const name = "folio:undo:v1:" + project;
  const restore = () => {
    const data = sessionStorage.getItem(name);
    if (!data) return;
    sessionStorage.removeItem(name);
    const saved = decodeHistory(data);
    if (
      saved.epoch !== epoch() ||
      saved.past.length + saved.future.length > historyLimit
    )
      return;
    for (const entry of [...saved.past, ...saved.future]) {
      const ids = new Set<string>();
      if (!entry.blocks.length) return;
      for (const [a, b] of entry.blocks) {
        const id = (a ?? b)?.id;
        if (
          !id ||
          ids.has(id) ||
          (a && b && a.id !== b.id) ||
          a?.state === "running" ||
          b?.state === "running"
        )
          return;
        ids.add(id);
      }
    }
    for (const key of ["past", "future"] as const) {
      for (const entry of saved[key]) {
        history[key].push({ blocks: entry.blocks.map(([a, b]) => [a, b]) });
      }
    }
  };
  const checkpoint = () => {
    sessionStorage.removeItem(name);
    if (!epoch()) return;
    const past = [...history.past],
      future = [...history.future];
    // Drop the most distant actions first on storage-constrained devices.
    while (past.length || future.length) {
      const data = JSON.stringify({ epoch: epoch(), past, future });
      if (data.length <= 2_000_000) {
        sessionStorage.setItem(name, data);
        return;
      }
      const longer = past.length >= future.length ? past : future;
      longer.splice(0, Math.ceil(longer.length / 2));
    }
  };
  Effect.runSync(Effect.ignore(Effect.try(restore)));
  const hide = () => Effect.runSync(Effect.ignore(Effect.try(checkpoint)));
  window.addEventListener("pagehide", hide);
  return () => window.removeEventListener("pagehide", hide);
}

const key = (version: number, project: string) =>
  "folio:v" + version + ":" + project;
const viewKey = (project: string) => "folio:view:" + project;
const pointer = "indexeddb";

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
  if (!intact(tree)) throw Error("Invalid saved folio");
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

// Queued entries go to localStorage, which writes before this function yields.
// IndexedDB takes over once it is full.
export async function keepItem(name: string, data: string) {
  try {
    localStorage.setItem(name, data);
    return "local" as const;
  } catch {
    await set(name, data);
    return "indexed" as const;
  }
}

// Unlike routine receipt cleanup, an explicit switch to the server copy
// must fail if the outbox could replay an edit on reload.
export async function clearQueued(local: string[], indexed: string[]) {
  if (indexed.length) await delMany(indexed);
  for (const name of local) localStorage.removeItem(name);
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
