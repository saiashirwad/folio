import assert from "node:assert/strict";

import {
  insert,
  intact,
  move,
  visible,
  type Tree,
} from "../../src/domain/tree.ts";

const directions = {
  up: "up",
  down: "down",
  indent: "in",
  outdent: "out",
  outdentWhileZoomed: "out",
} as const;
type Action = keyof typeof directions | "toggle";

function observe(schedule: Action[]) {
  const tree: Tree = { blocks: {}, roots: [] };
  const root = insert(tree, "root", "Topic", undefined, "r");
  const a = insert(tree, "answer", "A", "r", "a");
  const b = insert(tree, "answer", "B", "r", "b");
  insert(tree, "question", "Why?", "b", "q");

  function state() {
    assert.ok(intact(tree));
    assert.deepEqual(b.children, ["q"]);
    const outer = visible(tree, "r");
    const inner = visible(tree, "a");
    for (const view of [outer, inner])
      assert.equal(view.includes("b"), view.includes("q"));
    return {
      first: root.children[0] === "b",
      nested: a.children.includes("b"),
      folded: !!a.collapsed,
      shown: outer.includes("b"),
      zoomedShown: inner.includes("b"),
    };
  }

  const events = [
    { state: state() },
    ...schedule.map((action) => {
      if (action === "toggle") a.collapsed = !a.collapsed;
      else
        move(
          tree,
          action === "outdentWhileZoomed" ? "a" : "r",
          "b",
          directions[action]
        );
      return { action, state: state() };
    }),
  ];
  return { name: schedule.join(" "), events };
}

export function outline() {
  // Exercise movement at both boundaries, including no-ops and a folded parent.
  return [
    observe([
      "up",
      "indent",
      "up",
      "toggle",
      "outdent",
      "down",
      "indent",
      "toggle",
      "outdentWhileZoomed",
      "outdent",
    ]),
    observe([
      "down",
      "outdent",
      "indent",
      "outdentWhileZoomed",
      "toggle",
      "indent",
      "up",
      "down",
      "toggle",
      "outdent",
      "up",
    ]),
  ];
}
