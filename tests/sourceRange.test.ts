import assert from "node:assert/strict";
import test from "node:test";

import { markdownRange } from "../src/client/web/sourceRange.ts";

test("a repeated word resolves by rendered position, including headings and hidden URLs", () => {
  const source = "## cat [cat](cat) **cat** cat";
  const shown = "cat cat cat cat";
  for (const [i, at] of [3, 8, 20, 26].entries()) {
    assert.deepEqual(markdownRange(source, shown, 4 * i, 4 * i + 3), {
      start: at,
      end: at + 3,
    });
  }
});

test("caret affinity distinguishes the two sides of a delimiter", () => {
  assert.deepEqual(markdownRange("a**b**c", "abc", 1, 1), { start: 3, end: 3 });
  assert.deepEqual(markdownRange("a**b**c", "abc", 1, 1, true), {
    start: 1,
    end: 1,
  });
  assert.deepEqual(markdownRange("a**b**", "ab", 2, 2), { start: 4, end: 4 });
});

test("selection keeps matching delimiters or removes a complete span", () => {
  const source = "one **two** three";
  const shown = "one two three";
  assert.deepEqual(markdownRange(source, shown, 4, 7), { start: 6, end: 9 });
  assert.deepEqual(markdownRange(source, shown, 4, 9), { start: 4, end: 13 });
  assert.deepEqual(markdownRange(source, shown, 0, 7), { start: 0, end: 11 });
  assert.equal(markdownRange(source, shown, 5, 9), undefined);
  assert.equal(markdownRange(source, shown, 0, 6), undefined);
});

test("code, table cells, escaped and Unicode text keep source coordinates", () => {
  for (const [source, shown, target] of [
    ["see `const x`", "see const x", "const"],
    ["~~~ts\nconst x\n~~~", "const x", "const"],
    ["| A | B |\n|--|--|\n| C | D |", "ABCD", "D"],
    ["a &amp; **🍎** pear", "a & 🍎 pear", "pear"],
    ["a &amp; pear", "a & pear", "pear"],
  ]) {
    const i = shown.indexOf(target);
    const at = source.indexOf(target);
    assert.deepEqual(markdownRange(source, shown, i, i + target.length), {
      start: at,
      end: at + target.length,
    });
  }
});

test("generated text, stale passages and selections across cells fall back to source editing", () => {
  assert.equal(markdownRange("hello", "other", 0, 3), undefined);
  assert.equal(markdownRange("$x$", "xx", 0, 1), undefined);
  assert.equal(markdownRange("| a | b |\n|--|--|", "ab", 0, 2), undefined);
});

test("source selections include entire Markdown escapes and entities", () => {
  const source = "a &amp; b &amp; c \\*";
  const shown = "a & b & c *";
  assert.deepEqual(markdownRange(source, shown, 2, 3), { start: 2, end: 7 });
  assert.deepEqual(markdownRange(source, shown, 4, 5), { start: 8, end: 9 });
  assert.deepEqual(markdownRange(source, shown, 6, 7), { start: 10, end: 15 });
  assert.deepEqual(markdownRange(source, shown, 10, 11), {
    start: 18,
    end: 20,
  });
});

test("generated math glyphs do not shift the following prose", () => {
  const map = (i: number, j: number) =>
    markdownRange("a $x$ b", "a xxx b", i, j, false, () => "xxx");
  assert.deepEqual(map(6, 7), { start: 6, end: 7 });
  assert.equal(map(2, 5), undefined);
});

test("deleting a complete inline span removes its syntax but keeps a surrounding fence", () => {
  for (const source of ["**word**", "`word`", "[word](url)", "***word***"]) {
    assert.deepEqual(
      markdownRange(source, "word", 0, 4, false, undefined, true),
      { start: 0, end: source.length }
    );
  }
  assert.deepEqual(
    markdownRange("~~~ts\nword\n~~~", "word", 0, 4, false, undefined, true),
    { start: 6, end: 10 }
  );
});
