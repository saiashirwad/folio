import { equal } from "../../domain/changes.ts";
import { merge, type Edited } from "./edit.ts";
import type { Actions } from "./store.ts";

const recorded = new Set<keyof Actions>([
  "edit",
  "editMany",
  "step",
  "add",
  "move",
  "toggle",
  "remove",
  "removeBlocks",
  "restore",
  "restoreRevision",
]);

export const historyLimit = 100;

// Only completed outline edits belong here. An agent request must never
// be started again by replaying a local change.
export class OutlineHistory {
  readonly past: Edited[] = [];
  readonly future: Edited[] = [];
  // Uncommitted text is never serialized with the outline.
  draft: { id: string; source: string; text: string } | undefined;

  clear() {
    this.draft = undefined;
    this.past.length = 0;
    this.future.length = 0;
  }

  record(name: keyof Actions, entry: Edited) {
    entry.blocks = entry.blocks.filter(([a, b]) => !equal(a, b));
    if (name === "undo") {
      this.future.push(entry);
      return;
    }
    if (name === "redo") {
      this.past.push(entry);
      return;
    }
    this.draft = undefined;
    if (
      entry.roots ||
      entry.blocks.some(
        ([a, b]) => a?.state === "running" || b?.state === "running"
      )
    )
      return;

    // Enter saves a placeholder before its first draft. Treat them as
    // one insertion. Cancelling the placeholder leaves no history entry.
    const previous = this.past.at(-1);
    const fresh = previous?.blocks.find(
      ([a, b]) => !a && b?.kind === "note" && !b.text
    )?.[1];
    if (
      previous &&
      fresh &&
      entry.blocks.some(([a]) => equal(a, fresh)) &&
      entry.blocks.every(
        ([a]) => a && previous.blocks.some(([, b]) => equal(a, b))
      )
    ) {
      this.past.pop();
      const combined = merge(previous, entry);
      combined.blocks = combined.blocks.filter(([a, b]) => !equal(a, b));
      if (combined.blocks.length) this.past.push(combined);
    } else if (recorded.has(name)) {
      this.past.push(entry);
      if (this.past.length > historyLimit) this.past.shift();
    } else return;
    this.future.length = 0;
  }
}
