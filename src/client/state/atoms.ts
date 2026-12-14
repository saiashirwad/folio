import { Atom } from "effect/reactivity";

import type { Navigation } from "../../domain/preferences.ts";
import { formatPrompt, rewritePrompt } from "../../domain/prompt.ts";
import { playgroundLinks, type Tree } from "../../domain/tree.ts";
import type { Playground, Rewrite } from "../../domain/workspace.ts";
import { defaultModels, type Provider, type Session } from "./session.ts";

export type Composer = {
  target: string;
  quote?: string;
  rewrite?: Rewrite;
  playground?: Playground;
  mode: "ask" | "new" | "combine";
};

// Source state outlives its subscribers: actions read it between renders.
const state = <A>(value: A) => Atom.keepAlive(Atom.make(value));

export const treeAtom = state<Tree>({ blocks: {}, roots: [] });
export const playgroundLinksAtom = Atom.make((get) =>
  playgroundLinks(get(treeAtom))
);
export type Layout = "Steps" | "Flat" | "Focus";
export const layoutAtom = state<Layout>("Steps");
export const focusAtom = state("");
export const activeAtom = state("");
export const editingAtom = state<string | null>(null);
export const composerAtom = state<Composer | null>(null);
export const draftAtom = state("");
export const selectedAtom = state<string[]>([]);
export const providerAtom = state<Provider>("codex");
export const modelsAtom = state(defaultModels);
export const writeAtom = state(false);
export const storageFullAtom = state(false);

export const modelAtom = Atom.make((get) => get(modelsAtom)[get(providerAtom)]);

export const navigationAtom = Atom.make((get): Navigation => ({
  focus: get(focusAtom),
  active: get(activeAtom),
  provider: get(providerAtom),
  models: get(modelsAtom),
}));
export const sessionAtom = Atom.make((get): Session => ({
  tree: get(treeAtom),
  ...get(navigationAtom),
}));

// Only computed while the preview is open.
export const promptPreviewAtom = Atom.make((get) => {
  const composer = get(composerAtom);
  if (composer?.rewrite)
    return rewritePrompt(get(treeAtom), composer.target, {
      ...composer.rewrite,
      provider: get(providerAtom),
      instruction: get(draftAtom).trim(),
    });
  return formatPrompt(
    get(treeAtom),
    get(draftAtom).trim(),
    composer?.quote,
    composer?.mode === "ask"
      ? [composer.target]
      : composer?.mode === "combine"
        ? get(selectedAtom)
        : [],
    undefined,
    { provider: get(providerAtom), write: get(writeAtom) },
    composer?.playground,
    composer?.mode === "new" || composer?.mode === "combine"
  );
});

// Composer-only atoms stay out of this snapshot so typing never invalidates every row.
export type View = Tree & {
  layout: Layout;
  focus: string;
  active: string;
  selected: string[];
  editing: string | null;
  composer: Composer | null;
};
export const viewAtom = Atom.make((get): View => ({
  ...get(treeAtom),
  layout: get(layoutAtom),
  focus: get(focusAtom),
  active: get(activeAtom),
  selected: get(selectedAtom),
  editing: get(editingAtom),
  composer: get(composerAtom),
}));
