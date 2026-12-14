import { insert, parents, type Tree, type Block } from "./tree.ts";
import { importAnswer } from "./markdown.ts";
import type { RequestData } from "./contract.ts";
type Legacy = {
  id: string;
  question: string;
  text: string;
  anchor?: { parent: string; quote: string };
  sources?: string[];
  worktree?: string;
  error?: string;
  settings?: Omit<RequestData, "prompt">;
  state: string;
};
export function initialTree(previous: Legacy[] = []) {
  const tree: Tree = { blocks: {}, roots: [] };
  const examples = ["intro", "one", "two"];
  const keepSample = previous.some(
    (p) =>
      !examples.includes(p.id) &&
      (examples.includes(p.anchor?.parent || "") ||
        p.sources?.some((s) => examples.includes(s))),
  );
  // Leave v1 storage untouched. Preserve old questions beneath the closest matching block.
  for (const p of previous) {
    if (!keepSample && examples.includes(p.id)) continue;
    const parent = p.anchor && tree.blocks[p.anchor.parent];
    let target = parent;
    if (parent && p.anchor?.quote) {
      const match = (b: Block): Block | undefined => {
        if (b.text.replaceAll("**", "").includes(p.anchor!.quote)) return b;
        for (const k of b.children) {
          const found = match(tree.blocks[k]);
          if (found) return found;
        }
      };
      target = match(parent) || parent;
    }
    const b = insert(
      tree,
      target ? "question" : "root",
      p.question,
      target?.id,
      p.id,
    );
    b.quote = p.anchor?.quote;
    b.settings = p.settings;
    b.worktree = p.worktree;
    b.sources = p.sources?.filter((k) => tree.blocks[k]);
    if (!p.text) {
      b.state = "error";
      b.error = p.error || "Imported pending question. Retry to send.";
    } else importAnswer(tree, b.id, p.text);
  }
  // insert replaces a block that shares its ID and lists the root twice, so an old page named "demo" wins.
  if (tree.blocks.demo) return tree;
  const root = insert(
    tree,
    "root",
    "How does undo work in a text editor?",
    undefined,
    "demo",
  );
  importAnswer(
    tree,
    root.id,
    `## Keep a history of edits

Type “hello” at position eight. To undo that change, the editor only needs to remember where you started and how many characters you added.

Deleting a word is a little trickier. The editor needs to save the word itself, along with its position, so it can put it back later.

## Group adjacent edits into one undo step

Imagine typing a sentence, going back one word, and adding a comma. When you press Undo, you probably expect just the comma to disappear.

The editor has to decide which keystrokes belong together. A pause, a paste, or a change in cursor position can mark the end of a group.

## Decide what happens after an undo

Type “cat,” undo the last letter, then type “r.” Now the document says “car.” Most editors throw away the path back to “cat” as soon as you type the new letter.

A branching history can keep both versions. Each new edit remembers the state it came from, so two different edits can share the same starting point.

## Make undo work with collaborators

If a friend adds a sentence while you’re typing, your Undo should leave their sentence alone. An editor can track the characters you inserted by identity, even when another edit moves them.`,
  );
  return tree;
}

// Older imports discarded Markdown markers. Recover them from original pages when
// available, keeping local edits, follow-ups and block IDs in the working tree.
export function restorePresentation(tree: Tree, previous: Legacy[] = []) {
  const hints = new Map<string, Map<string, Block>>();
  const parentOf = parents(tree);
  for (const p of previous) {
    if (!p.text || !tree.blocks[p.id]) continue;
    const parsed: Tree = { roots: [], blocks: {} };
    const root = insert(parsed, "root", p.question);
    importAnswer(parsed, root.id, p.text);
    const pageHints = new Map<string, Block>();
    for (const b of Object.values(parsed.blocks))
      if (b.heading || b.marker) pageHints.set(b.text, b);
    hints.set(p.id, pageHints);
  }
  for (const parent of Object.values(tree.blocks)) {
    let owner = parent;
    while (owner.kind === "answer" && parentOf.has(owner.id))
      owner = tree.blocks[parentOf.get(owner.id)!];
    for (let i = 0; i < parent.children.length; i++) {
      const b = tree.blocks[parent.children[i]];
      if (b.kind !== "answer") continue;
      const hint = hints.get(owner.id)?.get(b.text);
      if (hint) {
        b.heading = hint.heading;
        b.marker = hint.marker;
      } else if (
        b.children.some((k) => tree.blocks[k].kind === "answer") &&
        b.text.length < 120 &&
        !/[.!?]$/.test(b.text)
      )
        b.heading = 2;
    }
  }
  return repairTables(tree);
}

// Attach any existing conversations to the joined table and retain their original row as a quote.
export function repairTables(tree: Tree) {
  const aliases = new Map<string, string>();
  for (const parent of Object.values(tree.blocks)) {
    const ids = parent.children;
    for (let i = 0; i < ids.length - 1; i++) {
      const head = tree.blocks[ids[i]];
      const delimiter = tree.blocks[ids[i + 1]];
      if (
        head.kind !== "answer" ||
        delimiter.kind !== "answer" ||
        head.text.includes("\n") ||
        !head.text.includes("|") ||
        !delimiter.text.includes("|") ||
        !/^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/.test(delimiter.text)
      )
        continue;
      let end = i + 2;
      while (end < ids.length) {
        const row = tree.blocks[ids[end]];
        if (
          row.kind !== "answer" ||
          row.heading ||
          row.text.includes("\n") ||
          !row.text.includes("|")
        )
          break;
        if (
          head.text.trimStart().startsWith("|") &&
          !row.text.trimStart().startsWith("|")
        )
          break;
        end++;
      }
      head.heading = undefined;
      for (const k of ids.splice(i + 1, end - i - 1)) {
        const row = tree.blocks[k];
        head.text += "\n" + row.text;
        for (const child of row.children) {
          tree.blocks[child].quote ??= row.text;
          head.children.push(child);
        }
        row.children = [];
        aliases.set(k, head.id);
        delete tree.blocks[k];
      }
    }
  }
  for (const b of Object.values(tree.blocks))
    if (b.sources)
      b.sources = [...new Set(b.sources.map((id) => aliases.get(id) ?? id))];
  return aliases;
}
