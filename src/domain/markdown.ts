import { Result, Schema } from "effect";
import type { Heading, Nodes, RootContent } from "mdast";
import gfm from "remark-gfm";
import math from "remark-math";
import remarkParse from "remark-parse";
import { unified } from "unified";

import { revise } from "./history.ts";
import { mathMarkdown } from "./math.ts";
import {
  branchEditable,
  insert,
  visible,
  type Block,
  type Tree,
} from "./tree.ts";

export const markdownPlugins = [gfm, math];
const markdownParser = unified().use(remarkParse).use(markdownPlugins);
export function prepareMarkdown(markdown: string) {
  return mathMarkdown(markdown.replace(/\r\n?/g, "\n"));
}
function each(node: Nodes, visit: (node: Nodes) => void) {
  visit(node);
  if ("children" in node) for (const child of node.children) each(child, visit);
}

// Pick a delimiter longer than any backticks inside generated HTML or example code.
export function fencedCode(info: string, source: string) {
  let length = 3;
  for (const run of source.matchAll(/`+/g))
    length = Math.max(length, run[0].length + 1);
  const fence = "`".repeat(length);
  return fence + info + "\n" + source + "\n" + fence;
}

// Markdown where Enter and Tab belong to the text: a fence, display math or a
// table on any line, including inside a quote or list item.
export const isStructured = (markdown: string) =>
  /^(?:[ \t]*(?:>|[-+*]|\d+[.)]))*[ \t]*(?:```|~~~|\$\$|\\\[|\|)|\n\s*\|? *:?-+:? *\|/m.test(
    markdown
  );

// Markdown leaves "%" alone before any two letters or digits, so decode only
// real escapes and keep a literal one, as in "50%off.png".
export const imagePath = (src: string) =>
  src.replace(/(?:%[0-9a-f]{2})+/gi, (escapes) => {
    try {
      return decodeURIComponent(escapes);
    } catch {
      return escapes;
    }
  });

// The inline content of a heading, without ATX or setext markers.
function headingText(markdown: string, { children }: Heading) {
  if (!children.length) return "";
  return markdown
    .slice(
      children[0].position!.start.offset,
      children.at(-1)!.position!.end.offset
    )
    .replace(/\s*\n\s*/g, " ");
}
const isDefinition = (node: RootContent) =>
  node.type === "definition" || node.type === "footnoteDefinition";

// A block is a section heading only when that heading is all it shows.
function singleHeading(markdown: string) {
  markdown = prepareMarkdown(markdown);
  const nodes = markdownParser.parse(markdown).children;
  const [head, second] = nodes.filter((node) => !isDefinition(node));
  if (head?.type !== "heading" || second || !head.children.length) return;
  const definitions = nodes
    .filter(isDefinition)
    .map((node) =>
      markdown.slice(node.position!.start.offset, node.position!.end.offset)
    );
  return {
    heading: head.depth,
    text: [headingText(markdown, head), ...definitions].join("\n\n"),
  };
}

export const editorText = (block: Pick<Block, "text" | "title" | "heading">) =>
  block.title ??
  (block.heading ? "#".repeat(block.heading) + " " : "") + block.text;

// Parse new Markdown for a block. Text without heading markers keeps `level`,
// the block's current one, only while the whole block still reads as that heading.
export function blockText(markdown: string, level?: number) {
  const own = singleHeading(markdown);
  const heading =
    own?.heading ??
    (level && singleHeading("#".repeat(level) + " " + markdown)
      ? level
      : undefined);
  return { text: own?.text ?? markdown, heading };
}

const decodeBranch = Schema.decodeUnknownResult(
  Schema.fromJsonString(
    Schema.Array(Schema.Struct({ index: Schema.Int, markdown: Schema.String }))
  )
);

// Indexes follow prompt order, including read-only rows. Validate the entire
// result before changing any row so a malformed reply cannot partly apply.
function rewriteBranch(
  tree: Tree,
  id: string,
  answer: string,
  generation: Block["generation"]
) {
  const parsed = decodeBranch(
    answer.replace(/^`{3}(?:json)?\s*([\s\S]*?)\s*`{3}$/i, "$1")
  );
  if (!generation || Result.isFailure(parsed)) return false;
  const selection = tree.blocks[id].rewrite?.selection;
  const ids = selection?.map((row) => row.id) ?? visible(tree, id, true);
  const changes = new Map<Block, string>();
  for (const { index, markdown } of parsed.success) {
    if (index < 0 || index >= ids.length) return false;
    const row = tree.blocks[ids[index]];
    if (!branchEditable(row, id) || !markdown.trim() || changes.has(row))
      return false;
    changes.set(row, markdown.trim());
  }
  let changed = false;
  for (const [row, markdown] of changes) {
    if (
      revise(row, {
        ...blockText(markdown, row.heading),
        title: row.title,
        author: "agent",
        generation,
      })
    )
      changed = true;
  }
  if (changed) {
    tree.blocks[id].branchUndo = generation.runId;
    tree.blocks[id].undoRows = selection ? ids : undefined;
  }
  return true;
}

// The opening prompt stays intact for follow-ups, search and retries.
export function finishAnswer(
  tree: Tree,
  id: string,
  answer: string,
  runId: string,
  generation?: Block["generation"]
) {
  const block = tree.blocks[id];
  const stale = block.staleRun === runId;
  delete block.staleRun;
  const edit = block.rewrite;
  if (edit) {
    const { source, start, end, passage, mode } = edit;
    const replacement = answer.trim();
    if (
      !replacement ||
      stale ||
      source !== block.text ||
      start < 0 ||
      end <= start ||
      end > source.length
    ) {
      block.state = "error";
      block.error = replacement
        ? (stale ? "Branch" : "Block") + " changed. Dismiss and select again."
        : "Empty replacement.";
      return;
    }
    if (
      edit.selection?.some((row) => {
        const current = tree.blocks[row.id];
        return (
          !current ||
          current.text !== row.text ||
          current.heading !== row.heading
        );
      })
    ) {
      block.state = "error";
      block.error = "Selection changed. Dismiss and select again.";
      return;
    }
    if ((edit.branch || edit.selection) && mode === "rewrite" && !passage) {
      if (!rewriteBranch(tree, id, replacement, generation)) {
        block.state = "error";
        block.error =
          "Invalid branch rewrite. No blocks were changed. Retry or dismiss.";
        return;
      }
      delete block.rewrite;
      return;
    }
    delete block.rewrite;
    if (mode === "summarize" && !passage && block.children.length) {
      block.summary = replacement;
      block.collapsed = true;
      return;
    }
    const previous = { text: source, heading: block.heading };
    // A summary of a whole block is prose, not the old title.
    if (
      revise(block, {
        ...blockText(
          source.slice(0, start) + replacement + source.slice(end),
          passage || mode === "rewrite" ? block.heading : undefined
        ),
        title: block.title,
        author: "agent",
        generation,
      })
    ) {
      block.previous = previous;
      delete block.branchUndo;
      delete block.undoRows;
    }
    delete block.summary;
    return;
  }
  if (block.kind === "root") {
    const title = /^Folio title:[ \t]*([^\r\n]{1,100})\r?\n+/i.exec(
      answer.trimStart()
    );
    if (
      title &&
      title[1].trim() &&
      answer.trimStart().slice(title[0].length).trim()
    ) {
      if (!block.title) {
        block.title = title[1].trim();
        block.author = "agent";
        block.generation = generation;
      }
      answer = answer.trimStart().slice(title[0].length);
    }
  }
  importAnswer(tree, id, answer, generation);
}

// Split at Markdown block boundaries. Soft-wrapped paragraphs, tables and code stay intact.
// Blocks render and move alone, so each block's text has to parse without its neighbors.
export function importAnswer(
  tree: Tree,
  parent: string,
  markdown: string,
  generation?: Block["generation"]
) {
  markdown = prepareMarkdown(markdown);
  const root = markdownParser.parse(markdown);
  const headings: { level: number; id: string }[] = [];
  function source(node: RootContent) {
    if (node.type === "code")
      return fencedCode(
        [node.lang, node.meta].filter(Boolean).join(" "),
        node.value
      );
    const { start, end } = node.position!;
    // Later lines of a nested block keep the list's indentation, which turns a table or quote into plain text.
    return markdown
      .slice(start.offset, end.offset)
      .replace(
        new RegExp("\\n[ \\t]{0," + (start.column - 1) + "}", "g"),
        "\n"
      );
  }
  // Blocks render independently, so carry each referenced definition with
  // its block, including links inside a footnote. First definition wins.
  const definitions = new Map<string, RootContent>();
  const notes = new Map<string, RootContent>();
  each(root, (node) => {
    if (node.type === "definition" && !definitions.has(node.identifier))
      definitions.set(node.identifier, node);
    if (node.type === "footnoteDefinition" && !notes.has(node.identifier))
      notes.set(node.identifier, node);
  });
  function answer(owner: string, text: string) {
    const b = insert(tree, "answer", text, owner);
    if (generation) {
      b.author = "agent";
      b.generation = generation;
    }
    return b;
  }
  function add(node: RootContent, owner: string, text = source(node)) {
    const used = new Set<RootContent>();
    function collect(child: Nodes) {
      if (
        child.type === "footnoteReference" ||
        child.type === "linkReference" ||
        child.type === "imageReference"
      ) {
        const map = child.type === "footnoteReference" ? notes : definitions;
        const definition = map.get(child.identifier);
        if (definition) used.add(definition);
      }
    }
    each(node, collect);
    for (const definition of used) each(definition, collect);
    return answer(
      owner,
      used.size ? text + "\n\n" + [...used].map(source).join("\n\n") : text
    );
  }
  function append(node: RootContent, owner: string) {
    if (isDefinition(node)) return;
    if (node.type === "list") {
      node.children.forEach((item, i) => {
        const [first, ...rest] = item.children.filter(
          (child) => !isDefinition(child)
        );
        const b = first ? add(first, owner) : answer(owner, "");
        b.marker = node.ordered ? String((node.start ?? 1) + i) + "." : "•";
        if (item.checked != null)
          b.text = (item.checked ? "☑ " : "☐ ") + b.text;
        for (const child of rest) append(child, b.id);
      });
      return;
    }
    add(node, owner);
  }
  for (const node of root.children) {
    if (node.type === "heading") {
      while (headings.length && headings.at(-1)!.level >= node.depth)
        headings.pop();
      const b = add(
        node,
        headings.at(-1)?.id || parent,
        headingText(markdown, node)
      );
      b.heading = node.depth;
      headings.push({ level: node.depth, id: b.id });
    } else append(node, headings.at(-1)?.id || parent);
  }
}
