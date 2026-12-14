import { Atom } from "effect/reactivity";

import type { Navigation } from "../../domain/preferences.ts";
import {
  questionPrompt,
  rewritePrompt,
  type Activity,
} from "../../domain/prompt.ts";
import { playgroundLinks, type Block, type Tree } from "../../domain/tree.ts";
import type { Playground, Rewrite } from "../../domain/workspace.ts";
import { defaultModels, type Provider } from "./session.ts";

export type Composer = {
  recovered?: boolean;
  target: string;
  quote?: string | undefined;
  rewrite?: Rewrite;
  playground?: Playground | undefined;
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
// The keyboard placed the cursor, which holds a compact prompt under it open.
export const keyboardAtom = state(false);
export const editingAtom = state<string | null>(null);
export const composerAtom = state<Composer | null>(null);
export const draftAtom = state("");
export const selectedAtom = state<string[]>([]);
export const providerAtom = state<Provider>("codex");
export const modelsAtom = state(defaultModels);
export const writeAtom = state(false);

export const modelAtom = Atom.make((get) => get(modelsAtom)[get(providerAtom)]);

export const navigationAtom = Atom.make((get): Navigation => ({
  focus: get(focusAtom),
  active: get(activeAtom),
  provider: get(providerAtom),
  models: get(modelsAtom),
}));

// The question a composer creates. Submit inserts it and the preview formats it.
export function composedQuestion({
  composer,
  id,
  text,
  settings,
  selected,
  activity,
}: {
  composer: Composer;
  id: string;
  text: string;
  settings: NonNullable<Block["settings"]>;
  selected: string[];
  activity?: Activity | undefined;
}) {
  const parent = composer.mode === "ask" ? composer.target : undefined;
  const question: Block = {
    id,
    kind: parent ? "question" : "root",
    text,
    children: [],
    settings,
    activity,
    quote: composer.quote,
    playground: composer.playground,
    sources: composer.mode === "combine" ? selected : undefined,
  };
  return { parent, question };
}

// Only computed while the preview is open.
export const promptPreviewAtom = Atom.make((get) => {
  const composer = get(composerAtom);
  if (!composer) return "";
  if (composer.rewrite)
    return rewritePrompt(get(treeAtom), composer.target, {
      ...composer.rewrite,
      provider: get(providerAtom),
      instruction: get(draftAtom).trim(),
    });
  const { parent, question } = composedQuestion({
    composer,
    id: "",
    text: get(draftAtom).trim(),
    settings: {
      provider: get(providerAtom),
      model: get(modelAtom),
      write: get(writeAtom),
    },
    selected: get(selectedAtom),
  });
  return questionPrompt(get(treeAtom), question, parent);
});

// Composer-only atoms stay out of this snapshot so typing never invalidates every row.
export type View = Tree & {
  layout: Layout;
  focus: string;
  active: string;
  keyboard: boolean;
  selected: string[];
  editing: string | null;
  composer: Composer | null;
};
export const viewAtom = Atom.make((get): View => ({
  ...get(treeAtom),
  layout: get(layoutAtom),
  focus: get(focusAtom),
  active: get(activeAtom),
  keyboard: get(keyboardAtom),
  selected: get(selectedAtom),
  editing: get(editingAtom),
  composer: get(composerAtom),
}));
