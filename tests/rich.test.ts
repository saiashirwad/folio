// Effect UI marks its whole API experimental.
// @effect-diagnostics experimentalApiUsage:off
import assert from "node:assert/strict";
import { test } from "node:test";

import { Story } from "@effect/ui/testing";
import { Effect, type Scope } from "effect";
import { toHtml } from "hast-util-to-html";

import { cache } from "../src/client/web/rich/cache.ts";
import { RichEvents } from "../src/client/web/rich/contract.ts";
import {
  imageSource,
  ImageMessage,
  InlineImage,
} from "../src/client/web/rich/image.ts";
import { parse, safeUrl } from "../src/client/web/rich/markdown.ts";
import {
  Playground,
  PlaygroundEvents,
  PlaygroundMessage,
} from "../src/client/web/rich/playground.ts";
import { Rich, RichMessage } from "../src/client/web/rich/rich.ts";

const run = (story: Effect.Effect<void, never, Scope.Scope>) =>
  Effect.runPromise(Effect.scoped(story));

const palette = {
  bg: "#fff",
  side: "#eee",
  ink: "#111",
  dim: "#777",
  line: "#ddd",
  accent: "#14d",
  onAccent: "#fff",
  agent: "#14d",
  you: "#b50",
  bad: "#c00",
  surface: "#fff",
  code: "#fff",
};
const theme = { palette, scheme: "light" as const };

test("the cache drops the least recently used entries past its limit", () => {
  const held = cache<string>(8, (value) => value.length);
  held.set("a", "111");
  held.set("b", "222");
  held.get("a");
  held.set("c", "333");
  assert.equal(held.get("b"), undefined);
  assert.equal(held.get("a"), "111");
  assert.equal(held.get("c"), "333");
  held.set("d", "too long to keep at all");
  assert.equal(held.get("d"), undefined);
});

test("only relative and web addresses survive", () => {
  for (const url of [
    "https://example.org/a",
    "mailto:a@example.org",
    "#note",
    "a/b:c.png",
    "?q=a:b",
  ])
    assert.equal(safeUrl(url), url);
  for (const url of [
    "javascript:alert(1)",
    "JaVaScRiPt:alert(1)",
    "data:text/html,x",
    "file:///etc/passwd",
    "vbscript:x",
  ])
    assert.equal(safeUrl(url), "");
});

test("Markdown keeps raw HTML as text and blanks unsafe addresses", () => {
  const html = toHtml(
    parse(
      "block",
      [
        "<img src=x onerror=alert(1)>",
        "",
        "Inline <script>alert(1)</script> and [a](javascript:alert(1))",
        "![b](data:image/png;base64,AAAA)",
      ].join("\n")
    )
  );
  assert.doesNotMatch(html, /<(?:img src=x|script)/);
  assert.doesNotMatch(html, /javascript:|data:image/);
  assert.match(html, /&#x3C;img src=x onerror=alert\(1\)>/);
});

test("footnotes are scoped to their block and math is trusted markup only", () => {
  const tree = parse("b1", "See[^n].\n\n[^n]: Note.\n\n$x^2$\n\n$$\\frac12$$");
  const html = toHtml(tree);
  assert.match(html, /href="#folio-b1-fn-n"/);
  assert.match(html, /id="folio-b1-fnref-n"/);
  assert.equal(
    parse("b1", "See[^n].\n\n[^n]: Note.\n\n$x^2$\n\n$$\\frac12$$"),
    tree
  );
  const found: string[] = [];
  const visit = (node: (typeof tree.children)[number]) => {
    if (node.type !== "element") return;
    if (node.data?.html)
      found.push(String(node.properties.className) + node.data.html);
    node.children.forEach(visit);
  };
  tree.children.forEach(visit);
  assert.equal(found.length, 2);
  assert.match(found[0], /^katex<span class="katex-mathml"><math/);
  assert.match(found[1], /^katex-display<span class="katex">/);
  assert.doesNotMatch(
    toHtml(parse("b2", String.raw`$\href{javascript:alert(1)}{x}$`)),
    /href=/
  );
});

test("project paths load through the host and remote images wait", () => {
  assert.deepEqual(imageSource("a%20b/50%off.png"), {
    src: "/image?path=a%20b%2F50%25off.png",
  });
  assert.deepEqual(imageSource("https://example.org/a.png"), {
    src: "https://example.org/a.png",
    host: "example.org",
  });
  for (const src of ["", "/etc/passwd", "http://example.org/a.png"])
    assert.equal(imageSource(src), undefined);
});

test("consent and failure belong to one image address", () =>
  run(
    Effect.gen(function* () {
      const src = "https://example.org/a.png";
      const s = yield* Story.make(InlineImage, {
        src,
        alt: "A",
        title: undefined,
      });
      s.send(ImageMessage.ClickedLoad());
      assert.deepEqual(s.model, { allowed: src, failed: "" });
      s.send(ImageMessage.FailedLoad());
      assert.deepEqual(s.model, { allowed: src, failed: src });
    })
  ));

test("a playground reports captured controls and reveals, and resets", () =>
  run(
    Effect.gen(function* () {
      const s = yield* Story.make(Playground, { source: "<b>x</b>", theme });
      s.send(PlaygroundMessage.FailedVisual()).send(
        PlaygroundMessage.ClickedReset()
      );
      assert.equal(s.model.failed, false);
      assert.equal(s.model.revision, 1);
      const values = [["price", "13"]] as const;
      s.send(PlaygroundMessage.CapturedState({ mode: "revise", values }));
      s.emitted(
        PlaygroundEvents.RequestedAsk({
          playground: { mode: "revise", values },
        })
      );
      // A frame reset before it answered asks nothing.
      s.send(
        PlaygroundMessage.CapturedState({ mode: "explain", values: null })
      );
      s.send(
        PlaygroundMessage.CompletedReveal({ target: "b", visible: false })
      );
      s.emitted(
        PlaygroundEvents.RequestedJump({ target: "b", visible: false })
      );
    })
  ));

test("Rich names its block when a playground asks", () =>
  run(
    Effect.gen(function* () {
      const s = yield* Story.make(Rich, {
        id: "b1",
        text: "x",
        class: "text",
        theme,
      });
      const playground = { mode: "explain" as const, values: [] };
      s.send(RichMessage.RequestedAskPlayground({ playground }));
      s.emitted(RichEvents.RequestedAsk({ id: "b1", playground }));
    })
  ));
