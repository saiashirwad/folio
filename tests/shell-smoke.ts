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
  if (process.env.SCREENSHOT)
    await p.screenshot({ path: process.env.SCREENSHOT });
  assert.deepEqual(errors, []);
  console.log("all passed");
} finally {
  await browser.close();
  await folio.close();
}
