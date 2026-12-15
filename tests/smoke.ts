import assert from "node:assert/strict";

import type { Page } from "playwright";

import { launchBrowser } from "./browser.ts";
import { disposableFolio } from "./disposable.ts";

const browser = await launchBrowser();
const folio = await disposableFolio();
try {
  const errors: string[] = [];
  async function open(width: number, height: number) {
    const page = await browser.newPage({ viewport: { width, height } });
    page.setDefaultTimeout(8500);
    page.on("console", (m) => {
      if (m.type() === "error" || m.type() === "warning")
        console.log(m.text().slice(0, 250));
    });
    page.on("pageerror", (e) => errors.push(e.message));
    return page;
  }
  let p: Page = await open(1380, 900);
  await p.goto(folio.origin);
  const row = (text: string) =>
    p.locator("[data-block]").filter({ hasText: text }).last();
  const press = (k: string) => p.keyboard.press(k);
  await row("Keep a history").waitFor();
  await p.evaluate(() => document.fonts.ready);
  if (process.env.SCREENSHOT)
    await p.screenshot({ path: process.env.SCREENSHOT });
  const snapshot = async () => {
    await p.waitForFunction(
      () =>
        !Object.keys(localStorage).some((k) => k.startsWith("folio:outbox:"))
    );
    const view = await p.evaluate(
      (key): { focus: string; active: string } =>
        JSON.parse(localStorage.getItem(key)!),
      "folio:view:" + folio.project
    );
    return { ...view, tree: folio.store.read().tree! };
  };
  const first = (await snapshot()).active;
  await press("Space");
  await row("Deleting a word").waitFor({ state: "hidden" });
  await press("Space");
  await press("Meta+Enter");
  await row("Decide what happens").waitFor({ state: "hidden" });
  const nav = p.getByRole("navigation", { name: "Section navigation" });
  const previous = nav.getByLabel("Previous sibling");
  const next = nav.getByLabel("Next sibling");
  assert.ok(await previous.isDisabled());
  await next.click();
  await p
    .locator(".head")
    .filter({ hasText: "Group adjacent edits" })
    .waitFor();
  await previous.press("Enter");
  await p.locator(".head").filter({ hasText: "Keep a history" }).waitFor();
  const crumb = p.locator(".crumbs li > button[aria-current]");
  const peers = p.getByRole("navigation", { name: "Sibling blocks" });
  await crumb.click();
  assert.equal(await peers.locator("button").count(), 4);
  await peers.locator("button[aria-current]:focus").waitFor();
  await press("ArrowDown");
  await press("Enter");
  await p
    .locator(".head")
    .filter({ hasText: "Group adjacent edits" })
    .waitFor();
  await crumb.click();
  await peers.getByText("Keep a history of edits").click();
  await p.locator(".head").filter({ hasText: "Keep a history" }).waitFor();
  await crumb.click();
  await press("Escape");
  await peers.waitFor({ state: "hidden" });
  await nav.getByLabel("Parent").click();
  await nav.waitFor({ state: "hidden" });
  await row("Decide what happens").waitFor();
  await press("ArrowDown");
  await press("Enter");
  await p.locator("textarea").first().fill("My own thought");
  await press("Tab");
  await p.locator("textarea.edit:focus").waitFor();
  const state = await snapshot();
  const mine = Object.values(state.tree.blocks).find(
    (b) => b.text === "My own thought"
  )!;
  assert.ok(state.tree.blocks[first].children.includes(mine.id));
  await press("Shift+Tab");
  await p.locator("textarea.edit:focus").blur();
  await row("My own thought").waitFor();
  await p.reload();
  await row("My own thought").waitFor();
  assert.ok((await snapshot()).tree.blocks.demo.children.includes(mine.id));
  assert.ok(folio.store.read().tree!.blocks.demo.children.includes(mine.id));
  for (const [text, q] of [
    ["Keep a history", "First question"],
    ["Decide what happens", "Second question"],
  ]) {
    const r = row(text);
    await r.hover();
    await r.locator(".ask-options").click();
    await r.locator('[data-action="ask"]').click();
    const box = p.locator("textarea").last();
    await box.fill(q);
    await press("Enter");
    await row(q).waitFor();
  }
  const parallel = [await folio.agent(), await folio.agent()];
  for (const run of parallel.reverse()) {
    const question = run.prompt.split("Request:\n").pop()!;
    run.reply("- Reply to " + question + "\n  - A nested example");
    await row("Reply to " + question).waitFor();
  }
  const paper = (label: string) =>
    row(label).evaluate((el) => getComputedStyle(el).backgroundColor);
  for (const colorScheme of ["light", "dark"] as const) {
    await p.emulateMedia({ colorScheme });
    await p.waitForFunction(
      (scheme) => document.documentElement.style.colorScheme === scheme,
      colorScheme
    );
    const guide = p
      .locator('li[data-kind="question"] > .kids > .guide')
      .first();
    const line = await guide.evaluate((el) => {
      const style = getComputedStyle(el, "::before");
      return {
        color: style.backgroundColor,
        width: style.width,
        height: parseFloat(style.height),
      };
    });
    assert.equal(line.width, "1px");
    assert.ok(line.height > 0);
    assert.notEqual(line.color, await paper("Reply to First question"));
    assert.equal(await paper("Keep a history"), await paper("Deleting a word"));
    assert.equal(
      await paper("Keep a history"),
      await paper("Reply to First question")
    );
    assert.equal(
      await paper("Reply to First question"),
      await paper("A nested example")
    );
  }
  await p.emulateMedia({ colorScheme: "light" });
  const { blocks } = (await snapshot()).tree;
  for (const q of ["First question", "Second question"]) {
    const question = Object.values(blocks).find((b) => b.text === q)!;
    const answer = blocks[question.children[0]];
    assert.equal(answer.text, "Reply to " + q);
    assert.equal(blocks[answer.children[0]].text, "A nested example");
  }
  for (const label of ["First question", "Second question"]) {
    const bubble = p.getByRole("button", { name: "Show prompt: " + label });
    await bubble.waitFor();
    await bubble.click();
    await p.getByText(label, { exact: true }).waitFor();
    await p
      .locator(".row[data-kind=question]")
      .filter({ hasText: label })
      .locator(".text")
      .click({ modifiers: ["Meta"] });
  }
  await p.getByRole("button", { name: "Combine", exact: true }).click();
  const options = p.getByRole("button", { name: "Request options" });
  const model = p.locator(".composer .model");
  assert.equal(await model.isVisible(), false);
  await options.click();
  await model.waitFor();
  await p.locator(".write input").check();
  await options.click();
  assert.equal(await options.innerText(), "New worktree");
  assert.equal(await model.isVisible(), false);
  await options.click();
  await p.locator(".write input").uncheck();
  await p.getByText("Preview prompt").click();
  const preview = (await p.locator("details pre").textContent())!;
  assert.match(preview, /First question/);
  assert.match(preview, /Second question/);
  await p.locator(".composer textarea").press("Enter");
  const combined = await folio.agent();
  assert.equal(combined.prompt, preview);
  combined.reply("- Shared insight");
  await row("Shared insight").waitFor();
  await p.locator(".source").first().click();
  await p.getByRole("heading", { name: "First question" }).waitFor();
  await p.locator(".roots li > button:first-child").last().click();
  await p.setViewportSize({ width: 390, height: 844 });
  await p.waitForFunction(() => !document.querySelector(".side-open"));
  if (process.env.MOBILE) await p.screenshot({ path: process.env.MOBILE });
  assert.ok(
    await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth)
  );
  await p.close();
  // Another browser profile, holding a session from before SQLite.
  p = await open(390, 844);
  await p.addInitScript(
    ([key, value]) => localStorage.setItem(key, value),
    [
      "folio:v1:" + folio.project,
      JSON.stringify({
        id: "chips",
        pages: [
          {
            id: "chips",
            state: "ready",
            question: "How do I start a potato chip company?",
            text: "# Potato chips\n## Research the market\n- Try a local flavor",
          },
        ],
      }),
    ]
  );
  await p.goto(folio.origin);
  await row("Try a local flavor").waitFor();
  assert.equal((await snapshot()).focus, "chips");
  const merged = folio.store.read().tree!;
  assert.ok(merged.roots.includes("chips") && merged.roots.includes("demo"));
  await p.setViewportSize({ width: 1280, height: 800 });
  const passage = p
    .locator("[data-block]")
    .filter({ has: p.locator(".text", { hasText: "Try a local flavor" }) })
    .first();
  async function highlight() {
    await passage.locator(".text").evaluate((el) => {
      const range = new Range();
      range.selectNodeContents(el);
      getSelection()!.removeAllRanges();
      getSelection()!.addRange(range);
    });
  }
  await highlight();
  await p.locator('[data-action="edit-quote"]').click();
  await p.getByLabel("Edit block").fill("Local flavors to try");
  await p.getByLabel("Edit block").press("Escape");
  await row("Try a local flavor").waitFor();
  await highlight();
  await p.locator('[data-action="ask-quote"]').click();
  await p.locator(".composer textarea").fill("How do I test that?");
  await p.locator(".composer textarea").press("Enter");
  const quoted = await folio.agent();
  assert.match(quoted.prompt, /Selected passage:\nTry a local flavor/);
  quoted.reply(
    "Try two batches. Keep the recipe simple.\n\n## Listen for differences\n\nOffer samples. Compare notes.\n\n| Expense | Cost |\n| --- | ---: |\n| Potatoes | ₹3 |"
  );
  await p.getByRole("cell", { name: "₹3" }).waitFor();
  const h = await p
    .getByRole("heading", { name: "Listen for differences" })
    .boundingBox();
  const para = await row("Offer samples").locator(".text").boundingBox();
  assert.equal(h!.x, para!.x);
  if (process.env.SCREENSHOT)
    await p.screenshot({
      path: process.env.SCREENSHOT.replace(/(\.\w+)$/, "-branch$1"),
    });
  await p.locator(".bar .new").click();
  await p.locator(".composer textarea").fill("Test structured replies");
  await p.locator(".composer textarea").press("Enter");
  (await folio.agent()).reply(
    [
      "## Processing",
      "",
      "~~~mermaid",
      "flowchart LR",
      "  A[Read] --> B[Ask]",
      "~~~",
      "",
      "~~~ts",
      "const a = 42",
      "",
      "console.log(a)",
      "~~~",
      "",
      "~~~text",
      "A---B",
      "|   |",
      "C---D",
      "~~~",
    ].join("\n")
  );
  await p.waitForFunction(
    () => document.querySelector<HTMLImageElement>(".rich img")?.naturalWidth,
    undefined,
    { timeout: 12000 }
  );
  const diagram = await p.locator(".rich img").getAttribute("src");
  assert.match(decodeURIComponent(diagram!), /class="pele pele-flowchart"/);
  assert.equal(await p.locator(".rich").count(), 3);
  assert.equal(await p.locator(".rich figcaption").count(), 0);
  assert.equal(await p.locator(".rich > pre:first-child").count(), 2);
  assert.deepEqual(await p.locator(".rich button").allTextContents(), [
    "Source",
  ]);
  await p.getByRole("button", { name: "Source", exact: true }).click();
  await p.getByText("flowchart LR", { exact: false }).waitFor();
  await p.getByRole("button", { name: "Diagram", exact: true }).click();
  assert.equal(
    await p.locator(".rich pre").first().innerText(),
    "const a = 42\n\nconsole.log(a)"
  );
  const codeRow = row("console.log(a)");
  await codeRow.hover();
  await codeRow.locator(".text pre").first().click();
  const editor = p.getByLabel("Edit block");
  await editor.press("ArrowUp");
  await editor.press("Enter");
  await editor.press("Meta+Enter");
  assert.equal(await p.locator(".rich").count(), 3);
  await p
    .locator(".row[data-heading],li[data-heading] > .row")
    .first()
    .getByRole("button", { name: "Fold", exact: true })
    .click();
  assert.equal(await p.locator(".rich").count(), 0);
  assert.deepEqual(errors, []);
  assert.equal(folio.started(), 5);
  console.log(
    "Reading, editing, parallel replies, structured blocks, Mermaid, migration, and mobile layout passed"
  );
} finally {
  await browser.close();
  await folio.close();
}
