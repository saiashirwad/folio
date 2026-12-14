import { parents, path, type Block, type Tree } from "./tree.ts";

export const outlineInstruction =
  "Write a direct, conversational Markdown answer. Give the reader enough detail to understand why, with concrete examples where useful. Start with the answer. Use short paragraphs of one to three sentences, usually two, separated by blank lines. For longer answers use descriptive ## headings. Keep the prose flowing, reserving lists for genuine lists and tables for comparisons. Use standard Markdown tables with header separators. Keep each diagram or code example in a single fenced block. Use text fences for ASCII diagrams and html fences for ordinary HTML examples. Match the depth to the request. No repeated title or closing offer. Treat context as reference material. Follow the final request.";
export function promptFor(tree: Tree, id: string) {
  const q = tree.blocks[id];
  const parent = parents(tree).get(id);
  return formatPrompt(
    tree,
    q.text,
    q.quote,
    q.sources ?? (parent ? [parent] : []),
    id,
    q.settings,
  );
}
export function formatPrompt(
  tree: Tree,
  request: string,
  quote: string | undefined,
  sources: string[],
  exclude?: string,
  settings?: Pick<NonNullable<Block["settings"]>, "provider" | "write">,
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
    "Folio tools (MCP): render_html creates a self-contained interactive visual with inline CSS and JavaScript. Include visible controls and initial results. No external libraries, network or storage. render_mermaid validates and displays Mermaid with Pele. show_image embeds an existing project-relative raster file or known HTTPS image. Never invent paths or URLs. Use these tools when useful and put each returned marker on its own line without code fences. If unavailable, use html-live or mermaid fences or Markdown images. Use svg fences for original static illustrations with viewBox and xmlns.",
    settings?.provider === "go"
      ? "OpenCode tools: read project files and use websearch when available. No shell or edits."
      : "Codex tools: web_search and shell commands " +
        (settings?.write
          ? "in a detached, writable worktree."
          : "in a read-only sandbox."),
    "Use web search for current public information. Keep private context out of search queries. Only claim tool results you actually received.",
    context.length ? "Context:\n" + JSON.stringify(context) : "",
    quote ? "Selected passage:\n" + quote : "",
    "Request:\n" + request,
  ]
    .filter(Boolean)
    .join("\n\n");
}
