import assert from "node:assert/strict";
import { test } from "node:test";

import { repairTables } from "../src/domain/initial.ts";
import { importAnswer } from "../src/domain/markdown.ts";
import { promptFor } from "../src/domain/prompt.ts";
import { insert, type Tree, move } from "../src/domain/tree.ts";
test("a split price table keeps row questions, selection and source links", () => {
  const t: Tree = { blocks: {}, roots: [] };
  const root = insert(t, "root", "Costs");
  const header = insert(t, "answer", "| Expense | Cost |", root.id);
  insert(t, "answer", "|---|---:|", root.id);
  const row = insert(t, "answer", "| Potatoes | ₹3 |", root.id);
  const q = insert(t, "question", "What about oil?", row.id);
  const other = insert(t, "root", "Compare");
  other.sources = [header.id, row.id];
  const moved = repairTables(t);
  assert.equal(moved.get(row.id), header.id);
  assert.deepEqual(other.sources, [header.id]);
  assert.deepEqual(header.children, [q.id]);
  assert.equal(q.quote, row.text);
  assert.equal(
    header.text,
    "| Expense | Cost |\n|---|---:|\n| Potatoes | ₹3 |"
  );
  assert.equal(repairTables(t).size, 0);
});
test("fenced diagrams and nested code move as a unit even with Markdown-looking content", () => {
  const t: Tree = { blocks: {}, roots: [] };
  const root = insert(t, "root", "Example");
  importAnswer(
    t,
    root.id,
    "- One\n  ~~~js\n  const x = 1;\n\n  // # Another\n  ~~~\n\n~~~mermaid\nflowchart LR\n  a --> b\n~~~"
  );
  const [list, diagram] = root.children;
  assert.equal(root.children.length, 2);
  assert.equal(t.blocks[list].children.length, 1);
  const code = t.blocks[t.blocks[list].children[0]];
  assert.match(code.text, /const x = 1;\n\n\/\/ # Another/);
  move(t, root.id, diagram, "up");
  assert.equal(root.children[0], diagram);
  assert.match(t.blocks[diagram].text, /mermaid\nflowchart LR\n  a --> b/);
});
test("interactive HTML survives Markdown import, nesting and prompt context as one block", () => {
  const t: Tree = { blocks: {}, roots: [] };
  const topic = insert(t, "root", "Explore prices");
  const html = [
    "<label>Price <input type=range></label>",
    "",
    "<script>",
    "const labels = ['## heading', '~~~']",
    "</script>",
  ].join("\n");
  importAnswer(
    t,
    topic.id,
    ["## Model", "", "```html-live", html, "```", "", "Conclusion."].join("\n")
  );
  const section = t.blocks[topic.children[0]];
  assert.equal(section.children.length, 2);
  const visual = t.blocks[section.children[0]];
  assert.equal(visual.text, "```html-live\n" + html + "\n```");
  const question = insert(t, "question", "Why does this change?", visual.id);
  assert.ok(promptFor(t, question.id).includes(JSON.stringify(visual.text)));
  assert.doesNotMatch(promptFor(t, question.id), /Conclusion\./);
});
test("nested tables and quotes lose their list indentation, and reference links keep their targets", () => {
  const t: Tree = { blocks: {}, roots: [] };
  const root = insert(t, "root", "Example");
  importAnswer(
    t,
    root.id,
    "10. Costs, see [the sheet][s]\n\n    | a | b |\n    |---|---|\n    | 1 | 2 |\n\n    > one\n    > two\n\n[s]: https://example.com/sheet\n\n##\n\nPlain [brackets] stay."
  );
  const [item, empty] = root.children.map((id) => t.blocks[id]);
  assert.equal(root.children.length, 2);
  assert.equal(
    item.text,
    "Costs, see [the sheet][s]\n\n[s]: https://example.com/sheet"
  );
  assert.deepEqual(
    item.children.map((id) => t.blocks[id].text),
    ["| a | b |\n|---|---|\n| 1 | 2 |", "> one\n> two"]
  );
  assert.deepEqual([empty.text, empty.heading], ["", 2]);
  assert.equal(t.blocks[empty.children[0]].text, "Plain [brackets] stay.");
  const tabbed = insert(t, "root", "Tabs");
  importAnswer(t, tabbed.id, "- a\n\n\t| a | b |\n\t|---|---|\n\t| 1 | 2 |");
  assert.equal(
    t.blocks[t.blocks[tabbed.children[0]].children[0]].text,
    "| a | b |\n|---|---|\n| 1 | 2 |"
  );
});

test("equations survive blank lines and code remains literal", () => {
  const t: Tree = { blocks: {}, roots: [] };
  const root = insert(t, "root", "Derivatives");
  const code = String.raw`const msg = "\\[price $5 and $10\\]";`;
  importAnswer(
    t,
    root.id,
    String.raw`\[
L=e^2

\frac{dL}{de}=2e=20
\]

For \(e=d+c\) compare $5 and $10.

~~~js
${code}
~~~`
  );
  assert.deepEqual(
    root.children.map((id) => t.blocks[id].text),
    [
      "$$\nL=e^2\n\n\\frac{dL}{de}=2e=20\n$$",
      String.raw`For $e=d+c$ compare \$5 and \$10.`,
      "\x60\x60\x60js\n" + code + "\n\x60\x60\x60",
    ]
  );
});
