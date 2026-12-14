import assert from "node:assert/strict";
import { copyFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";

import { chromium } from "playwright";

import { disposableFolio } from "./disposable.ts";

const browser = await chromium.launch({ executablePath: process.env.CHROME });
const folio = await disposableFolio();
try {
  mkdirSync(join(folio.project, "public"));
  copyFileSync(
    "public/icon-192.png",
    join(folio.project, "public", "icon-192.png")
  );
  const page = await browser.newPage({
    viewport: { width: 1100, height: 880 },
    serviceWorkers: "block",
  });
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.setDefaultTimeout(8500);
  let external = 0;
  await page.route("https://example.org/chart.png", async (route) => {
    external++;
    assert.equal(route.request().headers().referer, undefined);
    await route.fulfill({
      path: "public/icon-192.png",
      contentType: "image/png",
    });
  });
  const text = [
    "## Explore pricing",
    "",
    String.raw`\[ L = e^2 \]`,
    "",
    String.raw`\[ \frac{dL}{de} = 2e = 20 \]`,
    "",
    String.raw`With \(e=d+c\) and $x_1^2$, compare $5 and $10.`,
    "",
    "[ e = d + c ]",
    "",
    String.raw`\[
\frac{dL}{da}
=
\frac{dL}{de}\times\frac{de}{dd}\times\frac{dd}{da}
\]`,
    "",
    "> \\[x = y\\]",
    "",
    "1. \\[x = 3\\]",
    "",
    "Price estimate[^cost].",
    "",
    "Second estimate[^cost].",
    "",
    "[^cost]: Excludes shipping.",
    "",
    "Literal `$x$` and [brackets].",
    "",
    "$$" + "a+b+".repeat(32) + "c$$",
    "",
    "",
    "~~~html-live",
    '<div id="slope" style="max-width:520px;margin:auto;background:var(--bg)"><label>Price <input type="range" min="1" max="20" value="12"></label>',
    "<style>output { background:var(--surface); color:var(--ink); }</style>",
    "<style>#slope input {accent-color:#108876} #slope button {background:#10685c;color:white}</style>",
    '<button class="primary">Apply</button><button>Cancel</button><svg><circle fill="#10685c" r="3"/></svg><output class="metric"></output></div>',
    "<script>",
    'const price=document.querySelector("input"), result=document.querySelector("output");',
    'price.oninput=()=>{result.textContent="Margin "+(price.value-8)}; price.oninput();',
    "</script>",
    "~~~",
    "",
    "~~~mermaid",
    "graph TD; A-->B",
    "~~~",
    "",
    "~~~html",
    "<button>Example only</button>",
    "~~~",
    "",
    "~~~svg",
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 30"><rect x="1" y="1" width="90" height="20" fill="green"/></svg>',
    "~~~",
    "",
    "![Local icon](public/icon-192.png)",
    "",
    "![Remote chart](https://example.org/chart.png)",
  ].join("\n");
  await page.goto(folio.origin);
  await page.locator(".bar .new").click();
  await page.locator(".composer textarea").fill("Show a pricing calculator.");
  await page.locator(".composer textarea").press("Enter");
  const first = await folio.agent();
  assert.equal(first.cli, "codex");
  first.reply(text);
  await page.locator(".katex-display .mfrac").first().waitFor();
  assert.equal(await page.locator(".katex-display").count(), 7);
  assert.equal(await page.locator(".katex").count(), 9);
  assert.equal(await page.locator(".katex-error").count(), 0);
  await page.locator("blockquote .katex-display").waitFor();
  await page.locator("li[data-list] .katex-display").waitFor();
  assert.equal(await page.locator(".katex-display .mfrac").count(), 5);
  assert.equal(await page.locator(".footnotes").count(), 2);
  const references = await page
    .locator("[data-footnote-ref], [data-footnote-backref]")
    .evaluateAll((links) =>
      links.map((link) => {
        const anchor = link as HTMLAnchorElement;
        const target = document.getElementById(anchor.hash.slice(1));
        return (
          !!target &&
          anchor.closest(".row") === target.closest(".row") &&
          !anchor.target
        );
      })
    );
  assert.deepEqual(references, [true, true, true, true]);
  await page.getByText(/compare \$5 and \$10/).waitFor();
  await page.locator("code").filter({ hasText: "$x$" }).waitFor();
  await page.evaluate(() => document.fonts.ready);
  assert.ok(
    await page.evaluate(() =>
      Array.from(document.fonts).some(
        (font) => font.family.includes("KaTeX") && font.status === "loaded"
      )
    )
  );
  const formula = page
    .locator(".katex-display")
    .filter({ hasText: "dL}{da}" })
    .first();
  await formula.scrollIntoViewIfNeeded();
  await formula
    .locator(".mfrac")
    .first()
    .evaluate((el) => getSelection()!.selectAllChildren(el));
  await page.locator(".pick [data-action=ask-quote]").click();
  assert.equal(
    await page.locator(".composer .quote").textContent(),
    await formula.locator("annotation").textContent()
  );
  await page.locator(".composer textarea").press("Escape");
  const frame = page.frameLocator("iframe");
  await frame.locator("output").waitFor();
  assert.equal(await page.locator("iframe").count(), 1);
  assert.equal(await frame.locator("output").innerText(), "Margin 4");
  await frame.locator("input").press("ArrowRight");
  assert.equal(await frame.locator("output").innerText(), "Margin 5");
  const settings = page.getByRole("dialog", { name: "Settings" });
  await page.locator(".settings-open").click();
  const click = async (name: string) =>
    settings.getByRole("button", { name, exact: true }).click();
  const checkTheme = async (scheme: string) => {
    const bg = await page
      .locator("iframe")
      .evaluate((el) => getComputedStyle(el.closest(".row")!).backgroundColor);
    const root = frame.locator("body");
    await frame.locator("#slope").evaluate(async (el, expected) => {
      for (
        let i = 0;
        i < 60 && getComputedStyle(el).backgroundColor !== expected;
        i++
      ) {
        await new Promise((resolve) => {
          requestAnimationFrame(resolve);
        });
      }
    }, bg);
    assert.equal(
      await frame
        .locator("#slope")
        .evaluate((el) => getComputedStyle(el).backgroundColor),
      bg
    );
    assert.equal(
      await root.evaluate((el) => getComputedStyle(el).colorScheme),
      scheme
    );
    assert.equal(
      await frame
        .locator("output")
        .evaluate((el) => getComputedStyle(el).backgroundColor),
      bg
    );
    const colors = await frame.locator("#slope").evaluate((el) => {
      const style = (selector: string) =>
        getComputedStyle(el.querySelector(selector)!);
      return [
        style("input").accentColor,
        style(".primary").backgroundColor,
        style(".primary").color,
        style("button:last-of-type").color,
        style("circle").fill,
      ];
    });
    const expected = await page.evaluate(() => {
      const probe = document.createElement("span");
      document.body.append(probe);
      const values = ["--accent", "--accent", "--onAccent", "--ink"].map(
        (name) => {
          probe.style.color = "var(" + name + ")";
          return getComputedStyle(probe).color;
        }
      );
      probe.remove();
      return values;
    });
    assert.deepEqual(colors, [...expected, "rgb(16, 104, 92)"]);
    assert.equal(await frame.locator("output").innerText(), "Margin 5");
    await page.waitForFunction(() => {
      const img = document.querySelector<HTMLImageElement>("img.mermaid");
      return (
        img &&
        decodeURIComponent(img.src).includes(
          "--pele-bg:" +
            getComputedStyle(img.closest(".row")!).backgroundColor +
            ";"
        )
      );
    });
    assert.equal(
      await page
        .locator(".drawing")
        .first()
        .evaluate((el) => getComputedStyle(el).borderTopWidth),
      "0px"
    );
  };
  for (const mode of ["Light", "Dark"]) {
    await click(mode);
    for (const name of [
      "T3 Code",
      "T3 Chat",
      "Grove",
      "Ocean",
      "Ember",
      "Iris",
    ]) {
      await click(name);
      await checkTheme(mode.toLowerCase());
    }
  }
  await click("Grove");
  await click("System");
  await page.emulateMedia({ colorScheme: "light" });
  await settings.getByText("Light theme").waitFor();
  await checkTheme("light");
  await page.emulateMedia({ colorScheme: "dark" });
  await settings.getByText("Dark theme").waitFor();
  await checkTheme("dark");
  await click("Reading");
  assert.equal(await settings.getByLabel("Tint reply branches").count(), 0);
  await settings.getByLabel("Text size").selectOption("18");
  await settings.getByLabel("Page width").selectOption("700");
  await settings.getByLabel("Wrap code lines").check();
  await click("Agents");
  await settings.getByLabel("Provider").selectOption("go");
  await settings.getByLabel("Model", { exact: true }).fill("example-model");
  await page.keyboard.press("Escape");
  await settings.waitFor({ state: "hidden" });
  assert.equal(
    await frame
      .locator("output")
      .evaluate((el) => getComputedStyle(el).display),
    "grid"
  );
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
  const live = page.locator("figure").filter({ has: page.locator("iframe") });
  await live.getByRole("button", { name: "Reset" }).click();
  await frame.getByText("Margin 4").waitFor();
  assert.equal(await live.locator("figcaption,pre").count(), 0);
  assert.equal(
    await live.getByRole("button", { name: /Source|Copy/ }).count(),
    0
  );
  assert.equal(
    await live.evaluate((el) => getComputedStyle(el).borderTopWidth),
    "0px"
  );
  assert.equal(
    await frame.locator("body").evaluate((el) => getComputedStyle(el).padding),
    "0px"
  );
  assert.equal(await page.locator("iframe").count(), 1);
  assert.equal(
    await page.getByRole("button", { name: "Example only" }).count(),
    0
  );
  await page.waitForFunction(
    () =>
      document.querySelector<HTMLImageElement>('img[src^="data:image/svg+xml"]')
        ?.naturalWidth
  );
  await page.waitForFunction(
    () =>
      document.querySelector<HTMLImageElement>('img[alt="Local icon"]')
        ?.naturalWidth
  );
  assert.equal(external, 0);
  await page.getByRole("button", { name: /Load from example[.]org/ }).click();
  await page.waitForFunction(
    () =>
      document.querySelector<HTMLImageElement>('img[alt="Remote chart"]')
        ?.naturalWidth
  );
  assert.equal(external, 1);
  await page.reload();
  await frame.getByText("Margin 4").waitFor();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForFunction(
    () => document.documentElement.scrollWidth <= innerWidth
  );
  await page.getByRole("button", { name: "Toggle outlines" }).click();
  await page.locator(".settings-open").click();
  assert.equal(
    await settings
      .getByRole("button", { name: "Grove", exact: true })
      .getAttribute("aria-pressed"),
    "true"
  );
  assert.equal(
    await settings.evaluate((el) => el.scrollWidth <= el.clientWidth),
    true
  );
  await click("Reading");
  assert.equal(await settings.getByLabel("Text size").inputValue(), "18");
  assert.equal(await settings.getByLabel("Page width").inputValue(), "700");
  assert.ok(await settings.getByLabel("Wrap code lines").isChecked());
  await click("Agents");
  assert.equal(
    await settings.getByLabel("Model", { exact: true }).inputValue(),
    "example-model"
  );
  await click("Close settings");
  await page.locator(".scrim").click({ position: { x: 370, y: 400 } });
  assert.deepEqual(errors, []);
  // A broken answer should leave its source and the rest of the outline usable.
  await page.locator(".bar .new").click();
  await page.locator(".composer textarea").fill("Test rendering errors");
  await page.locator(".composer textarea").press("Enter");
  // Settings selected OpenCode Go above.
  const second = await folio.agent();
  assert.equal(second.cli, "opencode");
  second.reply(
    [
      "~~~html-live",
      '<script>throw Error("bad visual")</script>',
      "~~~",
      "",
      "~~~svg",
      "<svg>",
      "~~~",
      "",
      "![Broken image](missing.png)",
    ].join("\n")
  );
  await page.getByText(/This visual reported an error/).waitFor();
  await page.getByText(/Couldn’t draw this diagram/).waitFor();
  await page
    .getByText("Broken image (image unavailable)", { exact: true })
    .waitFor();
  assert.equal(await live.locator("pre").count(), 0);
  await live.getByRole("button", { name: "Revise" }).click();
  await page.getByLabel("Revise playground").waitFor();
  assert.deepEqual(errors, ["bad visual"]);
  console.log(
    "Visuals: 12 theme variants, settings, Pele, interactive HTML, sandbox, inline layout, reset, SVG, local and opt-in external images, reload and phone width passed"
  );
} finally {
  await browser.close();
  await folio.close();
}
