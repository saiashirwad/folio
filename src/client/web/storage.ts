import type { Session, Stored } from "../state/session.ts";

const key = (version: number, project: string) =>
  "folio:v" + version + ":" + project;

export function readStored(project: string): Stored {
  return {
    v3: localStorage.getItem(key(3, project)),
    v2: localStorage.getItem(key(2, project)),
    v1: localStorage.getItem(key(1, project)),
  };
}

// False when the browser refuses the write (quota).
export function saveSession(project: string, session: Session) {
  try {
    localStorage.setItem(
      key(3, project),
      JSON.stringify({ ...session, repaired: true }),
    );
    return true;
  } catch {
    return false;
  }
}
