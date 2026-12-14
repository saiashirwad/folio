import { parents, path, type Block, type Tree } from "./tree.ts";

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
