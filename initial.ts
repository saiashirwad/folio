import { insert, importAnswer, type Tree, type Block } from "./tree.ts";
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
  const root = insert(
    tree,
    "root",
    "How does undo work in a text editor?",
    undefined,
    "demo",
  );
  const add = (p: Block, text: string, kind: Block["kind"] = "answer") =>
    insert(tree, kind, text, p.id);
  const history = add(root, "Keep a history of edits");
  add(
    history,
    "Store the change itself, so a single keystroke doesn’t copy the entire document.",
  );
  const inverse = add(history, "Every operation needs a way back.");
  add(
    inverse,
    "Insert “hello” at position 8 → delete five characters at position 8.",
  );
  add(
    inverse,
    "Delete a word → save the deleted text and its original position.",
  );
  const typing = add(history, "Group adjacent edits into one undo step.");
  const ask = add(typing, "What breaks a group when I’m typing?", "question");
  add(
    ask,
    "Moving the cursor, pasting, or pausing usually starts a new group.",
  );
  add(
    ask,
    "Try typing a sentence, moving back one word, then adding a comma. Undo should remove only the comma.",
  );
  const redo = add(root, "Decide what happens after an undo");
  add(
    redo,
    "Most editors clear the redo stack as soon as you type something new.",
  );
  const branch = add(redo, "Could I keep both versions instead?", "question");
  add(
    branch,
    "Yes. Give each edit a parent. Editing an older state creates a sibling branch and keeps both futures reachable.",
  );
  branch.collapsed = true;
  const remote = add(root, "Make undo work with collaborators");
  add(
    remote,
    "Undo your own last action while preserving edits made by other people.",
  );
  add(
    remote,
    "Stable character identities let an inverse operation find its target even when a collaborator inserts text before it.",
  );
  remote.collapsed = true;
  return tree;
}
