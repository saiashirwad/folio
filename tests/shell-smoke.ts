import assert from "node:assert/strict";

import type { Page } from "playwright";

import { launchBrowser } from "./browser.ts";
import { disposableFolio } from "./disposable.ts";

// The shell and reader in a real browser: keyboard and pointer editing, history,
// requests, and the work counts the reader must keep. A cursor move leaves every
// row mounted and typing writes nothing to the workspace.
const browser = await launchBrowser();
const folio = await disposableFolio();
const step = (name: string) => console.log("ok", name);
try {
  const errors: string[] = [];
  const p: Page = await browser.newPage({
    viewport: { width: 1380, height: 900 },
  });
  p.setDefaultTimeout(6000);
  p.on("console", (m) => {
    if (m.type() === "error" || m.type() === "warning")
      console.log("console:", m.text().slice(0, 400));
  });
  p.on("pageerror", (e) => errors.push(e.message));
  p.on("dialog", (d) => void d.accept());
  await p.goto(folio.origin);
  const row = (text: string) =>
    p.locator("[data-block]").filter({ hasText: text }).last();
  const press = (k: string) => p.keyboard.press(k);
  const tree = () => folio.store.read().tree!;
  const synced = () =>
    p.waitForFunction(
      () =>
        !Object.keys(localStorage).some((k) => k.startsWith("folio:outbox:"))
    );
  await row("Keep a history").waitFor();
  assert.match(await p.title(), /undo work.* · Folio/);
  // Mark every row element to detect remounts.
  await p.evaluate(() => {
    for (const el of document.querySelectorAll(".row"))
      Object.assign(el, { kept: true });
  });
  await press("ArrowDown");
  await press("ArrowDown");
  await press("ArrowUp");
  assert.equal(await p.locator(".row.active").count(), 1);
  assert.equal(
    await p.evaluate(() =>
      [...document.querySelectorAll(".row")].every((el) => "kept" in el)
    ),
    true
  );
  step("cursor moves keep rows mounted");
  await press("ArrowUp");
  await press("Space");
  await row("Deleting a word").waitFor({ state: "hidden" });
  await press("Space");
  await row("Deleting a word").waitFor();
  step("fold");
  await press("Meta+Enter");
  await p.locator(".head").filter({ hasText: "Keep a history" }).waitFor();
  assert.match(p.url(), /\/b\//);
  await p.getByLabel("Next sibling").click();
  await p
    .locator(".head")
    .filter({ hasText: "Group adjacent edits" })
    .waitFor();
  await p.goBack();
  await p.locator(".head").filter({ hasText: "Keep a history" }).waitFor();
  await p.goBack();
  await row("Decide what happens").waitFor();
  step("zoom, section nav, history");
  // Back while editing keeps what was typed.
  await row("Keep a history").click();
  await p
    .locator(".row.active")
    .filter({ hasText: "Keep a history" })
    .waitFor();
  await press("Meta+Enter");
  await p.locator(".head").filter({ hasText: "Keep a history" }).waitFor();
  await press("Enter");
  await p.locator("textarea.edit:focus").waitFor();
  await p.keyboard.type("Kept on back");
  await p.goBack();
  await row("Decide what happens").waitFor();
  await synced();
  const kept = Object.values(tree().blocks).find(
    (b) => b.text === "Kept on back"
  );
  assert.ok(kept);
  await row("Kept on back").click();
  await press("Delete");
  await row("Kept on back").waitFor({ state: "hidden" });
  await row("Keep a history").click();
  step("back while editing commits");
  await press("ArrowDown");
  const before = folio.store.read().revision;
  await press("Enter");
  await p.locator("textarea.edit").waitFor();
  await p.keyboard.type("My own thought");
  await press("Tab");
  await row("My own thought").waitFor();
  await synced();
  const mine = Object.values(tree().blocks).find(
    (b) => b.text === "My own thought"
  )!;
  assert.ok(mine);
  assert.equal(mine.indented, true);
  step(
    "add, type, indent synced (revisions " +
      (folio.store.read().revision - before) +
      ")"
  );
  await p.reload();
  await row("My own thought").waitFor();
  step("reload");
  // Ask two follow-ups, answered out of order.
  for (const [text, q] of [
    ["Keep a history", "First question"],
    ["Decide what happens", "Second question"],
  ]) {
    const r = row(text);
    await r.hover();
    await r.locator('[data-action="ask"]').click();
    const box = p.locator(".composer textarea");
    await box.waitFor();
    const rev = folio.store.read().revision;
    await p.keyboard.type(q);
    await p.waitForTimeout(150);
    assert.equal(
      folio.store.read().revision,
      rev,
      "typing must not write the workspace"
    );
    await press("Enter");
    await row(q).waitFor();
  }
  const runs = [await folio.agent(), await folio.agent()];
  for (const run of runs.reverse()) {
    const question = run.prompt.split("Request:\n").pop()!;
    run.reply("- Reply to " + question + "\n  - A nested example");
    await row("Reply to " + question).waitFor();
  }
  step("asks answered concurrently");
  // Double click edits a note, Escape cancels, Enter commits.
  await row("My own thought").dblclick();
  await p.locator("textarea.edit").waitFor();
  await p.keyboard.type(" edited");
  await press("Escape");
  await p.locator("textarea.edit").waitFor({ state: "hidden" });
  await row("My own thought").dblclick();
  await p.locator("textarea.edit").fill("Changed thought");
  await press("Meta+Enter").catch(() => {});
  await p.locator("main").click({ position: { x: 5, y: 400 } });
  await row("Changed thought").waitFor();
  await synced();
  assert.ok(
    Object.values(tree().blocks).some((b) => b.text === "Changed thought")
  );
  step("edit commit on blur");
  // Select two and combine.
  await row("Changed thought").click({ modifiers: ["Meta"] });
  await row("Keep a history").click({ modifiers: ["Meta"] });
  await p.locator(".selection").getByText("2 selected").waitFor();
  await p.locator(".selection button").click();
  await p.locator(".composer.combine textarea").waitFor();
  assert.match(
    await p.locator(".composer.combine textarea").inputValue(),
    /Bring these ideas together/
  );
  await press("Escape");
  await p.locator(".composer").waitFor({ state: "hidden" });
  await press("Escape");
  await p.locator(".selection").waitFor({ state: "hidden" });
  step("select, combine, cancel");
  // Delete the note.
  await row("Changed thought").click();
  await press("Delete");
  await row("Changed thought").waitFor({ state: "hidden" });
  await synced();
  assert.ok(
    !Object.values(tree().blocks).some((b) => b.text === "Changed thought")
  );
  step("delete");
  // Layouts.
  await p.locator("select.layout").selectOption("Focus");
  await p.locator('.page[data-layout="Focus"]').waitFor();
  await p.locator("select.layout").selectOption("Steps");
  await p.locator('.page[data-layout="Steps"]').waitFor();
  step("layouts");
  // Passage menu.
  await row("Type “hello”").locator(".text p").selectText();
  await p.locator(".pick").waitFor();
  await p.locator('.pick [data-action="ask-quote"]').click();
  await p.locator(".composer blockquote").waitFor();
  assert.equal(await p.locator(".pick").count(), 0);
  await press("Escape");
  step("passage ask");
  // Sidebar toggle and new topic.
  await p.getByLabel("Toggle outlines").click();
  assert.equal(await p.locator(".app.side-open").count(), 0);
  await p.locator(".bar").getByLabel("New topic").click();
  await p.locator(".composer.new textarea").waitFor();
  await p.keyboard.type("A new topic");
  await press("Enter");
  await p.locator(".head").filter({ hasText: "A new topic" }).waitFor();
  const run = await folio.agent();
  run.reply("Folio title: Named\n\nAn answer.");
  await row("An answer.").waitFor();
  await p.locator(".head").filter({ hasText: "Named" }).waitFor();
  step("new topic answered and named");
  // Stop a running request.
  await row("An answer.").hover();
  await row("An answer.").locator('[data-action="ask"]').click();
  await p.locator(".composer textarea:focus").waitFor();
  await p.keyboard.type("Stop me");
  await press("Enter");
  await p.locator(".status .working").waitFor();
  await p.locator(".status button", { hasText: "Stop" }).click();
  await p.locator(".status .bad").waitFor();
  step("stop: " + (await p.locator(".status .bad").textContent()));
  // Request options: the preview follows the draft and the provider is used.
  await row("An answer.").hover();
  await row("An answer.").locator('[data-action="ask"]').click();
  const draft = p.locator(".composer textarea");
  await draft.waitFor();
  await p.keyboard.type("Through OpenCode");
  await p.getByLabel("Request options").click();
  await p.locator(".request-options summary").click();
  const preview = p.locator(".request-options pre");
  await preview.filter({ hasText: "Through OpenCode" }).waitFor();
  await draft.pressSequentially(" now");
  await preview.filter({ hasText: "Through OpenCode now" }).waitFor();
  await p.getByRole("radio", { name: "OpenCode Go" }).click();
  await draft.press("Enter");
  // The stopped request's run was never answered, so it may come first.
  let go = await folio.agent();
  while (!go.prompt.includes("Through OpenCode now")) go = await folio.agent();
  assert.equal(go.cli, "opencode");
  go.reply("```js\nconst answer = 42;\n```\n\nFrom OpenCode.");
  await row("From OpenCode.").waitFor();
  await p.locator("figure.rich code .hljs-keyword").waitFor();
  step("request options, prompt preview, provider and highlighted reply");
  // Settings: appearance and reading apply at once and survive a reload.
  const shown = () =>
    p.evaluate(() => {
      const { style } = document.documentElement;
      return [
        style.colorScheme,
        style.getPropertyValue("--bg"),
        style.getPropertyValue("--reading-size"),
      ];
    });
  await p.getByLabel("Toggle outlines").click();
  await p.locator(".app.side-open").waitFor();
  await p.locator(".settings-open").click();
  const settings = p.locator("dialog.settings");
  await settings.getByRole("button", { name: "Dark" }).click();
  await settings.getByRole("button", { name: "Reading" }).click();
  await settings.getByLabel("Text size").selectOption("18");
  await settings.getByRole("button", { name: "Agents" }).click();
  // The composer's choice of agent is the one Settings shows.
  assert.equal(await settings.getByLabel("Provider").inputValue(), "go");
  await settings.getByLabel("Provider").selectOption("codex");
  await settings.getByLabel("Close settings").click();
  await settings.waitFor({ state: "hidden" });
  assert.deepEqual(await shown(), ["dark", "#0a0a0a", "18px"]);
  await p.reload();
  await row("From OpenCode.").waitFor();
  assert.deepEqual(await shown(), ["dark", "#0a0a0a", "18px"]);
  step("settings applied and kept across reload");
  // Sidebar: search, an example, the reading map, the crumb menu and archive.
  const side = p.locator(".side");
  const sessions = side.locator(".roots > li");
  const all = await sessions.count();
  await side.getByLabel("Find a session").fill("named");
  await p.waitForFunction(
    () => document.querySelectorAll(".side .roots > li").length === 1
  );
  await side.getByLabel("Find a session").press("Escape");
  await p.waitForFunction(
    (n) => document.querySelectorAll(".side .roots > li").length === n,
    all
  );
  const example = "When will the queue drain?";
  await side.locator(".samples").getByText(example).click();
  await p.locator(".head").filter({ hasText: example }).waitFor();
  assert.equal(await side.locator(".samples").getByText(example).count(), 0);
  await p.locator(".reading-map .ticks button").nth(1).waitFor();
  await p.locator(".crumbs > li > button").first().click();
  await p
    .locator(".crumb-menu:popover-open")
    .getByRole("button", { name: "Named" })
    .click();
  await p.locator(".head").filter({ hasText: "Named" }).waitFor();
  await side.getByLabel("Archive " + example).click();
  await sessions.filter({ hasText: example }).waitFor({ state: "hidden" });
  await synced();
  assert.equal(
    Object.values(tree().blocks).find((b) => b.example === example)?.archived,
    true
  );
  step("sidebar search, example, reading map, crumb menu and archive");
  // Below the breakpoint the sidebar overlays the page and closes on a choice.
  await p.setViewportSize({ width: 600, height: 800 });
  await p.locator(".app:not(.side-open)").waitFor();
  await p.getByLabel("Toggle outlines").click();
  await p.locator(".app.side-open").waitFor();
  await sessions.first().locator("button").first().click();
  await p.locator(".app:not(.side-open)").waitFor();
  step("narrow sidebar overlay");
  if (process.env.SCREENSHOT)
    await p.screenshot({ path: process.env.SCREENSHOT });
  assert.deepEqual(errors, []);
  console.log("all passed");
} finally {
  await browser.close();
  await folio.close();
}
