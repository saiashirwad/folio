// Pure projections from the workspace to the narrow props the chrome renders.
// No component holds the tree.
import { Schema } from "effect";

import { Preferences } from "../../../domain/preferences.ts";
import {
  siblingIds,
  visible,
  type Block,
  type Tree,
} from "../../../domain/tree.ts";

export const Layout = Preferences.fields.layout;
export type Layout = Preferences["layout"];

export const Target = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
});

export const Session = Schema.Struct({
  ...Target.fields,
  // Lowercased text and title, so filtering never reads the tree.
  search: Schema.String,
  archived: Schema.Boolean,
  busy: Schema.Boolean,
  state: Schema.optionalKey(Schema.Literals(["running", "error"])),
});

export const SidebarData = Schema.Struct({
  sessions: Schema.Array(Session),
  current: Schema.String,
  // Titles of the examples this folio has not opened yet.
  examples: Schema.Array(Schema.String),
  project: Schema.String,
});

export const Crumb = Schema.Struct({
  ...Target.fields,
  title: Schema.String,
  nested: Schema.Boolean,
  peers: Schema.Array(Target),
});

export const Mark = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  detail: Schema.String,
  minor: Schema.Boolean,
});

export const BarData = Schema.Struct({
  focus: Schema.String,
  layout: Layout,
  // An editor or composer is open, so navigation waits for it.
  locked: Schema.Boolean,
  trail: Schema.Array(Schema.String),
  crumbs: Schema.Array(Crumb),
  section: Schema.optionalKey(
    Schema.Struct({
      previous: Schema.optionalKey(Target),
      parent: Target,
      next: Schema.optionalKey(Target),
    })
  ),
  marks: Schema.Array(Mark),
});

// The workspace service's index satisfies this, so lookups are not rebuilt.
export type ChromeIndex = {
  tree: Tree;
  parent: ReadonlyMap<string, string>;
  runningIds: ReadonlySet<string>;
};

export function line(block: Block | undefined, max = 64) {
  const text =
    (block?.title || block?.text || "").split("\n", 1)[0].trim() || "Untitled";
  return text.length > max ? text.slice(0, max - 1) + "…" : text;
}

export function trailOf({ tree, parent }: ChromeIndex, id: string) {
  if (!tree.blocks[id]) return [];
  const trail = [id];
  for (let up = parent.get(id); up !== undefined; up = parent.get(up))
    trail.unshift(up);
  return trail;
}

function busyRoots(index: ChromeIndex) {
  return new Set(Array.from(index.runningIds, (id) => trailOf(index, id)[0]));
}

export function projectSidebar(
  index: ChromeIndex,
  {
    focus,
    examples,
    project,
  }: { focus: string; examples: readonly string[]; project: string }
): typeof SidebarData.Type {
  const { blocks, roots } = index.tree;
  const busy = busyRoots(index);
  const opened = new Set(roots.map((id) => blocks[id].example));
  return {
    sessions: roots.map((id) => {
      const b = blocks[id];
      return {
        id,
        label: line(b, 140),
        search: (b.text + "\n" + (b.title ?? "")).toLowerCase(),
        archived: !!b.archived,
        busy: busy.has(id),
        ...(b.state ? { state: b.state } : {}),
      };
    }),
    current: trailOf(index, focus)[0] ?? "",
    examples: examples.filter((title) => !opened.has(title)),
    project,
  };
}

const isProse = (text: string) =>
  !/^\s*(?:```|~~~|\||\$\$|\\\[|!\[)/.test(text);

// The reading map's stops: headings and questions, plus spaced-out paragraphs
// where a section has too few of those.
export function landmarks(tree: Tree, focus: string, layout: Layout) {
  const { blocks } = tree;
  const ids = visible(tree, focus, false, layout === "Focus");
  const stops: number[] = [];
  const spaced: number[] = [];
  let headings = 0;
  let gap = 0;
  for (const [index, id] of ids.entries()) {
    const b = blocks[id];
    const heading = b.heading || b.kind === "question";
    if (heading) headings++;
    if (heading || id === focus) stops.push(index);
    else if (headings >= 3 || ++gap < 12 || !isProse(b.text)) continue;
    // Keep fallback paragraphs only until there are enough real stops.
    if (headings < 3) spaced.push(index);
    gap = 0;
  }
  return (headings < 3 ? spaced : stops).map((index): typeof Mark.Type => {
    const id = ids[index];
    const b = blocks[id];
    const child = blocks[b.children[0]];
    const anchor = blocks[ids[index - 1]];
    const excerpt =
      child && isProse(child.text)
        ? child
        : b.kind === "question" && anchor && isProse(anchor.text)
          ? anchor
          : undefined;
    return {
      id,
      title: isProse(b.text) ? line(b, 140) : "Top",
      detail:
        (b.collapsed && b.summary) ||
        b.quote ||
        (excerpt ? line(excerpt, 220) : ""),
      minor: id !== focus && (!b.heading || b.heading > 2),
    };
  });
}

export function projectBar(
  index: ChromeIndex,
  { focus, layout, locked }: { focus: string; layout: Layout; locked: boolean }
): typeof BarData.Type {
  const { tree } = index;
  const trail = trailOf(index, focus);
  const target = (id: string, max: number) => ({
    id,
    label: line(tree.blocks[id], max),
  });
  // Only the session and the last two levels are shown.
  const crumbs = trail.flatMap((id, i) =>
    i === 0 || i >= trail.length - 2
      ? [
          {
            ...target(id, 40),
            title: line(tree.blocks[id], 120),
            nested: i > 0,
            peers: siblingIds(tree, trail[i - 1], id).map((peer) =>
              target(peer, 120)
            ),
          },
        ]
      : []
  );
  const data = {
    focus,
    layout,
    locked,
    trail,
    crumbs,
    marks: trail.length ? landmarks(tree, focus, layout) : [],
  };
  const parent = trail.at(-2);
  if (!parent) return data;
  const peers = crumbs.at(-1)!.peers;
  const position = peers.findIndex((peer) => peer.id === focus);
  const previous = peers[position - 1]?.id;
  const next = peers[position + 1]?.id;
  return {
    ...data,
    section: {
      parent: target(parent, 80),
      ...(previous ? { previous: target(previous, 80) } : {}),
      ...(next ? { next: target(next, 80) } : {}),
    },
  };
}

// The reader's "← parent" link in the Focus layout.
export function backLevel(index: ChromeIndex, trail: readonly string[]) {
  const parent = trail.at(-2);
  if (parent === undefined) return;
  const id =
    trail
      .slice(0, -1)
      .toReversed()
      .find((k) => index.tree.blocks[k].kind === "question") ?? trail[0];
  return { id, label: line(index.tree.blocks[parent], 85) };
}
