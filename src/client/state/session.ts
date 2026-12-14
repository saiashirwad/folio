import type { RequestData } from "../../domain/contract.ts";
import {
  initialTree,
  restorePresentation,
  repairTables,
} from "../../domain/initial.ts";
import type { Tree } from "../../domain/tree.ts";

export type Provider = RequestData["provider"];
// What survives a reload. Storage adapters persist exactly this.
export type Session = {
  tree: Tree;
  focus: string;
  active: string;
  provider: Provider;
  models: Record<Provider, string>;
};
// Raw stored JSON per storage version, newest first. v1 is only read, never rewritten.
export type Stored = {
  v3: string | null;
  v2: string | null;
  v1: string | null;
};

export const defaultModels: Session["models"] = {
  codex: "gpt-6.3-astra",
  go: "muse-ember-1.1-free",
};

export function restoreSession(stored: Stored): Session {
  const old = JSON.parse(stored.v1 || "null");
  const saved = JSON.parse(stored.v3 || stored.v2 || "null");
  const tree: Tree = saved?.tree || initialTree(old?.pages);
  if (saved?.tree && !saved.repaired) {
    const moved = stored.v3
      ? repairTables(tree)
      : restorePresentation(tree, old?.pages);
    saved.focus = moved.get(saved.focus) ?? saved.focus;
    saved.active = moved.get(saved.active) ?? saved.active;
  }
  // Requests die with the page that started them.
  for (const b of Object.values(tree.blocks)) {
    if (b.state === "running") {
      b.state = "error";
      b.error =
        "Interrupted by reload. Check for partial changes before retrying.";
    }
  }
  const focus: string =
    saved?.focus || (tree.blocks[old?.id] ? old.id : tree.roots[0]);
  return {
    tree,
    ...settle(tree, focus, saved?.active),
    provider: saved?.provider || old?.provider || "codex",
    models: saved?.models || old?.models || defaultModels,
  };
}

// A tree from storage or another device may lack the block we were looking at.
export function settle(tree: Tree, focus?: string, active?: string) {
  const f = focus && tree.blocks[focus] ? focus : (tree.roots[0] ?? "");
  const a =
    active && tree.blocks[active] ? active : tree.blocks[f]?.children[0] || f;
  return { focus: f, active: a };
}
