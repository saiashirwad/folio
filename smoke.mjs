import { chromium } from "playwright";
import assert from "node:assert/strict";
const b = await chromium.launch({ executablePath: process.env.CHROME });
try {
  const p = await b.newPage({ viewport: { width: 1380, height: 900 } });
  p.setDefaultTimeout(3500);
  p.on("pageerror", console.error);
  p.on("console", (m) => console.log(m.text().slice(0, 160)));
  await p.goto("http://127.0.0.1:4317");
  await p.waitForSelector(".note");
  await p.evaluate(() => document.fonts.ready);
  await p.waitForTimeout(250);
  if (process.env.SCREENSHOT)
    await p.screenshot({ path: process.env.SCREENSHOT });
  const click = (name) => p.getByRole("button", { name }).first().click();
  await p.locator(".prose p").first().dblclick();
  await p.locator("textarea").fill("My question");
  await click("Save for later");
  await p.reload();
  await p.waitForSelector(".note");
  assert.equal(await p.locator(".note").count(), 3);
  assert.equal(await p.evaluate(() => CSS.highlights.get("notes").size), 3);
  await p.evaluate(() => window.scrollTo(0, 380));
  const offset = await p.evaluate(() => window.scrollY);
  await click("Who gets");
  await click("Open as page");
  await p.waitForSelector('h1:text("A budget")');
  await click("Why caches");
  await p.waitForFunction((y) => window.scrollY === y, offset);
  await click("Questions");
  await p.getByRole("checkbox").first().check();
  await p.getByRole("checkbox").last().check();
  await click("Combine selected");
  await p.route("**/ask", (route) => {
    const { prompt } = route.request().postDataJSON();
    assert.match(prompt, /My question/);
    assert.match(prompt, /Could a version number/);
    return route.fulfill({
      json: { text: "# Combined\n\nSynthesis\n\nAnother passage" },
    });
  });
  await click(/^Ask$/);
  await p.waitForSelector('h1:text("Combined")');
  await click("Source 1");
  await p.locator("footer button").click();
  await p.keyboard.press("Escape");
  await p.unroute("**/ask");
  const pending = [];
  await p.route("**/ask", (route) => {
    pending.push(route);
  });
  for (const q of ["First", "Second"]) {
    await p
      .locator(".prose p")
      .nth(q === "First" ? 0 : 1)
      .dblclick({ position: { x: 15, y: 12 } });
    await p.locator("textarea").fill(q);
    await p.keyboard.press("Enter");
  }
  await p.waitForFunction(
    () => document.querySelectorAll(".note .spin").length === 2,
  );
  for (let i = 0; i < 30 && pending.length < 2; i++) await p.waitForTimeout(30);
  assert.equal(pending.length, 2);
  for (const route of pending.reverse()) {
    const prompt = route.request().postDataJSON().prompt;
    await route.fulfill({
      json: {
        text: "# Answer\n\nReply to " + prompt.split("Request:\n").pop(),
      },
    });
  }
  await p.waitForFunction(() => !document.querySelector(".note .spin"));
  await click("First");
  await p.getByText("Reply to First").waitFor();
  console.log("reading workflow and out-of-order replies passed");
} finally {
  await b.close();
}
