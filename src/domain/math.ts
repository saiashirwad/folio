import type { Nodes } from "mdast";
import gfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";

const literalParser = unified().use(remarkParse).use(gfm);

// Keep the opening fence inside its list item or quote. A fresh unindented
// line would end that container. Existing multiline bodies keep their prefixes.
function display(body: string, before: string, after: string) {
  const container =
    /^(?:[ \t]*>[ \t]?)*[ \t]*(?:(?:[-+*]|\d+[.)])[ \t]+)?$/.test(before);
  const indent = container ? before.replace(/[^>\t ]/g, " ") : "";
  const start = container ? "" : "\n";
  const end = after.trim() ? "\n" + indent : "";
  const content = body.startsWith("\n")
    ? body
    : "\n" + indent + body.trimStart();
  const close = /\n[> \t]*$/.test(content)
    ? content
    : content.trimEnd() + "\n" + indent;
  return start + "$$" + close + "$$" + end;
}

// Resolve paired delimiters first. A stray display fence would otherwise
// turn every subsequent heading and paragraph into one unfinished equation.
const expression = new RegExp(
  [
    /(?<!\\)\\\[([\s\S]*?)(?<!\\)\\\]/.source,
    /(?<!\\)\$\$([\s\S]*?)(?<!\\)\$\$/.source,
    /(?<!\\)\\\((.+?)\\\)/.source,
    /^\[ +([^\]\n]*=[^\]\n]*) +\] *$/.source, // old saved display math
    /(?<![\\$])\$(?=\d[\d,.]*(?:\s|$))(?![^$\n]*\S\$(?!\d))/.source,
    /(?<!\\)\$\$/.source,
  ].join("|"),
  "gm"
);

function prose(text: string, inlineOnly = false) {
  return text.replace(
    expression,
    (raw, bracket, dollars, inline, legacy, offset) => {
      const body = bracket ?? dollars ?? legacy ?? inline;
      if (body === undefined) return raw === "$$" ? "\\$\\$" : "\\$";
      if (inline || inlineOnly) return "$" + body.trim() + "$";
      const end = offset + raw.length;
      const eol = text.indexOf("\n", end);
      return display(
        body,
        text.slice(text.lastIndexOf("\n", offset - 1) + 1, offset),
        text.slice(end, eol < 0 ? text.length : eol)
      );
    }
  );
}

// Normalize model dialects before Markdown can interpret a standalone "="
// in a formula as a heading underline. Never transform literal code or HTML.
export function mathMarkdown(source: string) {
  if (!/[\\$]/.test(source) && !/^\s*\[.*=.*\]\s*$/m.test(source))
    return source;
  if (!/[`~<|]|^ {4}|^#{1,6} /m.test(source)) return prose(source);
  let result = "",
    cursor = 0;
  function flush(end: number, inlineOnly = false) {
    result += prose(source.slice(cursor, end), inlineOnly);
    cursor = end;
  }
  function visit(node: Nodes, inlineOnly = false) {
    if (
      node.type === "code" ||
      node.type === "inlineCode" ||
      node.type === "html"
    ) {
      flush(node.position!.start.offset!, inlineOnly);
      cursor = node.position!.end.offset!;
      result += source.slice(node.position!.start.offset!, cursor);
    } else if ("children" in node) {
      // A line break would end a table cell or an ATX heading. Setext
      // headings may be misparsed formulas, so leave them for display().
      const container =
        node.type === "tableCell" ||
        (node.type === "heading" &&
          source[node.position!.start.offset!] === "#");
      if (container) flush(node.position!.start.offset!);
      for (const child of node.children) visit(child, inlineOnly || container);
      if (container) flush(node.position!.end.offset!, true);
    }
  }
  visit(literalParser.parse(source));
  return result + prose(source.slice(cursor));
}
