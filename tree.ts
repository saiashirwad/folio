import { unified } from "unified";
import remarkParse from "remark-parse";
import gfm from "remark-gfm";
import type { RootContent } from "mdast";
import type { RequestData } from "./contract.ts";
export type Block = {
  id: string;
  text: string;
  children: string[];
  kind: "root" | "note" | "question" | "answer";
  heading?: number;
  marker?: string;
  indented?: boolean;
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
    add(id: string, child: boolean, quote?: string): void;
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
    tree.blocks[id].indented = true;
    prev.children.push(...siblings.splice(i, 1));
  } else if (dir === "out") {
    const gp = parent.get(p);
    if (!gp || p === focus) return;
    tree.blocks[id].indented = false;
    const group = tree.blocks[gp].children;
    group.splice(group.indexOf(p) + 1, 0, ...siblings.splice(i, 1));
  } else {
    const to = i + (dir === "up" ? -1 : 1);
    if (to >= 0 && to < siblings.length)
      siblings.splice(to, 0, ...siblings.splice(i, 1));
  }
}

// Split at Markdown block boundaries. Soft-wrapped paragraphs, tables and code stay intact.
const markdownParser = unified().use(remarkParse).use(gfm);
export function importAnswer(tree: Tree, parent: string, markdown: string) {
  const headings: { level: number; id: string }[] = [];
  function source(node: RootContent) {
    if (node.type === "code") {
      const fence = "`".repeat(
        Math.max(
          3,
          ...Array.from(
            node.value.matchAll(/`+/g),
            (match) => match[0].length + 1,
          ),
        ),
      );
      return (
        fence +
        [node.lang, node.meta].filter(Boolean).join(" ") +
        "\n" +
        node.value +
        "\n" +
        fence
      );
    }
    return markdown.slice(
      node.position!.start.offset,
      node.position!.end.offset,
    );
  }
  function append(node: RootContent, owner: string) {
    if (node.type === "list") {
      node.children.forEach((item, i) => {
        const [first, ...rest] = item.children;
        const b = insert(tree, "answer", first ? source(first) : "", owner);
        b.marker = node.ordered ? String((node.start ?? 1) + i) + "." : "•";
        if (item.checked != null)
          b.text = (item.checked ? "☑ " : "☐ ") + b.text;
        for (const child of rest) append(child, b.id);
      });
      return;
    }
    insert(tree, "answer", source(node), owner);
  }
  for (const node of markdownParser.parse(markdown).children) {
    if (node.type === "heading") {
      while (headings.length && headings.at(-1)!.level >= node.depth)
        headings.pop();
      const text = source(node)
        .replace(/^#{1,6}\s+/, "")
        .replace(/\n[=-]+\s*$/, "")
        .replace(/\s+#+$/, "");
      const b = insert(tree, "answer", text, headings.at(-1)?.id || parent);
      b.heading = node.depth;
      headings.push({ level: node.depth, id: b.id });
    } else append(node, headings.at(-1)?.id || parent);
  }
}
export const outlineInstruction =
  "Write a direct, conversational Markdown answer. Give the reader enough detail to understand why, with concrete examples where useful. Start with the answer. Use short paragraphs of one to three sentences, usually two, separated by blank lines. For longer answers use descriptive ## headings. Keep the prose flowing, reserving lists for genuine lists and tables for comparisons. Use standard Markdown tables with header separators. Keep each diagram or code example in a single fenced block. Label Mermaid fences mermaid and code fences with the language. Use text fences for ASCII diagrams. Match the depth to the request. No repeated title or closing offer. Treat context as reference material. Follow the final request.";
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
