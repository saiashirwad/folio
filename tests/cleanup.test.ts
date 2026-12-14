import assert from "node:assert/strict";
import test from "node:test";

import { Effect } from "effect";

import {
  composerAtom,
  draftAtom,
  editingAtom,
  treeAtom,
  writeAtom,
} from "../src/client/state/atoms.ts";
import { defaultModels } from "../src/client/state/session.ts";
import { createStore } from "../src/client/state/store.ts";
import {
  finishAnswer,
  imagePath,
  isStructured,
} from "../src/domain/markdown.ts";
import { themeSvg } from "../src/domain/svg.ts";
import { insert, siblingIds, visible, type Tree } from "../src/domain/tree.ts";

// root ─ a ─ a1
//      └ b
function sample() {
  const tree: Tree = { blocks: {}, roots: [] };
  insert(tree, "root", "Topic", undefined, "root");
  insert(tree, "answer", "First", "root", "a");
  insert(tree, "answer", "Nested", "a", "a1");
  insert(tree, "answer", "Second", "root", "b");
  return tree;
}
function setup() {
  return createStore(
    "/project",
    {
      tree: sample(),
      focus: "root",
      active: "a1",
      provider: "codex",
      models: defaultModels,
    },
    {
      stop: () => Effect.void,
      confirm: () => true,
      alert() {},
      reveal() {},
      scrollTop: () => 0,
      scrollTo() {},
    }
  );
}

test("deleting the composer's target or ancestor discards its draft", () => {
  for (const [target, removed] of [
    ["b", "b"],
    ["a1", "a"],
  ]) {
    const { registry, actions } = setup();
    actions.ask(target);
    actions.setDraft("Why?");
    actions.setWrite(true);
    actions.remove(removed);
    assert.equal(registry.get(composerAtom), null);
    assert.equal(registry.get(draftAtom), "");
    assert.equal(registry.get(writeAtom), false);
  }
});

test("deleting another block leaves the composer and editor alone", () => {
  const { registry, actions } = setup();
  actions.ask("a1");
  actions.setDraft("Why?");
  actions.edit("a");
  actions.remove("b");
  assert.equal(registry.get(composerAtom)?.target, "a1");
  assert.equal(registry.get(draftAtom), "Why?");
  assert.equal(registry.get(editingAtom), "a");
});

test("a remote removal detaches an unsent draft without keeping write access", () => {
  const { registry, actions } = setup();
  const without = (id: string) => {
    const next = sample();
    for (const b of Object.values(next.blocks))
      b.children = b.children.filter((k) => k !== id);
    delete next.blocks[id];
    return next;
  };
  actions.ask("b");
  actions.setDraft("Why?");
  actions.setWrite(true);
  actions.replaceTree(without("b"));
  assert.equal(registry.get(composerAtom)?.mode, "new");
  assert.equal(registry.get(draftAtom), "Why?");
  assert.equal(registry.get(writeAtom), false);

  // A new topic does not hang from the block it was opened on.
  actions.replaceTree(sample());
  actions.zoom("b");
  actions.newRoot();
  actions.setDraft("Something else");
  actions.replaceTree(without("b"));
  assert.equal(registry.get(composerAtom)?.mode, "new");
  assert.equal(registry.get(draftAtom), "Something else");
});

test("a manual edit marks a heading only when it is the whole block", () => {
  const { registry, actions } = setup();
  const edit = (text: string) => {
    actions.edit("a", text);
    const { heading, text: stored } = registry.get(treeAtom).blocks.a;
    return { heading, text: stored };
  };
  assert.deepEqual(edit("## Title"), { heading: 2, text: "Title" });
  assert.deepEqual(edit("Title\n---"), { heading: 2, text: "Title" });
  assert.deepEqual(edit("## Title ##"), { heading: 2, text: "Title" });
  assert.deepEqual(edit("## See [docs][d]\n\n[d]: https://example.com"), {
    heading: 2,
    text: "See [docs][d]\n\n[d]: https://example.com",
  });
  for (const several of [
    "## Title\n\nBody",
    "## Title\nBody",
    "## One\n## Two",
  ])
    assert.deepEqual(edit(several), { heading: undefined, text: several });
});

test("a block rewrite parses headings the way a manual edit does", () => {
  const rewrite = (
    text: string,
    heading: number | undefined,
    answer: string,
    passage?: string,
    mode: "rewrite" | "summarize" = "rewrite"
  ) => {
    const tree = sample();
    const start = passage ? text.indexOf(passage) : 0;
    Object.assign(tree.blocks.b, {
      text,
      heading,
      rewrite: {
        mode,
        start,
        end: start + (passage ?? text).length,
        source: text,
        passage: !!passage,
        instruction: "Change it",
        provider: "codex",
        model: "m",
      },
    });
    finishAnswer(tree, "b", answer, crypto.randomUUID());
    const b = tree.blocks.b;
    return { heading: b.heading, text: b.text };
  };
  assert.deepEqual(rewrite("Body", undefined, "### New"), {
    heading: 3,
    text: "New",
  });
  assert.deepEqual(rewrite("Old", 2, "New"), { heading: 2, text: "New" });
  assert.deepEqual(rewrite("1. Old", 2, "Setup", "Old"), {
    heading: 2,
    text: "1. Setup",
  });
  for (const several of [
    "One\n\nTwo",
    "One\nTwo",
    "## One\n\nTwo",
    "```js\n1\n```",
  ])
    assert.deepEqual(rewrite("Old", 2, several), {
      heading: undefined,
      text: several,
    });
  assert.deepEqual(rewrite("Old title", 2, "new\n\nbody", "title"), {
    heading: undefined,
    text: "Old new\n\nbody",
  });
  assert.equal(
    rewrite("Old", 2, "Short", undefined, "summarize").heading,
    undefined
  );
});

test("fences and tables on any line keep Enter and Tab in the editor", () => {
  for (const text of [
    "```js",
    "Intro\n```js\nconst a = 1;",
    "Intro\n\n$$\nx",
    "> ~~~",
    "- item\n  ```",
    "1. ```",
    "Name | Qty\n--- | ---",
  ])
    assert.equal(isStructured(text), true, text);
  for (const text of ["Plain words", "Use ``` in prose", "a | b", "One\nTwo"])
    assert.equal(isStructured(text), false, text);
});

test("image paths decode escapes and keep a literal percent sign", () => {
  assert.equal(imagePath("50%off.png"), "50%off.png");
  assert.equal(imagePath("100%25%20done.png"), "100% done.png");
  assert.equal(imagePath("caf%C3%A9%20%zz.png"), "café %zz.png");
  assert.equal(imagePath("%ab.png"), "%ab.png");
});

test("SVG theming resolves tokens with fallbacks and leaves other variables", () => {
  const palette = {
    ink: "#111",
    dim: "#222",
    side: "#333",
    agent: "#444",
    surface: "#555",
    you: "#666",
  };
  assert.match(
    themeSvg('<svg><path style="fill:red"/></svg>', palette, "#999"),
    /^<svg style="--pele-bg:#999;[^"]+"><path style="fill:red"/
  );
  const themed = themeSvg(
    [
      "var(--ink)",
      "var( --ink , #000)",
      "var(--agent, var(--dim, rgb(0, 0, 0)))",
      "var(--own, var(--you, red))",
      "var(--surface) var(--bg,#fff)",
      "var(--inked, red)",
      "var(--pele-bg,#fff)",
    ].join(";"),
    palette,
    "#999"
  );
  assert.equal(
    themed,
    "#111;#111;#444;var(--own, #666);#999 #999;var(--inked, red);var(--pele-bg,#fff)"
  );
  assert.match(
    themeSvg('<svg style="--a:1">', palette, "#999"),
    /style="--pele-bg:#999;--pele-fg:#111;.*--a:1"/
  );
});

test("a missing child is skipped by tree walks", () => {
  const tree = sample();
  tree.blocks.a.heading = 2;
  tree.blocks.root.children.push("gone");
  assert.deepEqual(visible(tree, "root"), ["root", "a", "a1", "b"]);
  assert.deepEqual(siblingIds(tree, "root", "a"), ["a"]);
});
