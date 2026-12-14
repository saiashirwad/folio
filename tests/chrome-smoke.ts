// Drives the Effect UI chrome in a real browser, over the in-memory harness:
// `node tests/chrome-smoke.ts`. It needs no host, database or agent.
import assert from "node:assert/strict";

import type { Page } from "playwright";
import { createServer } from "vite";

import { launchBrowser } from "./browser.ts";

// What the harness page puts on `window`.
type Harness = {
  state: { focus: string; layout: string; provider: string; model: string };
  events: { _tag: string; anchor?: string; restore?: object }[];
};
declare const window: { harness: Harness };

const server = await createServer({
  configFile: false,
  logLevel: "error",
  server: { host: "127.0.0.1", port: 0 },
});
await server.listen();
const url = server.resolvedUrls!.local[0] + "tests/chrome-harness/index.html";
const browser = await launchBrowser().catch(async (error: unknown) => {
  await server.close();
  throw error;
});
try {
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
  const events = (page: Page, tag: string) =>
    page.evaluate(
      (name) => window.harness.events.filter((e) => e._tag === name),
      tag
    );
  const css = (page: Page, name: string) =>
    page.evaluate(
      (property) => document.documentElement.style.getPropertyValue(property),
      name
    );
  const focused = (page: Page) =>
    page.evaluate(
      () =>
        document.activeElement?.getAttribute("aria-label") ??
        document.activeElement?.textContent
    );

  const p = await open(1200, 800);
  const app = p.locator(".app");
  await p.locator(".app.side-open").waitFor();
  // The system scheme applies before anything is chosen.
  await p.waitForFunction(
    () => document.documentElement.style.colorScheme === "dark"
  );
  assert.equal(await css(p, "--bg"), "#0a0a0a");
  assert.equal(
    await p.locator('meta[name="theme-color"]').getAttribute("content"),
    "#0a0a0a"
  );
  assert.equal(await css(p, "--reading-size"), "16.5px");

  // Search, Escape and the archive.
  const search = p.getByRole("textbox", { name: "Find a session" });
  await search.pressSequentially("session 3");
  assert.equal(await search.inputValue(), "session 3");
  await p.waitForFunction(
    () => document.querySelectorAll(".roots li").length === 11
  );
  await search.press("Escape");
  assert.equal(await search.inputValue(), "");
  await p.waitForFunction(
    () => document.activeElement?.getAttribute("aria-label") === null
  );
  await p
    .getByRole("button", { name: "Archive Session 2", exact: true })
    .click();
  await p.getByRole("button", { name: /^Archive 1/ }).click();
  await p
    .getByRole("button", { name: "Restore Session 2", exact: true })
    .click();
  await p.getByRole("button", { name: /^Archive 0/ }).waitFor();

  // The current session is kept in view in the sidebar.
  const inLibrary = () =>
    p.evaluate(() => {
      const current = document.querySelector(".side [aria-current]")!;
      const library = current.closest(".library")!.getBoundingClientRect();
      const box = current.getBoundingClientRect();
      return box.top >= library.top - 1 && box.bottom <= library.bottom + 1;
    });
  await search.fill("Session 39");
  await p.getByTitle("Session 39", { exact: true }).click();
  await p.locator('.side [aria-current][title="Session 39"]').waitFor();
  await p.waitForTimeout(100);
  assert.ok(await inLibrary(), "current session scrolled into view");
  await p.getByTitle("Long article", { exact: true }).click();
  await p.locator('.row[data-block="s8p4"]').waitFor();

  // So does a session reached from elsewhere, such as history.
  const zoom = (id: string) =>
    p.evaluate(
      (detail) =>
        document.dispatchEvent(new CustomEvent("harness:zoom", { detail })),
      id
    );
  for (const [id, title] of [
    ["session-39", "Session 39"],
    ["article", "Long article"],
    ["session-39", "Session 39"],
    ["article", "Long article"],
  ]) {
    await zoom(id);
    await p.locator(`.side [aria-current][title="${title}"]`).waitFor();
    await p.waitForTimeout(100);
    assert.ok(await inLibrary(), title + " revealed");
  }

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
  await dialog.getByRole("button", { name: "Ocean" }).click();
  await p.waitForFunction(() =>
    document.documentElement.style.getPropertyValue("--bg").includes("0.242641")
  );
  await dialog.getByRole("button", { name: "Light", exact: true }).click();
  await p.waitForFunction(
    () => document.documentElement.style.colorScheme === "light"
  );
  await dialog.getByRole("button", { name: "Reading" }).click();
  const size = dialog.getByRole("combobox", { name: /^Text size/ });
  assert.equal(await size.inputValue(), "16.5");
  assert.equal(
    await dialog.getByRole("combobox", { name: /^Page width/ }).inputValue(),
    "824"
  );
  await size.selectOption("20");
  await p.waitForFunction(
    () =>
      document.documentElement.style.getPropertyValue("--reading-size") ===
      "20px"
  );
  assert.equal(await size.inputValue(), "20");
  await dialog.getByRole("checkbox", { name: "Wrap code lines" }).check();
  await p.waitForFunction(
    () => document.documentElement.dataset.wrap === "true"
  );
  await dialog.getByRole("button", { name: "Agents" }).click();
  const model = dialog.getByRole("textbox", { name: "Model" });
  await model.fill("");
  await model.pressSequentially("abde");
  await model.press("ArrowLeft");
  await model.press("ArrowLeft");
  await model.pressSequentially("c");
  assert.equal(await model.inputValue(), "abcde");
  await model.fill("");
  await model.press("Tab");
  await p.waitForFunction(() => window.harness.state.model === "gpt-6.3-astra");
  await dialog.getByRole("combobox", { name: /^Provider/ }).selectOption("go");
  await p.waitForFunction(() => window.harness.state.provider === "go");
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
  await other.evaluate(() =>
    localStorage.setItem(
      "folio:preferences:v1",
      JSON.stringify({
        ...JSON.parse(localStorage.getItem("folio:preferences:v1")!),
        mode: "system",
        size: 18,
      })
    )
  );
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
  assert.equal(await focused(p), "Session 1");
  await p.keyboard.press("Enter");
  await sessions.waitFor({ state: "hidden" });
  await p.locator('.row[data-block="session-1"]').waitFor();
  await crumbs.first().click();
  await sessions.locator("button[aria-current]:focus").waitFor();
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

  // Sibling navigation.
  await zoom("s2");
  const nav = p.getByRole("navigation", { name: "Section navigation" });
  await nav.getByLabel("Next sibling").press("Enter");
  await p.waitForFunction(() => window.harness.state.focus === "s3");
  await nav.getByLabel("Previous sibling").click();
  await p.waitForFunction(() => window.harness.state.focus === "s2");
  await nav.getByLabel("Parent").click();
  await nav.waitFor({ state: "hidden" });

  // Reading map: follows scroll, previews, jumps and takes the keyboard.
  const rail = p.locator(".reading-map .ticks");
  const ticks = rail.locator("button");
  assert.equal(await ticks.count(), 9);
  const current = () =>
    rail.locator("[aria-current]").getAttribute("aria-label");
  assert.equal(await current(), "Long article");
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
  await ticks.nth(2).focus();
  await p.keyboard.press("ArrowDown");
  assert.equal(await focused(p), "Section 3");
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
  await p.evaluate(() =>
    document.dispatchEvent(new CustomEvent("harness:grow"))
  );
  await rail.locator('[aria-label="Added section"]').waitFor();
  assert.equal(await ticks.count(), 10);
  await p.locator("main").evaluate((main) => {
    main.scrollTop = main.scrollHeight;
  });
  await rail.locator('[aria-label="Added section"][aria-current]').waitFor();

  // Copy link, layouts and examples.
  await p.getByRole("button", { name: "Copy link" }).click();
  await p.getByRole("button", { name: "Link copied" }).waitFor();
  assert.equal(await p.evaluate(() => navigator.clipboard.readText()), p.url());
  await p.getByRole("button", { name: "Copy link" }).waitFor();
  const layout = p.getByRole("combobox", { name: "Reply layout" });
  await layout.selectOption("Focus");
  await p.waitForFunction(() => window.harness.state.layout === "Focus");
  assert.ok((await events(p, "RequestedLayout")).at(-1)?.anchor);
  assert.equal(await layout.inputValue(), "Focus");
  await layout.selectOption("Steps");
  await p.waitForFunction(() => window.harness.state.layout === "Steps");
  assert.deepEqual((await events(p, "RequestedLayout")).at(-1)?.restore, {
    zoom: "article",
    cursor: "article",
  });
  const example = "When will the queue drain?";
  await p.locator(".samples").getByText(example).click();
  await p.locator('.side [aria-current][title="' + example + '"]').waitFor();
  assert.equal(await p.locator(".samples").getByText(example).count(), 0);
  await p.getByRole("button", { name: "Toggle outlines" }).click();
  await p.waitForFunction(() => !document.querySelector(".side-open"));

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
  await m.locator('.row[data-block="session-1"]').waitFor();
  await toggle.click();
  await m.getByRole("button", { name: "Settings", exact: true }).click();
  await m.getByRole("dialog", { name: "Settings" }).waitFor();
  // The dialog lives outside the sidebar, so it survives the breakpoint.
  await m.setViewportSize({ width: 900, height: 700 });
  // The overlay is already open. Let the browser deliver the desktop
  // media-query change before crossing back to the phone breakpoint.
  await m.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      })
  );
  await m.locator(".app.side-open").waitFor();
  await m.setViewportSize({ width: 390, height: 844 });
  await m.locator(".app:not(.side-open)").waitFor();
  await m.getByRole("dialog", { name: "Settings" }).waitFor();

  assert.deepEqual(problems, []);
  assert.equal(await app.count(), 1);
  console.log("Chrome smoke passed.");
} finally {
  await browser.close();
  await server.close();
}
