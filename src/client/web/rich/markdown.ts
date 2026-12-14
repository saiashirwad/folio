import type { Element, Root, RootContent } from "hast";
import { toHtml } from "hast-util-to-html";
import katex from "rehype-katex";
import remarkParse from "remark-parse";
import remarkRehype from "remark-rehype";
import { unified } from "unified";

import { markdownPlugins, prepareMarkdown } from "../../../domain/markdown.ts";
import { cache } from "./cache.ts";

declare module "hast" {
  interface ElementData {
    // KaTeX output, inserted as markup so MathML gets its own namespace.
    html?: string;
  }
}

// Relative addresses and these protocols only, so no `javascript:` or `data:`.
export function safeUrl(url: string) {
  const colon = url.indexOf(":");
  const path = url.search(/[/?#]/);
  if (colon < 0 || (path >= 0 && colon > path)) return url;
  return /^(?:https?|ircs?|mailto|xmpp)$/i.test(url.slice(0, colon)) ? url : "";
}

const math = ["katex", "katex-display", "katex-error"];

function isMath({ properties }: Element) {
  return (
    Array.isArray(properties.className) &&
    properties.className.some((name) => math.includes(String(name)))
  );
}

function safe(node: RootContent): RootContent {
  // There is no rehype-raw: raw HTML is only ever text.
  if (node.type === "raw") return { type: "text", value: node.value };
  if (node.type !== "element") return node;
  const properties = { ...node.properties };
  for (const name of ["href", "src"])
    if (typeof properties[name] === "string")
      properties[name] = safeUrl(properties[name]);
  // An empty href would navigate to this same document.
  if (node.tagName === "a" && !properties.href) delete properties.href;
  if (isMath(node))
    return {
      ...node,
      properties,
      children: [],
      data: { html: toHtml({ type: "root", children: node.children }) },
    };
  return {
    ...node,
    properties,
    children: node.children.map(safe) as Element["children"],
  };
}

// Sizes are the source's: the tree grows with it.
const parsed = cache<{ size: number; tree: Root }>(
  2_000_000,
  (entry) => entry.size
);

// Only footnotes need a block-specific ID prefix. Share the compiled
// plugins and cached result for ordinary Markdown across the outline.
function pipeline(id: string) {
  return unified()
    .use(remarkParse)
    .use(markdownPlugins)
    .use(remarkRehype, {
      allowDangerousHtml: true,
      clobberPrefix: "folio-" + id + "-",
    })
    .use(katex, { trust: false, maxSize: 20 })
    .freeze();
}
const shared = pipeline("");

// Callers share the returned tree and must not change it.
export function parse(id: string, text: string): Root {
  const scoped = text.includes("[^");
  const key = scoped ? JSON.stringify([id, text]) : ":" + text;
  const hit = parsed.get(key);
  if (hit) return hit.tree;
  const processor = scoped ? pipeline(id) : shared;
  const root = processor.runSync(
    processor.parse(prepareMarkdown(text))
  ) as Root;
  const tree: Root = { type: "root", children: root.children.map(safe) };
  parsed.set(key, { size: text.length, tree });
  return tree;
}
