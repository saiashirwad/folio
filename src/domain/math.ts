import type { Nodes } from "mdast";
import remarkParse from "remark-parse";
import { unified } from "unified";

const parser = unified().use(remarkParse);

// Normalize model dialects before Markdown consumes the backslashes.
// Keep literal examples, script bodies and diagram labels byte-for-byte.
export function mathMarkdown(source: string) {
  if (!/[\\$]/.test(source) && !/^\s*\[.*=.*\]\s*$/m.test(source))
    return source;
  function prose(text: string) {
    return text.replace(
      /\\\[([\s\S]*?)\\\]|\$\$([^$]+?)\$\$|\\\((.+?)\\\)|^\[ +([^\]\n]*=[^\]\n]*) +\] *$|(?<![\\$])\$(?=\d[\d,.]*(?:\s|$))(?![^$\n]*\S\$(?!\d))/gm,
      (raw, display, dollars, inline, legacy) => {
        if (inline) return "$" + inline.trim() + "$";
        const formula = display ?? dollars ?? legacy;
        if (formula === undefined) return "\\$";
        if (dollars && /^\s*\n/.test(dollars) && /\n\s*$/.test(dollars))
          return raw;
        return "\n$$\n" + formula.trim() + "\n$$\n";
      }
    );
  }
  if (!/[`~]|^ {4}/m.test(source)) return prose(source);
  let result = "",
    cursor = 0;
  function visit(node: Nodes) {
    if (node.type === "code" || node.type === "inlineCode") {
      const start = node.position!.start.offset!,
        end = node.position!.end.offset!;
      result += prose(source.slice(cursor, start)) + source.slice(start, end);
      cursor = end;
    } else if ("children" in node) node.children.forEach(visit);
  }
  visit(parser.parse(source));
  return result + prose(source.slice(cursor));
}
