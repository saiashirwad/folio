// Browser-only behavior of the built reader against a throwaway workspace.
import assert from "node:assert/strict";

import { diff } from "../src/domain/changes.ts";
import { insert, type Tree } from "../src/domain/tree.ts";
import { launchBrowser } from "./browser.ts";
import { disposableFolio } from "./disposable.ts";

const tree: Tree = { roots: [], blocks: {} };
// Enough sessions to scroll the sidebar. insert() puts new ones first.
for (let n = 40; n > 0; n--)
  insert(tree, "root", "Session " + n, undefined, "session-" + n);
insert(tree, "root", "Long article", undefined, "article");
for (let s = 1; s <= 8; s++) {
  insert(tree, "note", "Section " + s, "article", "s" + s).heading = 2;
  for (let p = 1; p <= 4; p++)
    insert(
      tree,
      "note",
      `Paragraph ${p} of section ${s}. `.repeat(12),
      "s" + s,
      `s${s}p${p}`
    );
}

const browser = await launchBrowser();
const folio = await disposableFolio();
try {
  folio.store.save({ tree, revision: 0 });
  const url = folio.origin + "/b/article";
  const problems: string[] = [];
  async function open(width: number, height: number) {
    const context = await browser.newContext({
      viewport: { width, height },
      colorScheme: "dark",
      permissions: ["clipboard-read", "clipboard-write"],
    });
    const page = await context.newPage();
    page.setDefaultTimeout(8500);
    page.on("console", (m) => {
      if (m.type() === "error" || m.type() === "warning")
        problems.push(m.text());
    });
    page.on("pageerror", (e) => problems.push(e.message));
    await page.goto(url);
    await page.locator(".side").waitFor({ state: "attached" });
    return page;
  }
  const p = await open(1200, 800);
  await p.locator(".app.side-open").waitFor();
  // The system scheme applies before anything is chosen.
  await p.waitForFunction(
    () => document.documentElement.style.colorScheme === "dark"
  );
  assert.equal(
    await p.locator('meta[name="theme-color"]').getAttribute("content"),
    "#0a0a0a"
  );
  // A cursor change should keep the whole article mounted.
  await p.locator('[data-block="s8p4"]').waitFor();
  await p.evaluate(() => document.fonts.ready);
  const original = await p.locator(".row").elementHandles();
  await p.keyboard.press("ArrowDown");
  await p.locator('.row.active[data-block="s1p1"]').waitFor();
  assert.ok(
    await p.evaluate(
      (mounted) => mounted.every((el) => el.isConnected),
      original
    )
  );
  await p.keyboard.press("ArrowUp");

  // Session search clears on Escape, and history reveals the current row.
  const search = p.getByRole("textbox", { name: "Find a session" });
  await search.fill("Session 39");
  await search.press("Escape");
  await p.waitForFunction(() => document.activeElement?.tagName !== "INPUT");
  assert.equal(await search.inputValue(), "");
  await search.fill("Session 39");
  await p.getByTitle("Session 39", { exact: true }).click();
  const revealed = (title: string) =>
    p.waitForFunction((name) => {
      const current = document.querySelector(".side [aria-current]");
      if (current?.getAttribute("title") !== name) return false;
      const library = current.closest(".library")!.getBoundingClientRect();
      const box = current.getBoundingClientRect();
      return box.top >= library.top - 1 && box.bottom <= library.bottom + 1;
    }, title);
  await revealed("Session 39");
  await p.goBack();
  await revealed("Long article");
  await p.goForward();
  await revealed("Session 39");
  await p.goBack();
  await revealed("Long article");

  // Settings: a modal dialog, themes, reading options and the model field.
  const dialog = p.getByRole("dialog", { name: "Settings" });
  const openSettings = () =>
    p.getByRole("button", { name: "Settings", exact: true }).click();
  await openSettings();
  await dialog.waitFor();
  assert.ok(await dialog.evaluate((el) => el.matches(":modal")));
  await p.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  await openSettings();
  await dialog.getByRole("button", { name: "Light", exact: true }).click();
  await dialog.getByRole("button", { name: "Reading" }).click();
  await dialog.getByRole("combobox", { name: /^Text size/ }).selectOption("20");
  await dialog.getByRole("button", { name: "Agents" }).click();
  const model = dialog.getByRole("textbox", { name: "Model" });
  await model.fill("");
  await model.pressSequentially("abde");
  await model.press("ArrowLeft");
  await model.press("ArrowLeft");
  await model.pressSequentially("c");
  assert.equal(await model.inputValue(), "abcde");
  await dialog.getByRole("button", { name: "Close settings" }).click();
  await dialog.waitFor({ state: "hidden" });

  // Preferences survive a reload and follow another tab.
  await p.reload();
  await p.waitForFunction(
    () =>
      document.documentElement.style.getPropertyValue("--reading-size") ===
        "20px" && document.documentElement.style.colorScheme === "light"
  );
  const other = await p.context().newPage();
  await other.goto(url);
  await other.locator(".side").waitFor();
  await other.locator(".settings-open").click();
  const settings = other.getByRole("dialog", { name: "Settings" });
  await settings.getByRole("button", { name: "System", exact: true }).click();
  await settings.getByRole("button", { name: "Reading" }).click();
  await settings
    .getByRole("combobox", { name: /^Text size/ })
    .selectOption("18");
  await p.waitForFunction(
    () =>
      document.documentElement.style.getPropertyValue("--reading-size") ===
        "18px" && document.documentElement.style.colorScheme === "dark"
  );
  await other.close();
  await p.emulateMedia({ colorScheme: "light" });
  await p.waitForFunction(
    () => document.documentElement.style.colorScheme === "light"
  );

  // Breadcrumb menus: placed under the crumb, keyboard driven, lazy.
  const crumbs = p.locator(".crumbs li > button");
  const sessions = p.getByRole("navigation", { name: "Sessions", exact: true });
  assert.equal(await p.locator(".crumb-menu button").count(), 0);
  await crumbs.first().click();
  await sessions.waitFor();
  await sessions.locator("button[aria-current]:focus").waitFor();
  assert.equal(await crumbs.first().getAttribute("aria-expanded"), "true");
  const [crumbBox, menuBox] = await Promise.all([
    crumbs.first().boundingBox(),
    sessions.boundingBox(),
  ]);
  assert.ok(Math.abs(menuBox!.x - (crumbBox!.x - 8)) < 2, "menu placement");
  await p.keyboard.press("ArrowDown");
  await sessions
    .locator("button:focus")
    .filter({ hasText: /^Session 1$/ })
    .waitFor();
  await p.keyboard.press("Escape");
  await sessions.waitFor({ state: "hidden" });
  await p.waitForFunction(
    () => document.querySelectorAll(".crumb-menu button").length === 0
  );
  // Clicking the open crumb again closes it, and it reopens.
  await crumbs.first().click();
  await sessions.waitFor();
  await crumbs.first().click();
  await sessions.waitFor({ state: "hidden" });
  await crumbs.first().click();
  await sessions.getByText("Long article").click();
  await p.locator('.row[data-block="s8p4"]').waitFor();

  // Reading map: follows scroll, previews, jumps and takes the keyboard.
  const rail = p.locator(".reading-map .ticks");
  const ticks = rail.locator("button");
  assert.equal(await ticks.count(), 9);
  await rail.locator('[aria-label="Long article"][aria-current]').waitFor();
  await p.locator("main").evaluate((main) => {
    main.querySelector('[data-block="s4"]')!.scrollIntoView();
  });
  await rail.locator('[aria-label="Section 4"][aria-current]').waitFor();
  await ticks.nth(2).hover();
  const preview = p.locator(".map-preview");
  await preview.getByText("Section 2", { exact: true }).waitFor();
  assert.match((await preview.textContent())!, /Paragraph 1 of section 2/);
  await p.mouse.move(600, 400);
  await preview.waitFor({ state: "hidden" });
  await ticks.nth(2).hover();
  await ticks.nth(2).click();
  await rail.locator('[aria-label="Section 2"][aria-current]').waitFor();
  assert.equal(await ticks.nth(2).getAttribute("tabindex"), "0");
  await ticks.nth(2).press("ArrowDown");
  await rail.locator('[aria-label="Section 3"]:focus').waitFor();
  await preview.getByText("Section 3", { exact: true }).waitFor();
  await p.keyboard.press("Escape");
  await preview.waitFor({ state: "hidden" });
  await ticks.first().click();
  await p.waitForFunction(
    () => document.querySelector("main")!.scrollTop === 0
  );
  const outline = p.locator("#page-outline");
  assert.equal(await outline.locator("button").count(), 0);
  // Narrower than the rail's breakpoint, the outline is a popover instead.
  await p.setViewportSize({ width: 1000, height: 800 });
  await rail.waitFor({ state: "hidden" });
  await p.getByRole("button", { name: "Page outline" }).click();
  await outline.getByText("Section 7").click();
  await outline.waitFor({ state: "hidden" });
  // Verify the jump before widening the page reflows the paragraphs.
  await rail
    .locator('[aria-label="Section 7"][aria-current]')
    .waitFor({ state: "attached" });
  await p.setViewportSize({ width: 1200, height: 800 });
  await rail.locator("[aria-current]").waitFor();

  // The rail follows stops added while it is mounted.
  const before = folio.store.read().tree!;
  const updated = structuredClone(before);
  insert(updated, "note", "Added section", "article", "added").heading = 2;
  folio.store.apply(diff(before, updated));
  await rail.locator('[aria-label="Added section"]').waitFor();
  assert.equal(await ticks.count(), 10);
  await p.locator("main").evaluate((main) => {
    main.scrollTop = main.scrollHeight;
  });
  await rail.locator('[aria-label="Added section"][aria-current]').waitFor();

  // The timing of the copied-link notice is covered in chrome.test.ts.
  await p.getByRole("button", { name: "Copy link" }).click();
  await p.getByRole("button", { name: "Link copied" }).waitFor();
  assert.equal(await p.evaluate(() => navigator.clipboard.readText()), p.url());

  // Editing a real note by double-click, then leaving the field.
  const paragraph = p.locator('[data-block="s8p4"] .text');
  await paragraph.dblclick();
  const editor = p.getByLabel("Edit block");
  await editor.fill("Discarded");
  await editor.press("Escape");
  await paragraph.waitFor();
  assert.match(await paragraph.innerText(), /Paragraph 4 of section 8/);
  await paragraph.dblclick();
  await editor.fill("Committed on blur");
  await p.locator("main").click({ position: { x: 5, y: 400 } });
  await paragraph.getByText("Committed on blur").waitFor();

  // A phone: the sidebar overlays the page and gets out of the way.
  const m = await open(390, 844);
  const side = m.locator(".side");
  const toggle = m.getByRole("button", { name: "Toggle outlines" });
  await side.waitFor({ state: "hidden" });
  await toggle.click();
  await side.waitFor();
  await m.mouse.click(370, 400);
  await side.waitFor({ state: "hidden" });
  await toggle.click();
  await m.getByTitle("Session 1", { exact: true }).click();
  await side.waitFor({ state: "hidden" });
  await m.locator('.head[data-focus="session-1"]').waitFor();
  await toggle.click();
  await m.getByRole("button", { name: "Settings", exact: true }).click();
  await m.getByRole("dialog", { name: "Settings" }).waitFor();
  await m.setViewportSize({ width: 900, height: 700 });
  await m.getByRole("dialog", { name: "Settings" }).waitFor();
  assert.deepEqual(problems, []);
  console.log("Chrome smoke passed.");
} finally {
  await browser.close();
  await folio.close();
}
