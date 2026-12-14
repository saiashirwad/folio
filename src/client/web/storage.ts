import { Effect } from "effect";
import { get, set } from "idb-keyval";

import type { Session, Stored } from "../state/session.ts";

const key = (version: number, project: string) =>
  "folio:v" + version + ":" + project;
const pointer = "indexeddb";
const migrating = new Set<string>();

export const readStored = (project: string) =>
  Effect.tryPromise(async (): Promise<Stored> => {
    const id = key(3, project);
    const saved = localStorage.getItem(id);
    const v3 = saved === pointer ? await get<string>(id) : saved;
    if (saved === pointer && !v3) throw Error("Cannot open the saved folio.");
    return {
      v3: v3 ?? null,
      v2: localStorage.getItem(key(2, project)),
      v1: localStorage.getItem(key(1, project)),
    };
  });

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
