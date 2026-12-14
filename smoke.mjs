import { chromium } from "playwright";
import assert from "node:assert/strict";
const b = await chromium.launch({ executablePath: process.env.CHROME });
try {
  const p = await b.newPage({ viewport: { width: 1380, height: 900 } });
  p.setDefaultTimeout(4000);
  const errors = [];
  p.on("pageerror", (e) => errors.push(e.message));
  const pending = [];
  await p.route("**/ask", (route) => {
    pending.push(route);
  });
  await p.goto("http://127.0.0.1:4317");
  const row = (text) =>
    p.locator("[data-block]").filter({ hasText: text }).last();
  const press = (k) => p.keyboard.press(k);
  await row("Keep a history").waitFor();
  await p.evaluate(() => document.fonts.ready);
  if (process.env.SCREENSHOT)
    await p.screenshot({ path: process.env.SCREENSHOT });
  const snapshot = () =>
    p.evaluate(() =>
      JSON.parse(
        localStorage.getItem(
          Object.keys(localStorage).find((s) => s.startsWith("folio:v2:")),
        ),
      ),
    );
  const first = (await snapshot()).active;
  await press("Space");
  await row("Group adjacent").waitFor({ state: "hidden" });
  await press("Space");
  await press("Meta+Enter");
  await row("Decide what happens").waitFor({ state: "hidden" });
  await press("Escape");
  await row("Decide what happens").waitFor();
  await press("ArrowDown");
  await press("Enter");
  await p.locator("textarea").first().fill("My own thought");
  await press("Tab");
  await row("My own thought").waitFor();
  let state = await snapshot();
  const mine = Object.values(state.tree.blocks).find(
    (b) => b.text === "My own thought",
  );
  assert.ok(state.tree.blocks[first].children.includes(mine.id));
  await press("Shift+Tab");
  await p.reload();
  await row("My own thought").waitFor();
  assert.ok((await snapshot()).tree.blocks.demo.children.includes(mine.id));
  for (const [text, q] of [
    ["Keep a history", "First question"],
    ["Decide what happens", "Second question"],
  ]) {
    const r = row(text);
    await r.hover();
    await r.locator('[data-action="ask"]').click();
    const box = p.locator("textarea").last();
    await box.fill(q);
    await press("Enter");
    await row(q).waitFor();
  }
  for (let i = 0; i < 50 && pending.length < 2; i++) await p.waitForTimeout(40);
  assert.equal(pending.length, 2);
  for (const route of pending.reverse()) {
    const prompt = route.request().postDataJSON().prompt;
    const question = prompt.split("Request:\n").pop();
    await route.fulfill({
      json: { text: "- Reply to " + question + "\n  - A nested example" },
    });
    await row("Reply to " + question).waitFor();
  }
  const { blocks } = (await snapshot()).tree;
  for (const q of ["First question", "Second question"]) {
    const question = Object.values(blocks).find((b) => b.text === q);
    const answer = blocks[question.children[0]];
    assert.equal(answer.text, "Reply to " + q);
    assert.equal(blocks[answer.children[0]].text, "A nested example");
  }
  for (const label of ["First question", "Second question"]) {
    await row(label)
      .locator(".text")
      .click({ modifiers: ["Meta"] });
  }
  await p.getByRole("button", { name: "Combine", exact: true }).click();
  await p.getByText("Preview prompt").click();
  const preview = await p.locator("details pre").textContent();
  assert.match(preview, /First question/);
  assert.match(preview, /Second question/);
  const newRequest = p.waitForRequest("**/ask");
  await p.locator(".composer textarea").press("Enter");
  assert.equal((await newRequest).postDataJSON().prompt, preview);
  for (let i = 0; i < 25 && pending.length < 3; i++) await p.waitForTimeout(30);
  await pending.at(-1).fulfill({ json: { text: "- Shared insight" } });
  await row("Shared insight").waitFor();
  await p.locator(".source").first().click();
  await p.getByRole("heading", { name: "First question" }).waitFor();
  await p.locator(".roots button").last().click();
  await p.setViewportSize({ width: 390, height: 844 });
  await p.waitForFunction(() => !document.querySelector(".side-open"));
  if (process.env.MOBILE) await p.screenshot({ path: process.env.MOBILE });
  assert.ok(
    await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
  );
  await p.evaluate(() => {
    const key = Object.keys(localStorage).find((s) =>
      s.startsWith("folio:v2:"),
    );
    localStorage.removeItem(key);
    localStorage.setItem(
      key.replace(":v2:", ":v1:"),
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
    );
  });
  await p.reload();
  await row("Try a local flavor").waitFor();
  assert.equal((await snapshot()).focus, "chips");
  assert.deepEqual(errors, []);
  console.log(
    "Fold, zoom, add, indent, outdent, reload, parallel replies, nested import and mobile width passed",
  );
} finally {
  await b.close();
}
