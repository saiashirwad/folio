import assert from "node:assert/strict";
import { test } from "node:test";

import { HtmlLocator, HtmlPlay } from "@effect/ui/html/testing";
import { Locator, Story, TestHost } from "@effect/ui/testing";
import { Effect, type Scope } from "effect";
import { toHtml } from "hast-util-to-html";

import { themes } from "../src/client/web/chrome/themes.ts";
import { cache } from "../src/client/web/rich/cache.ts";
import { RichEvents } from "../src/client/web/rich/contract.ts";
import { Highlight, ObservePaper } from "../src/client/web/rich/dom.ts";
import { imageSource } from "../src/client/web/rich/image.ts";
import { parse, safeUrl } from "../src/client/web/rich/markdown.ts";
import {
  Playground,
  PlaygroundEvents,
  PlaygroundMessage,
} from "../src/client/web/rich/playground.ts";
import { Rich, RichMessage } from "../src/client/web/rich/rich.ts";

const run = <E>(
  story: Effect.Effect<void, E, Scope.Scope | TestHost.TestHost>
) =>
  story.pipe(
    Effect.scoped,
    Effect.provide(TestHost.layer()),
    Effect.runPromise
  );

const theme = { palette: themes["T3 Code"].light, scheme: "light" as const };
const render = (text: string) =>
  HtmlPlay.make(Rich, {
    id: "block",
    class: "text",
    text,
    theme,
  });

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
  assert.equal(held.get("c"), "333");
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

test("Markdown keeps raw HTML as text and removes unsafe destinations", () => {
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
  assert.doesNotMatch(html, /javascript:|data:image|href=/);
  assert.match(html, /<a>a<\/a>/);
  assert.match(html, /&#x3C;img src=x onerror=alert\(1\)>/);
});

test("only footnotes need separate cached trees per block", () => {
  assert.equal(parse("a", "Hello **world**"), parse("b", "Hello **world**"));
  const text = "See[^ref].\n\n[^ref]: Note";
  for (const id of ["a", "b"])
    assert.ok(toHtml(parse(id, text)).includes(`href="#folio-${id}-fn-ref"`));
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

test("linked remote images require consent and report a failed load", () =>
  run(
    Effect.gen(function* () {
      const play = yield* render(
        "[![Remote](https://example.org/a.png)](https://example.org/doc)"
      );
      const img = Locator.tag("img");
      yield* play.expect(img).toBeAbsent();
      yield* play.click(
        HtmlLocator.role("button", { name: /Load from example.org/ })
      );
      yield* play.expect(img).toHaveAttributes({
        src: "https://example.org/a.png",
        referrerpolicy: "no-referrer",
        alt: "Remote",
      });
      yield* play.fire(img, "error");
      yield* play.expect(img).toBeAbsent();
      yield* play
        .expect(Locator.className("image"))
        .toHaveText("Remote (image unavailable)");
    })
  ));

test("Rich renders inert HTML, scoped footnotes, GFM and safe links", () =>
  run(
    Effect.gen(function* () {
      const play = yield* render(
        [
          "Estimate[^cost].",
          "[^cost]: Excludes shipping.",
          "Literal <b>not bold</b> and [unsafe](javascript:alert(1)) but [safe](https://example.org/doc).",
          "| Left | Right |\n| :--- | ----: |\n| a | b |",
          "- [x] Done",
        ].join("\n\n")
      );
      yield* play
        .expect(Locator.className("text"))
        .toHaveText(/<b>not bold<\/b>/);
      yield* play.expect(Locator.tag("b")).toBeAbsent();
      yield* play
        .expect(HtmlLocator.role("link", { name: "unsafe" }))
        .toBeAbsent();
      yield* play
        .expect(HtmlLocator.role("link", { name: "safe" }))
        .toHaveAttributes({
          href: "https://example.org/doc",
          target: "_blank",
          rel: "noreferrer",
        });
      yield* play.expect(Locator.attr("data-footnote-ref")).toHaveAttributes({
        href: "#folio-block-fn-cost",
        "aria-label": "Footnote 1",
        target: false,
      });
      yield* play.expect(Locator.tag("h2")).toBeAbsent();
      yield* play
        .expect(Locator.attr("style", "text-align:right"))
        .toHaveCount(2);
      const task = play.expect(HtmlLocator.role("checkbox"));
      yield* task.toBeChecked();
      yield* task.toBeDisabled();
    })
  ));

test("SVG source toggles between the original fence and an isolated image", () =>
  run(
    Effect.gen(function* () {
      const source = '<svg xmlns="http://www.w3.org/2000/svg"/>';
      const play = yield* render("~~~svg\n" + source + "\n~~~");
      yield* play.mounted(ObservePaper, theme.palette.bg);
      const img = Locator.tag("img");
      yield* play.expect(img).toHaveAttribute("src", /^data:image\/svg/);
      yield* play.click("Source");
      yield* play.expect(img).toBeAbsent();
      yield* play.expectMount(Highlight({ language: "svg", source }));
      yield* play.click("Preview");
      yield* play.expect(img).toHaveAttribute("alt", "SVG illustration");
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
