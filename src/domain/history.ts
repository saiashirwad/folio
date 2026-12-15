import { authorOf, type Block } from "./tree.ts";
import { historyLimit, type Revision } from "./workspace.ts";

// Old workspaces have one undo snapshot and no history or author.
export function versions(b: Block): readonly Revision[] {
  if (b.history?.length) return b.history;
  if (!b.previous) return [];
  return [
    {
      ...b.previous,
      title: b.title,
      author: b.kind === "answer" ? "agent" : "human",
    },
  ];
}

// Keep only the editable content. Restoring a passage must leave its current
// children, folds, citations and run state alone. Each change travels in full
// through the outbox, so cap both the count and the text retained per block.
// Always keep the immediate predecessor, even for a single very large block.
export function revise(b: Block, next: Revision, restoring = false) {
  if (
    b.title === next.title &&
    b.text === next.text &&
    b.heading === next.heading &&
    (!restoring ||
      (authorOf(b) === next.author &&
        b.generation?.runId === next.generation?.runId))
  )
    return false;
  const before: Revision = {
    text: b.text,
    title: b.title,
    heading: b.heading,
    author: authorOf(b),
    generation: b.generation,
  };
  // Typing into a newly inserted note creates its first version.
  const older = versions(b);
  if (before.text || before.title || older.length || b.kind !== "note") {
    const history = [before];
    let size = before.text.length + (before.title?.length ?? 0);
    for (const entry of older) {
      size += entry.text.length + (entry.title?.length ?? 0);
      if (history.length === historyLimit || size > 128_000) break;
      history.push(entry);
    }
    b.history = history;
  }
  b.origin ??= older.at(-1)?.author ?? before.author;
  b.text = next.text;
  b.title = next.title;
  b.heading = next.heading;
  b.author = next.author;
  b.generation = next.generation;
  delete b.previous;
  return true;
}
