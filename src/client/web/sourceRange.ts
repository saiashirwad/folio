import type { RootContent } from "hast";

import { prepareMarkdown } from "../../domain/markdown.ts";
import { parse } from "./rich/markdown.ts";

const inline = new Set(["a", "em", "strong", "del", "code"]);
const table = new Set(["table", "thead", "tbody", "tfoot", "tr"]);

// An entity or escape is one indivisible source token, even when the
// decoded value itself starts with "&". Reject other transformations.
function within(raw: string, value: string, index: number) {
  if (raw === value) return index;
  let offset = index;
  const decoded = raw.replace(
    /\\[!-/:-@[-`{-~]|&(?:#(?:\d+|[xX][\da-fA-F]+)|[a-zA-Z]+\d*);/g,
    (token, at: number) => {
      const p = parse("", token).children[0];
      const child = p?.type === "element" && p.children[0];
      const plain = child && child.type === "text" ? child.value : token;
      if (offset >= at + plain.length) offset += token.length - plain.length;
      else if (offset > at && plain !== token) offset = Number.NaN;
      return plain;
    }
  );
  if (decoded === value && Number.isFinite(offset)) return offset;
}

// The browser counts UTF-16 units in rendered text. Remark positions count
// them in the source, including invisible markers, URLs and heading prefixes.
// Use the same cached syntax tree as Rich so repeated words stay distinct.
export function markdownRange(
  source: string,
  rendered: string,
  start: number,
  end: number,
  preferLeft = false,
  generated?: () => string | undefined,
  deleting = false
) {
  if (source === rendered) return { start, end };
  // Offsets from normalized math or line endings refer to a different string.
  if (prepareMarkdown(source) !== source) return;
  let shown = "";
  let from: number | undefined;
  let to: number | undefined;
  let unsafe = false;

  function leaf(value: string, at?: number, limit?: number) {
    const left = shown.length;
    shown += value;
    const right = shown.length;
    if (at === undefined || limit === undefined || !value) return;
    const raw = source.slice(at, limit);
    const offset = (i: number) => {
      const n = within(raw, value, i);
      if (n !== undefined) return at + n;
    };
    if (left <= start && start < right) from = offset(start - left);
    if (left < end && end <= right) to = offset(end - left);
  }

  function visit(node: RootContent) {
    const at = node.position?.start.offset;
    const limit = node.position?.end.offset;
    if (node.type === "text") {
      leaf(node.value, at, limit);
      return;
    }
    if (node.type !== "element") return;
    const tag = node.tagName;
    const left = shown.length;
    if (node.data?.html !== undefined || tag === "img") {
      // Rendered formula glyphs and image controls have no editable source
      // offsets. Count them so prose on either side still maps.
      const content = generated?.();
      if (content === undefined) unsafe = true;
      else shown += content;
      return;
    }
    if (tag === "code" && at !== undefined && limit !== undefined) {
      const child = node.children[0];
      if (child?.type !== "text") return;
      const raw = source.slice(at, limit);
      const fence = /^(`{3,}|~{3,})[^\n]*\n/.exec(raw);
      const value = fence ? child.value.replace(/\n$/, "") : child.value;
      const i = raw.indexOf(
        value,
        fence?.[0].length ?? raw.match(/^`+/)?.[0].length
      );
      if (i < 0) unsafe = true;
      else leaf(value, at + i, at + i + value.length);
    } else {
      for (const child of node.children) {
        // Rich strips the line breaks that rehype inserts between cells.
        if (table.has(tag) && child.type === "text" && !child.value.trim())
          continue;
        visit(child);
      }
    }
    const right = shown.length;
    if (start >= right || end <= left || start === end) return;
    if (tag === "td" || tag === "th") {
      if (start < left || end > right) unsafe = true;
    }
    if (!inline.has(tag)) return;
    // Removing all of a styled span also removes its empty delimiters.
    // Fences are structural and their languages must survive an empty edit.
    if (
      deleting &&
      start === left &&
      end === right &&
      !(tag === "code" && /^(?:```|~~~)/.test(source.slice(at, limit)))
    ) {
      from = at;
      to = limit;
    }
    // A selection inside emphasis keeps it. One extending past the whole
    // span consumes both delimiters. Never consume just one delimiter.
    if (start === left && end > right) from = at;
    if (end === right && start < left) to = limit;
    if ((start > left && end > right) || (start < left && end < right))
      unsafe = true;
  }
  for (const child of parse("", source).children) visit(child);
  if (unsafe || shown !== rendered) return;
  if (start === end) {
    const point = preferLeft ? (to ?? from) : (from ?? to);
    if (point !== undefined) return { start: point, end: point };
    return;
  }
  if (from !== undefined && to !== undefined && from < to)
    return { start: from, end: to };
}

export function sourceRange(
  text: Element,
  source: string,
  range: Range,
  deleting = false
) {
  if (!text.contains(range.commonAncestorContainer)) return;
  const before = range.cloneRange();
  before.selectNodeContents(text);
  before.setEnd(range.startContainer, range.startOffset);
  const start = before.toString().length;
  let generated: Iterator<Element> | undefined;
  return markdownRange(
    source,
    text.textContent,
    start,
    start + range.toString().length,
    range.startOffset > 0,
    () => {
      generated ??= text
        .querySelectorAll(
          ".katex-display,.katex:not(.katex-display .katex),.katex-error,.image"
        )
        .values();
      return generated.next().value?.textContent;
    },
    deleting
  );
}
