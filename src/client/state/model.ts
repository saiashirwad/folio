import { outline } from "../../domain/indexed.ts";
import type { Navigation, Preferences } from "../../domain/preferences.ts";
import { questionIn, rewriteIn, type Activity } from "../../domain/prompt.ts";
import {
  isPlayground,
  visible,
  type Block,
  type Tree,
} from "../../domain/tree.ts";
import type { Playground, Rewrite } from "../../domain/workspace.ts";
import type { Provider } from "./session.ts";

export type Composer = {
  // A fresh form for each opening, even when its target stays the same.
  key: string;
  recovered?: boolean;
  target: string;
  quote?: string | undefined;
  rewrite?: Rewrite;
  playground?: Playground | undefined;
  mode: "ask" | "new" | "combine";
};
export type Layout = Preferences["layout"];

// What the reader shows. Composer fields stay out, so typing never gives the
// rows a new snapshot. `blocks` and `parent` are the store's own and are
// updated in place: a block object changes identity exactly when it changes.
export type View = Tree & {
  // Counts tree changes. `blocks` keeps its identity, so this tells two
  // snapshots apart.
  revision: number;
  parent: ReadonlyMap<string, string>;
  runningIds: ReadonlySet<string>;
  layout: Layout;
  focus: string;
  active: string;
  // The keyboard placed the cursor, which holds a compact prompt under it open.
  keyboard: boolean;
  selected: string[];
  editing: string | null;
  composer: Composer | null;
};
// What a request is made with.
export type Form = {
  draft: string;
  write: boolean;
  provider: Provider;
  models: Navigation["models"];
};
export type State = View & Form;

export const modelOf = (form: Pick<Form, "models" | "provider">) =>
  form.models[form.provider];

export const navigationOf = (state: State): Navigation => ({
  focus: state.focus,
  active: state.active,
  provider: state.provider,
  models: state.models,
});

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

// The prompt the open composer would send. Compute it only while the preview is open.
export function promptPreview(state: State) {
  const { composer } = state;
  if (!composer) return "";
  const view = outline({ tree: state, parent: state.parent });
  if (composer.rewrite)
    return rewriteIn(view, composer.target, {
      ...composer.rewrite,
      provider: state.provider,
      instruction: state.draft.trim(),
    });
  const { parent, question } = composedQuestion({
    composer,
    id: "",
    text: state.draft.trim(),
    settings: {
      provider: state.provider,
      model: modelOf(state),
      write: state.write,
    },
    selected: state.selected,
  });
  return questionIn(view, question, parent);
}

// Revisions are ordinary child questions, so a playground's versions follow
// from the branch around it. Undefined for a block without versions.
export function playgroundLinksOf(
  view: Tree & Pick<View, "parent">,
  id: string
) {
  const b = view.blocks[id];
  if (!b || !isPlayground(b)) return;
  const children: { key: string; title: string }[] = [];
  for (const child of b.children) {
    const q = view.blocks[child];
    if (q?.playground?.mode !== "revise") continue;
    for (const k of visible(view, q.id, true, true)) {
      const answer = view.blocks[k];
      if (answer.kind === "answer" && isPlayground(answer))
        children.push({ key: k, title: q.text });
    }
  }
  // The revision this block answers, through headings and list items.
  let parent: string | undefined;
  if (b.kind === "answer")
    for (let k = view.parent.get(id); k; k = view.parent.get(k)) {
      const q = view.blocks[k];
      if (q?.kind !== "question") continue;
      const source = view.parent.get(k);
      if (
        q.playground?.mode === "revise" &&
        source &&
        isPlayground(view.blocks[source])
      )
        parent = source;
      break;
    }
  return parent || children.length ? { parent, children } : undefined;
}
