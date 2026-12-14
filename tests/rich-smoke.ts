// Mounts the Effect UI rich renderer in Chromium, under the host's real CSP and
// sandbox. Run after `pnpm build`: the host serves visual.html from dist/.
import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, readFileSync } from "node:fs";
import { extname, join, resolve } from "node:path";

import { build } from "vite";

import { launchBrowser } from "./browser.ts";
import { disposableFolio, tempDir } from "./disposable.ts";

const out = tempDir("folio-rich-");
await build({
  configFile: false,
  logLevel: "error",
  base: "/rich-harness/",
  publicDir: false,
  build: {
    outDir: out,
    emptyOutDir: true,
    manifest: true,
    target: "esnext",
    rollupOptions: { input: resolve("tests/rich-harness.ts") },
  },
});
const manifest: Record<
  string,
  { file: string; css?: string[]; isEntry?: boolean }
> = JSON.parse(readFileSync(join(out, ".vite", "manifest.json"), "utf8"));
const entry = Object.values(manifest).find((chunk) => chunk.isEntry)!;
const css = Object.values(manifest).flatMap((chunk) => chunk.css ?? []);

const browser = await launchBrowser();
const folio = await disposableFolio();
try {
  mkdirSync(join(folio.project, "public"));
  copyFileSync(
    "public/icon-192.png",
    join(folio.project, "public", "icon-192.png")
  );
  const context = await browser.newContext({
    viewport: { width: 900, height: 800 },
    serviceWorkers: "block",
  });
  const page = await context.newPage();
  page.setDefaultTimeout(8500);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  let external = 0;
  await context.route("https://example.org/**", async (route) => {
    external++;
    assert.equal(route.request().headers().referer, undefined);
    await route.fulfill({
      path: "public/icon-192.png",
      contentType: "image/png",
    });
  });
  const policy = (await fetch(folio.origin + "/project")).headers.get(
    "content-security-policy"
  )!;
  const types: Record<string, string> = {
    ".js": "text/javascript",
    ".css": "text/css",
    ".woff2": "font/woff2",
    ".woff": "font/woff",
    ".ttf": "font/ttf",
  };
  await page.route(folio.origin + "/rich-harness/**", async (route) => {
    const name = new URL(route.request().url()).pathname.slice(
      "/rich-harness/".length
    );
    if (!name)
      return route.fulfill({
        headers: { "Content-Security-Policy": policy },
        contentType: "text/html",
        body:
          '<!doctype html><meta charset="utf-8">' +
          css
            .map((f) => `<link rel="stylesheet" href="/rich-harness/${f}">`)
            .join("") +
          `<div id="root"></div><script type="module" src="/rich-harness/${entry.file}"></script>`,
      });
    return route.fulfill({
      body: readFileSync(join(out, name)),
      contentType: types[extname(name)],
    });
  });

  const drive = (detail: Record<string, unknown>) =>
    page.evaluate((patch) => {
      dispatchEvent(new CustomEvent("drive", { detail: patch }));
    }, detail);
  const events = async () =>
    JSON.parse((await page.locator("#events").textContent())!);

  const playground = [
    "~~~html-live",
    '<div id="slope" style="background:var(--bg)"><label>Price <input type="range" min="1" max="20" value="12"></label>',
    "<output></output></div>",
    "<script>",
    'const price=document.querySelector("input"), result=document.querySelector("output");',
    'price.oninput=()=>{result.textContent="Margin "+(price.value-8)}; price.oninput();',
    "</script>",
    "~~~",
  ];
  const text = [
    "## Explore pricing",
    "",
    String.raw`\[ \frac{dL}{de} = 2e = 20 \]`,
    "",
    String.raw`With \(e=d+c\) and $x_1^2$, compare $5 and $10.`,
    "",
    "> \\[x = y\\]",
    "",
    "1. \\[x = 3\\]",
    "",
    "Price estimate[^cost].",
    "",
    "[^cost]: Excludes shipping.",
    "",
    "Literal `$x$`, <b>not bold</b> and [unsafe](javascript:alert(1)) but [safe](https://example.org/doc).",
    "",
    "| Left | Right |",
    "| :--- | ----: |",
    "| a | b |",
    "",
    "- [x] Done",
    "",
    ...playground,
    "",
    "~~~mermaid",
    "graph TD; A-->B",
    "~~~",
    "",
    "~~~js",
    "const answer = 42; // <b>",
    "~~~",
    "",
    "~~~svg",
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 30"><rect width="90" height="20" fill="var(--agent)"/></svg>',
    "~~~",
    "",
    "![Local icon](public/icon-192.png)",
    "",
    "[![Remote chart](https://example.org/chart.png)](https://example.org/doc)",
    "",
    "![Inline data](data:image/png;base64,AAAA)",
  ].join("\n");

  await page.goto(folio.origin + "/rich-harness/");
  await drive({ scheme: "light" });
  await drive({ text });
  const a = page.locator('[data-block="a"] .text');
  await a.locator(".katex-display .mfrac").first().waitFor();

  // Let the playground load and fit first, so later clicks don't race its resize.
  const iframe = a.locator("iframe");
  const frame = page.frameLocator("iframe");
  await iframe.scrollIntoViewIfNeeded();
  await frame.getByText("Margin 4").waitFor();
  await page.waitForFunction(
    () => document.querySelector("iframe")!.style.height !== "320px"
  );

  // Math, including real MathML for readers and passage quoting.
  assert.equal(await a.locator(".katex-display").count(), 3);
  assert.equal(await a.locator(".katex").count(), 5);
  assert.equal(await a.locator(".katex-error").count(), 0);
  await a.locator("blockquote .katex-display").waitFor();
  await a.locator("li .katex-display").waitFor();
  assert.equal(
    await a
      .locator("math")
      .first()
      .evaluate((el) => el.namespaceURI),
    "http://www.w3.org/1998/Math/MathML"
  );
  assert.ok(await a.locator(".katex annotation").first().textContent());
  await page.waitForFunction(() =>
    Array.from(document.fonts).some(
      (font) => font.family.includes("KaTeX") && font.status === "loaded"
    )
  );

  // GFM, footnotes, inert HTML and safe links.
  const anchors = await a
    .locator("[data-footnote-ref], [data-footnote-backref]")
    .evaluateAll((links) =>
      links.map((link) => {
        const anchor = link as HTMLAnchorElement;
        return (
          !!document.getElementById(anchor.hash.slice(1)) && !anchor.target
        );
      })
    );
  assert.deepEqual(anchors, [true, true]);
  assert.equal(
    await a.locator("[data-footnote-ref]").getAttribute("aria-label"),
    "Footnote 1"
  );
  assert.equal(await a.locator(".footnotes h2").count(), 0);
  assert.ok((await a.innerText()).includes("<b>not bold</b>"));
  assert.equal(await a.locator("p b").count(), 0);
  const safe = a.getByRole("link", { name: "safe", exact: true });
  assert.equal(await safe.getAttribute("target"), "_blank");
  assert.equal(await safe.getAttribute("rel"), "noreferrer");
  assert.equal(
    await a
      .getByText("unsafe", { exact: true })
      .evaluate((node) => node.closest("a") === null),
    true
  );
  assert.equal(
    await a
      .locator("td")
      .last()
      .evaluate((el) => getComputedStyle(el).textAlign),
    "right"
  );
  const task = a.locator('input[type="checkbox"]');
  assert.deepEqual(
    [await task.isChecked(), await task.isDisabled()],
    [true, true]
  );

  // Highlighting loads on demand and keeps the source as text.
  await a.locator(".hljs-keyword").waitFor();
  assert.equal(
    await a.locator(".rich pre code").first().textContent(),
    "const answer = 42; // <b>"
  );

  // Diagrams follow the row color and switch to their source.
  const paper = () =>
    page
      .locator('[data-block="a"]')
      .evaluate((el) => getComputedStyle(el).backgroundColor);
  const themed = async () => {
    const expected = "--pele-bg:" + (await paper()) + ";";
    await page.waitForFunction((value) => {
      const img = document.querySelector<HTMLImageElement>("img.mermaid");
      return img?.naturalWidth && decodeURIComponent(img.src).includes(value);
    }, expected);
  };
  await themed();
  const mermaid = a.locator("figure.rich").first();
  await mermaid.getByRole("button", { name: "Source" }).click();
  await mermaid.getByText("graph TD; A-->B").waitFor();
  assert.equal(await mermaid.locator("img").count(), 0);
  await mermaid.getByRole("button", { name: "Diagram" }).click();
  await themed();
  await a.getByRole("img", { name: "SVG illustration" }).waitFor();

  // Images: local loads, remote waits for consent, others never load.
  await page.waitForFunction(
    () =>
      document.querySelector<HTMLImageElement>('img[alt="Local icon"]')
        ?.naturalWidth
  );
  await a.getByText("Inline data (image unavailable)").waitFor();
  assert.equal(external, 0);
  // Chrome routes input to an isolated frame's old position until the scroll
  // is painted, so scroll first.
  const consent = a.getByRole("button", { name: /Load from example[.]org/ });
  await consent.scrollIntoViewIfNeeded();
  await page.evaluate(
    () =>
      new Promise((done) => {
        requestAnimationFrame(() => requestAnimationFrame(done));
      })
  );
  await consent.click();
  await page.waitForFunction(
    () =>
      document.querySelector<HTMLImageElement>('img[alt="Remote chart"]')
        ?.naturalWidth
  );
  assert.equal(external, 1);
  assert.equal(context.pages().length, 1);

  // The playground: opaque, themed, and stateful across updates.
  assert.equal(await iframe.getAttribute("sandbox"), "allow-scripts");
  assert.equal(await iframe.getAttribute("referrerpolicy"), "no-referrer");
  await frame.locator("input").press("ArrowRight");
  await frame.getByText("Margin 5").waitFor();
  const boundary = await frame.locator("output").evaluate(async () => {
    const canRead = (fn: () => unknown) => {
      try {
        fn();
        return true;
      } catch {
        return false;
      }
    };
    return {
      dom: canRead(() => parent.document.title),
      storage: canRead(() => localStorage.length),
      api: await fetch("/project").then(
        () => true,
        () => false
      ),
    };
  });
  assert.deepEqual(boundary, { dom: false, storage: false, api: false });
  // The refused request is all the page has logged so far.
  await page.waitForTimeout(100);
  assert.ok(errors.length);
  for (const message of errors.splice(0))
    assert.match(message, /\/project.*Content Security Policy/s);
  const matches = async (scheme: string) => {
    const expected = await paper();
    await frame.locator("#slope").evaluate(async (el, color) => {
      for (
        let i = 0;
        i < 60 && getComputedStyle(el).backgroundColor !== color;
        i++
      )
        await new Promise((done) => {
          requestAnimationFrame(done);
        });
    }, expected);
    assert.equal(
      await frame
        .locator("#slope")
        .evaluate((el) => getComputedStyle(el).backgroundColor),
      expected
    );
    assert.equal(
      await frame
        .locator("body")
        .evaluate((el) => getComputedStyle(el).colorScheme),
      scheme
    );
    assert.equal(await frame.locator("output").textContent(), "Margin 5");
  };
  await matches("light");
  const node = await iframe.elementHandle();
  await drive({ scheme: "dark" });
  await matches("dark");
  await themed();
  await drive({ selected: true });
  await matches("dark");
  await themed();
  await drive({ text: "A new first paragraph.\n\n" + text });
  await a.getByText("A new first paragraph.").waitFor();
  assert.ok(await node!.evaluate((el) => el.isConnected));
  await matches("dark");

  // Actions leave as events.
  await a.getByRole("button", { name: "Ask about this state" }).click();
  await page.waitForFunction(() =>
    document.getElementById("events")!.textContent!.includes("explain")
  );
  await a.getByRole("button", { name: "Revise" }).click();
  await page.waitForFunction(() =>
    document.getElementById("events")!.textContent!.includes("revise")
  );
  const [explain, revise] = await events();
  assert.equal(explain._tag, "RequestedAsk");
  assert.equal(explain.id, "a");
  assert.equal(explain.playground.mode, "explain");
  assert.ok(
    explain.playground.values.some(
      ([, value]: [string, string]) => value === "13"
    )
  );
  assert.equal(revise.playground.mode, "revise");
  const choice = a.getByLabel("Open revision");
  await choice.selectOption("gone");
  await page.waitForFunction(() =>
    document.getElementById("events")!.textContent!.includes('"gone"')
  );
  assert.equal(await choice.inputValue(), "");
  await a.getByRole("button", { name: "← Previous" }).click();
  await page.waitForFunction(() =>
    document.getElementById("events")!.textContent!.includes('"b"')
  );
  assert.deepEqual((await events()).slice(2), [
    { _tag: "RequestedJump", target: "gone", visible: false },
    { _tag: "RequestedJump", target: "b", visible: true },
  ]);
  assert.ok(await page.evaluate(() => scrollY > 0));
  const heading = page.getByRole("heading", { level: 1 });
  assert.equal(await heading.getAttribute("class"), "text");

  // Reset starts the visual over.
  await a.getByRole("button", { name: "Reset" }).click();
  await frame.getByText("Margin 4").waitFor();
  assert.equal(await a.locator("iframe").count(), 1);

  // Failures keep the source and the rest of the block usable.
  assert.equal(errors.length, 0);
  await drive({
    text: [
      "~~~html-live",
      '<script>throw Error("bad visual")</script>',
      "~~~",
      "",
      "~~~svg",
      "<svg>",
      "~~~",
      "",
      "~~~mermaid",
      "not a diagram",
      "~~~",
      "",
      "![Broken image](missing.png)",
      "",
      "$\\frac{$ stays readable.",
    ].join("\n"),
  });
  await a.getByText(/This visual reported an error/).waitFor();
  await a
    .getByText(/Couldn’t draw this diagram/)
    .nth(1)
    .waitFor();
  await a.getByText("Broken image (image unavailable)").waitFor();
  await a.getByText("not a diagram").waitFor();
  await a.locator(".katex-error").waitFor();
  // Markup a mount inserted never survives into the view that replaces it.
  const broken = a.locator("figure.rich").nth(1);
  await broken.getByRole("button", { name: "Source" }).click();
  await broken.locator("code").getByText("not a diagram").waitFor();
  await broken.getByRole("button", { name: "Diagram" }).click();
  await broken.getByText(/Couldn’t draw this diagram/).waitFor();
  assert.equal(await broken.locator("code").textContent(), "not a diagram");
  await drive({ text: "Edit $a^2$ here.\n\n```js\nlet a = 1\n```" });
  await a.locator(".hljs-keyword").waitFor();
  await drive({ text: "Edit $b^2$ here.\n\n```js\nlet b = 2\n```" });
  await a.locator("code").getByText("let b = 2").waitFor();
  assert.equal(await a.locator(".katex").count(), 1);
  assert.equal(await a.locator(".katex annotation").textContent(), "b^2");
  assert.ok(errors.some((message) => message.includes("bad visual")));
  assert.deepEqual(
    errors.filter(
      (message) =>
        !message.includes("bad visual") &&
        !message.includes("Failed to load resource")
    ),
    []
  );
  console.log(
    "Rich: math, GFM, footnotes, inert HTML, highlighting, Pele, SVG, image consent, sandbox, themes, state, actions, reset and failures passed"
  );
} finally {
  await browser.close();
  await folio.close();
}
