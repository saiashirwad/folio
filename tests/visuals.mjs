import assert from "node:assert/strict";
import { chromium } from "playwright";
const browser = await chromium.launch({ executablePath: process.env.CHROME });
try {
  const page = await browser.newPage({
    viewport: { width: 1100, height: 880 },
  });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.setDefaultTimeout(3500);
  await page.route("**/workspace*", (route) => route.fulfill({ status: 204 }));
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
    "~~~html-live",
    '<label>Price <input type="range" min="1" max="20" value="12"></label>',
    "<output></output>",
    "<script>",
    'const price=document.querySelector("input"), result=document.querySelector("output");',
    'price.oninput=()=>{result.textContent="Margin "+(price.value-8)}; price.oninput();',
    "</script>",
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
  await page.route("**/ask", (route) => route.fulfill({ json: { text } }));
  await page.goto("http://127.0.0.1:4317");
  await page.locator(".bar .new").click();
  await page.locator(".composer textarea").fill("Show a pricing calculator.");
  await page.locator(".composer textarea").press("Enter");
  const frame = page.frameLocator("iframe");
  await frame.locator("output").waitFor();
  assert.equal(await page.locator("iframe").count(), 1);
  assert.equal(await frame.locator("output").innerText(), "Margin 4");
  await frame.locator("input").press("ArrowRight");
  assert.equal(await frame.locator("output").innerText(), "Margin 5");
  const boundary = await frame.locator("output").evaluate(async (el) => {
    const canRead = (fn) => {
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
        () => false,
      ),
    };
  });
  assert.deepEqual(boundary, { dom: false, storage: false, api: false });
  const live = page.locator("figure").filter({ has: page.locator("iframe") });
  await live.getByRole("button", { name: "Reset" }).click();
  await frame.getByText("Margin 4").waitFor();
  await live.getByRole("button", { name: "Source" }).click();
  await page.getByText("const price=", { exact: false }).first().waitFor();
  await page
    .getByRole("button", { name: "Preview", exact: true })
    .first()
    .click();
  await frame.getByText("Margin 4").waitFor();
  assert.equal(await page.locator("iframe").count(), 1);
  assert.equal(
    await page.getByRole("button", { name: "Example only" }).count(),
    0,
  );
  await page.waitForFunction(
    () =>
      document.querySelector('img[src^="data:image/svg+xml"]')?.naturalWidth >
      0,
  );
  await page.waitForFunction(
    () => document.querySelector('img[alt="Local icon"]')?.naturalWidth > 0,
  );
  assert.equal(external, 0);
  await page.getByRole("button", { name: /Load from example[.]org/ }).click();
  await page.waitForFunction(
    () => document.querySelector('img[alt="Remote chart"]')?.naturalWidth > 0,
  );
  assert.equal(external, 1);
  await page.reload();
  await frame.getByText("Margin 4").waitFor();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForFunction(
    () => document.documentElement.scrollWidth <= innerWidth,
  );
  assert.deepEqual(errors, []);
  // A broken answer should leave its source and the rest of the outline usable.
  await page.route("**/ask", (route) =>
    route.fulfill({
      json: {
        text: [
          "~~~html-live",
          '<script>throw Error("bad visual")</script>',
          "~~~",
          "",
          "~~~svg",
          "<svg>",
          "~~~",
          "",
          "![Broken image](missing.png)",
        ].join("\n"),
      },
    }),
  );
  await page.locator(".bar .new").click();
  await page.locator(".composer textarea").fill("Test rendering errors");
  await page.locator(".composer textarea").press("Enter");
  await page.getByText(/This visual reported an error/).waitFor();
  await page.getByText(/Couldn’t draw this diagram/).waitFor();
  await page
    .getByText("Broken image (image unavailable)", { exact: true })
    .waitFor();
  await live.getByRole("button", { name: "Source" }).click();
  await live.locator("pre").filter({ hasText: "bad visual" }).waitFor();
  assert.deepEqual(errors, ["bad visual"]);
  console.log(
    "Visuals: interactive HTML, sandbox, source, reset, SVG, local and opt-in external images, reload and phone width passed",
  );
} finally {
  await browser.close();
}
