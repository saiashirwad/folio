import { unified } from "unified";
import remarkParse from "remark-parse";
import gfm from "remark-gfm";
import type { RootContent } from "mdast";
import { insert, type Tree } from "./tree.ts";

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
