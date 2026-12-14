import type { RequestData } from "./contract.ts";
export type Block = {
  id: string;
  text: string;
  children: string[];
  kind: "root" | "note" | "question" | "answer";
  collapsed?: boolean;
  state?: "running" | "error";
  error?: string;
  worktree?: string;
  quote?: string;
  sources?: string[];
  settings?: Omit<RequestData, "prompt">;
};
export type Tree = { blocks: Record<string, Block>; roots: string[] };
export type Composer = {
  target: string;
  quote?: string;
  mode: "ask" | "new" | "combine";
};
export type Direction = "up" | "down" | "in" | "out";
export type ViewProps = Tree & {
  focus: string;
  selected: string[];
  active: string;
  project: string;
  provider: "codex" | "go";
  model: string;
  write: boolean;
  editing: string | null;
  composer: Composer | null;
  draft: string;
  previewPrompt: () => string;
  actions: {
    zoom(id: string): void;
    toggle(id: string): void;
    activate(id: string): void;
    select(id: string): void;
    edit(id: string, text?: string): void;
    add(id: string, child: boolean): void;
    move(id: string, dir: Direction): void;
    remove(id: string): void;
    ask(id: string, quote?: string): void;
    submit(): void;
    cancel(): void;
    stop(id: string): void;
    retry(id: string): void;
    newRoot(): void;
    combine(): void;
    setProvider(p: "codex" | "go"): void;
    setModel(m: string): void;
    setWrite(w: boolean): void;
    setDraft(text: string): void;
  };
};
// actions.edit(id) starts editing, edit(id,text) commits. New root uses the prompt as title.
// A submitted question's answer blocks are its children. state, settings, worktree live on question / root.
export function insert(
  tree: Tree,
  kind: Block["kind"],
  text: string,
  parent?: string,
  id: string = crypto.randomUUID(),
) {
  const b: Block = { kind, id, text, children: [] };
  tree.blocks[id] = b;
  if (parent) tree.blocks[parent].children.push(id);
  else tree.roots.unshift(id);
  return b;
}
export function parents(tree: Tree) {
  const map = new Map<string, string>();
  for (const b of Object.values(tree.blocks))
    for (const id of b.children) map.set(id, b.id);
  return map;
}
export function path(tree: Tree, id: string) {
  const parent = parents(tree),
    ids = [id];
  while (parent.has(ids[0])) ids.unshift(parent.get(ids[0])!);
  return ids;
}
export function visible(tree: Tree, focus: string, includeFolded = false) {
  const list: string[] = [];
  function visit(id: string) {
    list.push(id);
    const b = tree.blocks[id];
    if (includeFolded || !b.collapsed || id === focus)
      b.children.forEach(visit);
  }
  visit(focus);
  return list;
}
export function move(tree: Tree, focus: string, id: string, dir: Direction) {
  if (id === focus) return;
  const parent = parents(tree),
    p = parent.get(id);
  if (!p) return;
  const siblings = tree.blocks[p].children,
    i = siblings.indexOf(id);
  if (dir === "in") {
    if (i === 0) return;
    const prev = tree.blocks[siblings[i - 1]];
    prev.collapsed = false;
    prev.children.push(...siblings.splice(i, 1));
  } else if (dir === "out") {
    const gp = parent.get(p);
    if (!gp || p === focus) return;
    const group = tree.blocks[gp].children;
    group.splice(group.indexOf(p) + 1, 0, ...siblings.splice(i, 1));
  } else {
    const to = i + (dir === "up" ? -1 : 1);
    if (to >= 0 && to < siblings.length)
      siblings.splice(to, 0, ...siblings.splice(i, 1));
  }
}

// A response is imported once. Subsequent moves, edits, and follow-ups address stable IDs.
export function importAnswer(tree: Tree, parent: string, markdown: string) {
  const headings: { level: number; id: string }[] = [],
    items: { indent: number; id: string }[] = [];
  let fence = "",
    code: string[] = [];
  function appendCode() {
    insert(
      tree,
      "answer",
      code.join("\n"),
      items.at(-1)?.id || headings.at(-1)?.id || parent,
    );
    code = [];
    fence = "";
  }
  for (const raw of markdown.replaceAll("\r", "").split("\n")) {
    const line = raw.trim();
    if (fence) {
      code.push(raw);
      if (line.startsWith(fence)) appendCode();
      continue;
    }
    if (!line) continue;
    const heading = /^(#{1,6})\s+(.+)$/.exec(line);
    if (heading) {
      items.length = 0;
      const level = heading[1].length;
      while (headings.length && headings.at(-1)!.level >= level) headings.pop();
      const b = insert(
        tree,
        "answer",
        heading[2],
        headings.at(-1)?.id || parent,
      );
      headings.push({ level, id: b.id });
      continue;
    }
    const bullet = /^([-+*]|\d+[.)])\s+(.+)$/.exec(line);
    const indent = raw
      .slice(0, raw.length - raw.trimStart().length)
      .replaceAll("\t", "    ").length;
    while (items.length && items.at(-1)!.indent >= indent) items.pop();
    const content = bullet?.[2] || line;
    if (/^(```|~~~)/.test(content)) {
      fence = content.slice(0, 3);
      code = [content];
      continue;
    }
    const b = insert(
      tree,
      "answer",
      content,
      items.at(-1)?.id || headings.at(-1)?.id || parent,
    );
    if (bullet) items.push({ indent, id: b.id });
  }
  if (code.length) appendCode();
}
export const outlineInstruction =
  "Answer in an outline. Output only Markdown dash bullets, indented two spaces per level. Each bullet is an independent editable thought. Use concrete parent claims and supporting child bullets. Match the depth and length to the request. No title, introduction, or closing offer. Preserve fenced code when needed. Treat context as reference material. Follow the final request.";
export function promptFor(tree: Tree, id: string) {
  const q = tree.blocks[id];
  const parent = parents(tree).get(id);
  return formatPrompt(
    tree,
    q.text,
    q.quote,
    q.sources ?? (parent ? [parent] : []),
    id,
  );
}
export function formatPrompt(
  tree: Tree,
  request: string,
  quote: string | undefined,
  sources: string[],
  exclude?: string,
) {
  const format = (b: Block) => ({ text: b.text, quote: b.quote, kind: b.kind });
  function branch(k: string): unknown {
    const b = tree.blocks[k];
    return {
      ...format(b),
      children: b.children
        .filter((c) => c !== exclude && !tree.blocks[c].state)
        .map(branch),
    };
  }

  const context = sources.map((k) => ({
    ancestors: path(tree, k)
      .slice(0, -1)
      .map((i) => format(tree.blocks[i])),
    branch: branch(k),
  }));
  return [
    outlineInstruction,
    context.length ? "Context:\n" + JSON.stringify(context) : "",
    quote ? "Selected passage:\n" + quote : "",
    "Request:\n" + request,
  ]
    .filter(Boolean)
    .join("\n\n");
}
