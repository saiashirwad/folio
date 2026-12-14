// Browser-only rendering checks against the built app and its real CSP.
// tests/visuals.ts covers themes, sandbox restrictions, images and mobile layout.
import assert from "node:assert/strict";

import { diff } from "../src/domain/changes.ts";
import { insert, type Tree } from "../src/domain/tree.ts";
import { launchBrowser } from "./browser.ts";
import { disposableFolio } from "./disposable.ts";

const browser = await launchBrowser();
const folio = await disposableFolio();
try {
  const page = await browser.newPage({ serviceWorkers: "block" });
  page.setDefaultTimeout(8500);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  let external = 0;
  await page.route("https://example.org/**", async (route) => {
    external++;
    assert.equal(route.request().headers().referer, undefined);
    await route.fulfill({
      path: "public/icon-192.png",
      contentType: "image/png",
    });
  });

  const content = (letter: string) =>
    [
      "Edit $" + letter + "^2$ here.",
      "~~~js\nconst " + letter + " = 42; // <b>\n~~~",
      '~~~html-live\n<label>Price <input value="12"></label>\n~~~',
      "~~~mermaid\ngraph TD; A-->B\n~~~",
      "[![Remote chart](https://example.org/chart.png)](https://example.org/doc)",
    ].join("\n\n");
  const tree: Tree = { blocks: {}, roots: [] };
  insert(tree, "root", "Rendering", undefined, "root");
  insert(tree, "answer", content("a"), "root", "a");
  folio.store.save({ tree, revision: 0 });
  const replace = (text: string) => {
    const before = folio.store.read().tree!;
    const after = structuredClone(before);
    after.blocks.a.text = text;
    folio.store.apply(diff(before, after));
  };
  await page.goto(folio.origin);
  const row = page.locator('[data-block="a"]');
  await row.locator(".hljs-keyword").waitFor();
  assert.equal(
    await row.locator("pre code").textContent(),
    "const a = 42; // <b>"
  );
  assert.equal(
    await row.locator("math").evaluate((el) => el.namespaceURI),
    "http://www.w3.org/1998/Math/MathML"
  );
  const price = page.frameLocator("iframe").getByLabel("Price");
  await price.fill("13");
  const diagram = row
    .locator(".rich")
    .filter({ has: page.locator("img.mermaid") });
  const checkPaper = () =>
    page.waitForFunction(() => {
      const img = document.querySelector<HTMLImageElement>("img.mermaid");
      return (
        img?.naturalWidth &&
        decodeURIComponent(img.src).includes(
          "--pele-bg:" +
            getComputedStyle(img.closest(".row")!).backgroundColor +
            ";"
        )
      );
    });
  await checkPaper();
  await diagram.getByRole("button", { name: "Source" }).click();
  await row.getByText("graph TD; A-->B").waitFor();
  await row.getByRole("button", { name: "Diagram" }).click();
  await checkPaper();

  // Loading the linked image must not also open its destination.
  assert.equal(external, 0);
  await row.getByRole("button", { name: /Load from example[.]org/ }).click();
  await page.waitForFunction(
    () =>
      document.querySelector<HTMLImageElement>('img[alt="Remote chart"]')
        ?.naturalWidth
  );
  assert.equal(external, 1);
  assert.equal(page.context().pages().length, 1);

  // A remote update changes mounted markup but keeps the live frame and consent.
  await row.locator(".katex").click({ modifiers: ["Shift"] });
  await page.locator('.row.selected[data-block="a"]').waitFor();
  await checkPaper();
  replace("New paragraph.\n\n" + content("b"));
  await row.locator("code").getByText("const b = 42; // <b>").waitFor();
  assert.equal(await row.locator(".katex annotation").textContent(), "b^2");
  assert.equal(await price.inputValue(), "13");
  assert.equal(await row.getByAltText("Remote chart").count(), 1);
  assert.equal(external, 1);

  // A failed diagram's source must appear only once, including after retry.
  replace("~~~mermaid\nnot a diagram\n~~~\n\n$\\frac{$ stays readable.");
  await row.locator(".katex-error").waitFor();
  const failed = row.getByText(/Couldn’t draw this diagram/);
  await failed.waitFor();
  await row.getByRole("button", { name: "Source" }).click();
  await row.locator("code").getByText("not a diagram").waitFor();
  await row.getByRole("button", { name: "Diagram" }).click();
  await failed.waitFor();
  assert.equal(await row.locator("code").textContent(), "not a diagram");
  assert.deepEqual(errors, []);
  console.log(
    "MathML, highlighting, linked images, playground state and diagram retries passed"
  );
} finally {
  await browser.close();
  await folio.close();
}
