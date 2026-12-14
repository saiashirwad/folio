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

test("standalone equals signs in the chain rule and attention stay inside math, never headings", () => {
  const t: Tree = { blocks: {}, roots: [] };
  const root = insert(t, "root", "Study");
  const formulas = [
    String.raw`\frac{dL}{da}
=
\frac{dL}{de}
\times
\frac{de}{dd}
\times
\frac{dd}{da}`,
    String.raw`\text{Attention}(Q,K,V)
=
\text{softmax}\left(
\frac{QK^T}{\sqrt{d_k}}
\right)V`,
  ];
  importAnswer(
    t,
    root.id,
    formulas
      .map(
        (body, i) =>
          "## Section " +
          i +
          "\n\n### Formula\n\n\\[\n" +
          body +
          "\n\\]\n\nExplanation."
      )
      .join("\n\n")
      .replaceAll("\n", "\r\n")
  );
  assert.equal(root.children.length, 2);
  for (const [i, id] of root.children.entries()) {
    const section = t.blocks[id];
    assert.equal(section.heading, 2);
    const formula = t.blocks[section.children[0]];
    assert.equal(formula.heading, 3);
    assert.deepEqual(
      formula.children.map((k) => t.blocks[k].text),
      ["$$\n" + formulas[i] + "\n$$", "Explanation."]
    );
  }
});

test("display math preserves list and quote boundaries and escaped delimiters", () => {
  const t: Tree = { blocks: {}, roots: [] };
  const root = insert(t, "root", "Nested");
  importAnswer(
    t,
    root.id,
    String.raw`1. \[x=y\]
2. Compare
   \[
   a
   =
   b
   \]

> \[
> a = b
> \]

\\[literal\\] and ` + "`\\(literal\\)`"
  );
  const [first, second, quote, literal] = root.children.map(
    (id) => t.blocks[id]
  );
  assert.equal(first.text, "$$\nx=y\n$$");
  assert.equal(second.marker, "2.");
  assert.equal(t.blocks[second.children[0]].text, "$$\na\n=\nb\n$$");
  assert.equal(quote.text, "> $$\n> a = b\n> $$");
  assert.equal(literal.text, "\\\\[literal\\\\] and `\\(literal\\)`");
});

test("footnotes follow each referring block with their link definitions and no blank rows", () => {
  const t: Tree = { blocks: {}, roots: [] };
  const root = insert(t, "root", "References");
  const defs = "[^a]: Read [more][doc].\n\n[doc]: https://example.org";
  importAnswer(
    t,
    root.id,
    "One[^a].\n\nTwo[^a].\n\n" + defs + "\n\n[^b]: Unused."
  );
  assert.deepEqual(
    root.children.map((k) => t.blocks[k].text),
    ["One[^a].\n\n" + defs, "Two[^a].\n\n" + defs]
  );
});

test("equations keep table cells and headings intact, and a missing fence leaves later sections readable", () => {
  const tree: Tree = { blocks: {}, roots: [] };
  const root = insert(tree, "root", "Mixed markdown");
  importAnswer(
    tree,
    root.id,
    "## Solve \\[x=y\\]\n\n| Formula | Example |\n|---|---|\n| $$a+b$$ | `$10` and \\[x=2\\] |\n\n$$\nunfinished\n\n## Next\n\nStill here."
  );
  const [first, next] = root.children.map((id) => tree.blocks[id]);
  assert.equal(first.text, "Solve $x=y$");
  assert.equal(
    tree.blocks[first.children[0]].text,
    "| Formula | Example |\n|---|---|\n| $a+b$ | `$10` and $x=2$ |"
  );
  assert.equal(next.text, "Next");
  assert.equal(tree.blocks[next.children[0]].text, "Still here.");
});
