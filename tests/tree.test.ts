import assert from "node:assert/strict";
import test from "node:test";

import { initialTree } from "../src/domain/initial.ts";
import { importAnswer } from "../src/domain/markdown.ts";
import { promptFor } from "../src/domain/prompt.ts";
import {
  playgroundLinks,
  adjacentBlocks,
  insert,
  move,
  visible,
  path,
  type Tree,
} from "../src/domain/tree.ts";

function fixture() {
  const t: Tree = { blocks: {}, roots: [] };
  insert(t, "root", "Topic", undefined, "root");
  insert(t, "answer", "First", "root", "a");
  insert(t, "answer", "Second", "root", "b");
  insert(t, "question", "Why?", "b", "q");
  return t;
}
test("moving a branch preserves descendants, order and zoom boundaries", () => {
  const t = fixture();
  move(t, "root", "b", "in");
  assert.deepEqual(path(t, "q"), ["root", "a", "b", "q"]);
  move(t, "a", "b", "out");
  assert.deepEqual(path(t, "q"), ["root", "a", "b", "q"]);
  move(t, "root", "b", "out");
  move(t, "root", "b", "up");
  assert.deepEqual(visible(t, "root"), ["root", "b", "q", "a"]);
  t.blocks.b.collapsed = true;
  assert.deepEqual(visible(t, "root"), ["root", "b", "a"]);
  assert.deepEqual(visible(t, "b"), ["b", "q"]);
});
test("nested bullets, headings and fenced code become movable blocks", () => {
  const t = fixture();
  importAnswer(
    t,
    "q",
    "# Main\n- Claim\n  - Detail\n  - Another\n- Code\n  ~~~ts\n  const x=0\n  ~~~\n- End"
  );
  const [heading] = t.blocks.q.children;
  const [claim, code, end] = t.blocks[heading].children;
  assert.equal(t.blocks[claim].children.length, 2);
  assert.match(t.blocks[t.blocks[code].children[0]].text, /const x=0/);
  assert.equal(t.blocks[end].text, "End");
});
test("the request uses the chosen branch, excludes siblings and follows edits", () => {
  const t = fixture();
  t.blocks.q.quote = "part";
  const prompt = promptFor(t, "q");
  assert.match(prompt, /Second/);
  assert.match(prompt, /part/);
  assert.doesNotMatch(prompt, /First/);
  move(t, "root", "b", "in");
  assert.match(promptFor(t, "q"), /First/);
  const combined = insert(t, "root", "Compare");
  combined.sources = ["a", "q"];
  assert.match(promptFor(t, combined.id), /Why/);
});
test("preserve legacy replies attached to a sample passage", () => {
  const t = initialTree([
    { id: "intro", question: "Old", state: "ready", text: "## Title\nBody" },
    {
      id: "custom",
      anchor: { parent: "intro", quote: "Body" },
      question: "My question",
      text: "Reply",
      state: "ready",
    },
  ]);
  assert.deepEqual(
    path(t, "custom").map((id) => t.blocks[id].text),
    ["Old", "Title", "Body", "My question"]
  );
});
test("an old page named demo replaces the sample and stays a single root", () => {
  const t = initialTree([
    { id: "demo", question: "Mine", state: "ready", text: "Kept" },
  ]);
  assert.deepEqual(t.roots, ["demo"]);
  assert.equal(t.blocks.demo.text, "Mine");
  assert.deepEqual(
    t.blocks.demo.children.map((id) => t.blocks[id].text),
    ["Kept"]
  );
});
test("fresh requests have no hidden branch context or fixed word budget", () => {
  const tree = fixture();
  const q = insert(tree, "root", "How do I start a potato chip company?");
  const prompt = promptFor(tree, q.id);
  assert.doesNotMatch(prompt, /Context:|First|Second|\d+ words/);
  assert.ok(prompt.endsWith(q.text));
});
test("parallel questions omit unfinished siblings and keep independent answer blocks", () => {
  const tree = fixture();
  const q2 = insert(tree, "question", "Another question", "b");
  q2.state = "running";
  assert.doesNotMatch(promptFor(tree, "q"), /Another question/);
  importAnswer(tree, q2.id, "- Newer");
  importAnswer(tree, "q", "- Older");
  assert.equal(tree.blocks[tree.blocks.q.children[0]].text, "Older");
  assert.equal(tree.blocks[q2.children[0]].text, "Newer");
});
test("the preview matches the prompt once its question is inserted", async () => {
  const { formatPrompt } = await import("../src/domain/prompt.ts");
  const t = fixture();
  const preview = formatPrompt(t, {
    request: "Can you elaborate?",
    quote: "Second",
    sources: ["b"],
  });
  const q = insert(t, "question", "Can you elaborate?", "b");
  q.quote = "Second";
  assert.equal(promptFor(t, q.id), preview);
});
test("short prose, hard-wrapped lines and a table stay in readable units at any depth", () => {
  const tree = fixture();
  importAnswer(
    tree,
    "q",
    "First sentence.\nStill one paragraph.\n\n## Costs\n\n| Expense | Cost |\n| --- | ---: |\n| Potatoes | ₹3 |\n\nOne more paragraph."
  );
  const [intro, section] = tree.blocks.q.children;
  assert.match(tree.blocks[intro].text, /Still one paragraph/);
  assert.equal(tree.blocks[section].heading, 2);
  const [table, conclusion] = tree.blocks[section].children;
  assert.match(tree.blocks[table].text, /Expense[\s\S]+Potatoes/);
  assert.equal(tree.blocks[conclusion].text, "One more paragraph.");
});
test("recover old page formatting and retain IDs for follow-ups", async () => {
  const { restorePresentation } = await import("../src/domain/initial.ts");
  const t = fixture();
  const title = insert(t, "answer", "1. Research the market", "root");
  const body = insert(t, "answer", "Keep my edited text", title.id);
  const q = insert(t, "question", "What about competitors?", body.id);
  for (const text of ["| Item | Cost |", "| --- | ---: |", "| Chips | ₹3 |"])
    insert(t, "answer", text, title.id);
  restorePresentation(t);
  assert.equal(title.heading, 2);
  assert.equal(title.children.length, 2);
  assert.match(t.blocks[title.children[1]].text, /Cost[\s\S]+Chips/);
  assert.equal(t.blocks[body.id].text, "Keep my edited text");
  assert.deepEqual(path(t, q.id), ["root", title.id, body.id, q.id]);
});

test("playgrounds branch through headings without mixing versions into the next prompt", () => {
  const tree: Tree = { blocks: {}, roots: [] };
  const root = insert(tree, "root", "Topic");
  const addVersion = (id: string, label: string) => {
    const q = insert(tree, "question", label, id);
    q.playground = { mode: "revise", values: [] };
    importAnswer(
      tree,
      q.id,
      "## Demo\n\n~~~html-live\n<button>" + label + "</button>\n~~~"
    );
    return tree.blocks[q.children[0]].children[0];
  };
  const start = insert(
    tree,
    "answer",
    "~~~html-live\nOriginal source\n~~~",
    root.id
  );
  const a = addVersion(start.id, "First change");
  const b = addVersion(start.id, "Second change");
  const c = addVersion(a, "Nested change");
  const links = playgroundLinks(tree);
  assert.deepEqual(
    links.get(start.id)?.children.map((item) => item.key),
    [a, b]
  );
  assert.equal(links.get(c)?.parent, a);
  const prompt = promptFor(tree, tree.blocks[a].children[0]);
  assert.match(prompt, /<button>First change/);
  assert.doesNotMatch(prompt, /Original source|Second change/);
});

test("focused headings and questions stay among peers under the same parent", () => {
  const t = fixture();
  assert.deepEqual(adjacentBlocks(t, "root", "a"), {
    previous: undefined,
    next: "b",
  });
  const first = insert(t, "answer", "First section", "b");
  first.heading = 2;
  insert(t, "answer", "Loose paragraph", "b");
  const last = insert(t, "answer", "Last section", "b");
  last.heading = 2;
  const question = insert(t, "question", "What else?", "b");
  assert.deepEqual(adjacentBlocks(t, "b", first.id), {
    previous: undefined,
    next: last.id,
  });
  assert.deepEqual(adjacentBlocks(t, "b", last.id), {
    previous: first.id,
    next: undefined,
  });
  assert.deepEqual(adjacentBlocks(t, "b", question.id), {
    previous: "q",
    next: undefined,
  });
});
