import { importAnswer } from "./markdown.ts";
import { insert, visible, type Tree } from "./tree.ts";

export type Example = {
  title: string;
  markdown: string;
  followUpAt: string;
  thread?: { at: string; pairs: string };
};

// Import on first open so the example can be edited, archived and synced like a real session.
export function addExample(tree: Tree, example: Example) {
  const root = insert(tree, "root", example.title);
  root.example = example.title;
  const [body, followup] = example.markdown.split("\n---\n");
  importAnswer(tree, root.id, body);
  const rows = visible(tree, root.id);
  const anchor = (start: string) =>
    rows.find((id) => tree.blocks[id].text.startsWith(start)) ?? root.id;
  const [ask, ...answer] = followup.trim().split("\n");
  const question = insert(tree, "question", ask, anchor(example.followUpAt));
  importAnswer(tree, question.id, answer.join("\n"));
  if (example.thread) {
    let parent = anchor(example.thread.at);
    for (const pair of example.thread.pairs.trim().split(/\n\n+/)) {
      const [q, ...a] = pair.split("\n");
      const branch = insert(tree, "question", q, parent);
      parent = insert(tree, "answer", a.join("\n"), branch.id).id;
    }
  }
  return root.id;
}
