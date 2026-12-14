// Mounted behavior of the Effect UI forms in Chromium: node tests/forms-smoke.ts
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";

import type { Page } from "playwright";
import { createServer } from "vite";

import type { Block } from "../src/domain/tree.ts";
import { launchBrowser } from "./browser.ts";
import type { Scene } from "./forms-harness.ts";

const vite = await createServer({
  configFile: false,
  logLevel: "error",
  server: { host: "127.0.0.1", port: 0, hmr: false },
});
await vite.listen();
const origin = vite.resolvedUrls!.local[0];
const browser = await launchBrowser().catch(async (error: unknown) => {
  await vite.close();
  throw error;
});

type Event = { _tag: string; [key: string]: unknown };
const errors: string[] = [];

async function open(scene: Scene, size = { width: 900, height: 700 }) {
  const page = await browser.newPage({ viewport: size });
  page.setDefaultTimeout(5000);
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (message) => {
    if (message.type() === "error" || message.type() === "warning")
      errors.push(message.text());
  });
  await page.addInitScript((initial) => {
    window.scene = initial;
    // The app's outline shortcuts skip keys a control already took.
    addEventListener("keydown", (e) => {
      if (e.key === "Escape")
        document.body.dataset.escape = String(e.defaultPrevented);
    });
  }, scene);
  await page.goto(origin + "tests/forms-harness.html");
  await page.locator("#log").waitFor({ state: "attached" });
  return page;
}
// Two frames: enough for a message, its render and a hand-off to land.
const settle = async (page: Page) => {
  await page.evaluate(async () => {
    for (let frame = 0; frame < 2; frame++)
      await new Promise(requestAnimationFrame);
  });
  await sleep(30);
};
const log = async (page: Page): Promise<Event[]> => {
  await settle(page);
  return JSON.parse((await page.locator("#log").textContent())!);
};
const sent = async (page: Page) =>
  (await log(page)).filter((e) => e._tag !== "UpdatedDraft");
const focused = (page: Page) =>
  page.evaluate(
    () =>
      document.activeElement?.getAttribute("aria-label") ??
      document.activeElement?.tagName
  );
const selection = (page: Page, label: string) =>
  page
    .getByLabel(label)
    .evaluate((el: HTMLTextAreaElement) => [
      el.selectionStart,
      el.selectionEnd,
    ]);

const editing = (initialText = "Hello", extra: Partial<Scene> = {}): Scene => ({
  editor: { id: "a", initialText },
  ...extra,
});
const composing = (
  composer: Partial<NonNullable<Scene["composer"]>> = {}
): Scene => ({
  composer: {
    mode: "ask",
    target: "a",
    picked: [],
    provider: "codex",
    model: "gpt",
    write: false,
    ...composer,
  },
});
// Toolbar buttons take pointers only while their row is hovered, as in the app.
const askButton = async (page: Page) => {
  const row = page.locator(".row, .pick").last();
  await row.hover({ position: { x: 20, y: 5 } });
  return page.getByRole("button", { name: "Ask options" });
};
const block: Block = {
  id: "a",
  kind: "answer",
  text: "Select this passage",
  children: [],
};

const cases: Record<string, () => Promise<void>> = {
  async "Editor focuses at the end and grows with its text"() {
    const page = await open(editing("One"));
    const box = page.getByLabel("Edit block");
    await page.waitForFunction(
      () => document.activeElement?.className === "edit"
    );
    assert.deepEqual(await selection(page, "Edit block"), [3, 3]);
    const short = (await box.boundingBox())!.height;
    await page.keyboard.press("Shift+Enter");
    await page.keyboard.press("Shift+Enter");
    await page.keyboard.type("two");
    assert.equal(await box.inputValue(), "One\n\ntwo");
    assert.ok((await box.boundingBox())!.height > short * 2, "did not grow");
    await page.close();
  },

  async "Editor Enter commits once, asking for a sibling"() {
    const page = await open(editing());
    await page.getByLabel("Edit block").press("Enter");
    assert.deepEqual(await sent(page), [
      { _tag: "RequestedCommit", id: "a", text: "Hello", next: "sibling" },
    ]);
    await page.close();
  },

  async "Editor Tab and Shift+Tab commit and indent or outdent"() {
    for (const [key, next] of [
      ["Tab", "in"],
      ["Shift+Tab", "out"],
    ]) {
      const page = await open(editing());
      await page.getByLabel("Edit block").press(key);
      assert.deepEqual(await sent(page), [
        { _tag: "RequestedCommit", id: "a", text: "Hello", next },
      ]);
      await page.close();
    }
  },

  async "Editor Escape cancels without a commit and claims the key"() {
    const page = await open(editing());
    await page.getByLabel("Edit block").press("Escape");
    assert.deepEqual(await sent(page), [{ _tag: "RequestedCancel" }]);
    assert.equal(
      await page.locator("body").getAttribute("data-escape"),
      "true"
    );
    await page.close();
  },

  async "Editor commits on blur, once"() {
    const page = await open(editing());
    await page.keyboard.type("!");
    await page.locator("#outside").click();
    assert.deepEqual(await log(page), [
      { _tag: "UpdatedDraft", id: "a", draft: "Hello!" },
      { _tag: "RequestedCommit", id: "a", text: "Hello!" },
    ]);
    await page.close();
  },

  async "Editor keeps a blank field open when only the window blurs"() {
    const page = await open(editing(""));
    const box = page.getByLabel("Edit block");
    await page.waitForFunction(
      () => document.activeElement?.className === "edit"
    );
    // A window blur reaches the field while it stays the active element.
    await box.dispatchEvent("blur");
    assert.deepEqual(await sent(page), []);
    await page.keyboard.type("words");
    await box.dispatchEvent("blur");
    assert.equal((await sent(page)).length, 1);
    await page.close();
  },

  async "Editor removed by its parent reports nothing"() {
    const page = await open(editing());
    await page.keyboard.type("!");
    await page.evaluate(() => window.replace({}));
    assert.deepEqual(
      (await log(page)).map((e) => e._tag),
      ["UpdatedDraft"]
    );
    await page.close();
  },

  async "Editor hands focus to the next block's Editor"() {
    const page = await open(editing("first"));
    await page.getByLabel("Edit block").press("Enter");
    await page.evaluate(() =>
      window.replace({ editor: { id: "b", initialText: "" } })
    );
    await settle(page);
    await page.keyboard.type("next");
    assert.equal(await page.getByLabel("Edit block").inputValue(), "next");
    assert.deepEqual(
      (await sent(page)).map((e) => [e.id, e.text]),
      [["a", "first"]]
    );
    await page.close();
  },

  async "Editor takes input again after a declined removal"() {
    const page = await open(editing("", { keepOnRemove: true }));
    const box = page.getByLabel("Edit block");
    await box.press("Backspace");
    assert.deepEqual(await sent(page), [{ _tag: "RequestedRemove", id: "a" }]);
    await box.press("Backspace");
    assert.equal((await sent(page)).length, 2, "stayed deaf");
    await page.locator("#outside").click();
    assert.equal((await sent(page)).at(-1)?._tag, "RequestedCommit");
    await page.close();
  },

  async "Editor structured text: Enter breaks, Tab indents at the caret"() {
    const page = await open(editing("```js\nab\n```"));
    const box = page.getByLabel("Edit block");
    await box.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(7, 7));
    await box.press("Tab");
    await settle(page);
    assert.equal(await box.inputValue(), "```js\na  b\n```");
    assert.deepEqual(await selection(page, "Edit block"), [9, 9]);
    // The same position again, and over a selection.
    await box.evaluate((el: HTMLTextAreaElement) =>
      el.setSelectionRange(6, 10)
    );
    await box.press("Tab");
    await settle(page);
    assert.equal(await box.inputValue(), "```js\n  \n```");
    assert.deepEqual(await selection(page, "Edit block"), [8, 8]);
    await box.press("Enter");
    assert.equal(await box.inputValue(), "```js\n  \n\n```");
    assert.deepEqual(await sent(page), []);
    await box.press("ControlOrMeta+Enter");
    assert.deepEqual(await sent(page), [
      { _tag: "RequestedCommit", id: "a", text: "```js\n  \n\n```" },
    ]);
    await page.close();
  },

  async "Editor leaves composing keys and text to the input method"() {
    const page = await open(editing(""));
    const box = page.getByLabel("Edit block");
    await page.waitForFunction(
      () => document.activeElement?.className === "edit"
    );
    const ime = await page.context().newCDPSession(page);
    for (const text of ["に", "にほ"])
      await ime.send("Input.imeSetComposition", {
        text,
        selectionStart: text.length,
        selectionEnd: text.length,
      });
    for (const key of ["Enter", "Tab", "Escape"])
      await box.dispatchEvent("keydown", { key, isComposing: true });
    assert.deepEqual(await sent(page), []);
    await ime.send("Input.insertText", { text: "日本" });
    await settle(page);
    assert.equal(await box.inputValue(), "日本");
    assert.equal((await log(page)).at(-1)?.draft, "日本");
    await page.close();
  },

  async "title Editor commits without moving or removing"() {
    const page = await open({
      editor: { id: "a", initialText: "", title: true },
    });
    const box = page.getByLabel("Edit title");
    assert.equal(await box.getAttribute("placeholder"), "Untitled");
    await box.press("Backspace");
    assert.deepEqual(await sent(page), []);
    await box.press("Tab");
    assert.deepEqual(await sent(page), [
      { _tag: "RequestedCommit", id: "a", text: "" },
    ]);
    await page.close();
  },

  async "Composer submits on Enter or its button, never blank"() {
    const page = await open(composing());
    const box = page.getByLabel("Ask about this branch");
    const send = page.getByRole("button", { name: "Ask", exact: true });
    await page.waitForFunction(
      () => document.activeElement?.tagName === "TEXTAREA"
    );
    assert.ok(await send.isDisabled());
    await box.press("Enter");
    await box.press("Shift+Enter");
    assert.equal(await box.inputValue(), "\n");
    assert.deepEqual(await sent(page), []);
    await box.fill("Why?");
    await box.dispatchEvent("keydown", { key: "Enter", isComposing: true });
    await box.dispatchEvent("keydown", { key: "Escape", isComposing: true });
    assert.deepEqual(await sent(page), []);
    await box.press("Enter");
    assert.deepEqual(await sent(page), [
      { _tag: "RequestedSubmit", draft: "Why?" },
    ]);
    await page.close();

    const again = await open(composing({ initialDraft: "Seeded" }));
    await again.getByRole("button", { name: "Ask", exact: true }).click();
    assert.deepEqual(await sent(again), [
      { _tag: "RequestedSubmit", draft: "Seeded" },
    ]);
    await again.close();
  },

  async "Composer Escape cancels from any of its controls"() {
    for (const target of ["textarea", ".options-toggle", ".model", ".quiet"]) {
      const page = await open(composing());
      if (target === ".model") await page.locator(".options-toggle").click();
      await page.locator(target).press("Escape");
      assert.deepEqual(await sent(page), [{ _tag: "RequestedCancel" }], target);
      assert.equal(
        await page.locator("body").getAttribute("data-escape"),
        "true"
      );
      await page.close();
    }
  },

  async "Composer options follow the parent's provider, model and write"() {
    const page = await open(composing());
    const toggle = page.locator(".options-toggle");
    assert.equal(await page.locator(".model").count(), 0);
    await toggle.click();
    assert.equal(await toggle.getAttribute("aria-expanded"), "true");
    const model = page.getByLabel("Model");
    // Typing mid-string round-trips through the parent without moving the caret.
    await model.evaluate((el: HTMLInputElement) => {
      el.focus();
      el.setSelectionRange(1, 1);
    });
    await model.pressSequentially("XY");
    assert.equal(await model.inputValue(), "gXYpt");
    await page.locator(".write input").check();
    assert.match(await toggle.innerText(), /New worktree/);
    assert.equal(await toggle.getAttribute("class"), "options-toggle writable");
    await page.getByRole("radio", { name: "OpenCode Go" }).click();
    assert.ok(await page.locator(".write input").isDisabled());
    assert.ok(!(await page.locator(".write input").isChecked()));
    assert.equal(
      await model.getAttribute("placeholder"),
      "muse-ember-1.1-free"
    );
    assert.equal(
      await page
        .getByRole("radio", { name: "OpenCode Go" })
        .getAttribute("aria-checked"),
      "true"
    );
    await page.close();
  },

  async "Composer submits from the model field"() {
    const page = await open(composing({ initialDraft: "Why?" }));
    await page.locator(".options-toggle").click();
    await page.getByLabel("Model").press("Enter");
    assert.deepEqual(await sent(page), [
      { _tag: "RequestedSubmit", draft: "Why?" },
    ]);
    await page.close();
  },

  async "Composer asks for a prompt only while its preview is open"() {
    const page = await open(composing());
    const box = page.locator(".composer textarea");
    await box.fill("One");
    await page.locator(".options-toggle").click();
    assert.equal(await page.locator("details pre").count(), 0);
    await page.getByText("Preview prompt").click();
    await page.locator("details pre").waitFor();
    assert.equal(
      await page.locator("details pre").textContent(),
      "codex false: One"
    );
    await box.fill("Two");
    await settle(page);
    assert.equal(
      await page.locator("details pre").textContent(),
      "codex false: Two"
    );
    await page.locator(".options-toggle").click();
    assert.deepEqual(await sent(page), [
      { _tag: "ToggledPreview", open: true },
      { _tag: "ToggledPreview", open: false },
    ]);
    await page.locator(".options-toggle").click();
    assert.equal(
      await page.locator("details").getAttribute("open"),
      null,
      "preview reopened"
    );
    await page.close();
  },

  async "Composer shows the request it was given"() {
    const page = await open(
      composing({
        mode: "combine",
        picked: [
          { id: "a", label: "First" },
          { id: "b", label: "Second" },
        ],
        initialDraft: "Together",
      })
    );
    assert.deepEqual(await page.locator(".picked li").allTextContents(), [
      "First",
      "Second",
    ]);
    await page.getByLabel("Combine 2 blocks").waitFor();
    await page.evaluate(() =>
      window.replace({
        composer: { ...window.scene.composer!, picked: [] },
      })
    );
    await settle(page);
    assert.ok(await page.locator(".composer .send").isDisabled());
    await page.locator(".composer textarea").press("Enter");
    assert.deepEqual(await sent(page), []);
    await page.close();

    const state = await open(
      composing({
        quote: "quoted",
        playground: { mode: "explain", values: [["weight", "6"]] },
      })
    );
    assert.equal(await state.locator("blockquote.quote").innerText(), "quoted");
    await state.locator(".snapshot summary").click();
    assert.match(await state.locator(".snapshot dl").innerText(), /weight\s*6/);
    await state.getByRole("button", { name: "Remove state" }).click();
    await state.locator(".source-only").waitFor();
    await state.close();
  },

  async "Composer moved to a new topic keeps its draft and takes focus"() {
    const page = await open(composing());
    await page.locator(".composer textarea").fill("Half a question");
    await page.locator("#outside").focus();
    await page.evaluate(() =>
      window.replace({
        composer: {
          ...window.scene.composer!,
          mode: "new",
          target: "other",
          recovered: true,
        },
      })
    );
    await page.getByRole("status").waitFor();
    await settle(page);
    assert.equal(
      await page.getByLabel("New topic").inputValue(),
      "Half a question"
    );
    assert.equal(await focused(page), "New topic");
    await page.close();
  },

  async "Ask options opens beside its button, over the toolbar's styles"() {
    const page = await open({ ask: { block } });
    const button = await askButton(page);
    const menu = page.locator(".ask-menu");
    assert.equal(await menu.count(), 0);
    await button.click();
    await menu.waitFor();
    await settle(page);
    assert.equal(await button.getAttribute("aria-expanded"), "true");
    const box = (await menu.boundingBox())!;
    const at = (await button.boundingBox())!;
    assert.ok(Math.abs(box.y - (at.y + at.height + 4)) < 2, "not below");
    assert.ok(box.x >= 0 && box.x + box.width <= 900);
    const item = menu.getByRole("button", { name: /Test me/ });
    assert.ok((await item.boundingBox())!.height > 40, "toolbar height leaked");
    assert.equal(
      await page.evaluate(() => document.activeElement?.textContent),
      "Make a playgroundChange an input and see what happens"
    );
    await page.keyboard.press("ArrowUp");
    assert.match(
      await page.evaluate(() => document.activeElement!.textContent!),
      /^Summarize/
    );
    await page.keyboard.press("ArrowDown");
    assert.match(
      await page.evaluate(() => document.activeElement!.textContent!),
      /^Make a playground/
    );
    await button.click();
    await settle(page);
    assert.equal(await menu.count(), 0, "second click left the menu open");
    await page.close();
  },

  async "Ask options closes on Escape, outside clicks, scroll and resize"() {
    const page = await open({ ask: { block } });
    const button = await askButton(page);
    const menu = page.locator(".ask-menu");
    await button.press("Enter");
    await menu.waitFor();
    await settle(page);
    await page.keyboard.press("Escape");
    await menu.waitFor({ state: "detached" });
    assert.equal(await focused(page), "Ask options");
    assert.equal(
      await page.locator("body").getAttribute("data-escape"),
      "true"
    );
    await (await askButton(page)).click();
    await menu.waitFor();
    await page.mouse.click(850, 650);
    await menu.waitFor({ state: "detached" });
    await (await askButton(page)).click();
    await menu.waitFor();
    await settle(page);
    await page.evaluate(() => dispatchEvent(new Event("scroll")));
    await menu.waitFor({ state: "detached" });
    await (await askButton(page)).click();
    await menu.waitFor();
    await settle(page);
    await page.setViewportSize({ width: 800, height: 600 });
    await menu.waitFor({ state: "detached" });
    assert.deepEqual(await log(page), []);
    await page.close();
  },

  async "Ask options scrolls in a short window without closing"() {
    const page = await open({ ask: { block } }, { width: 360, height: 230 });
    await (await askButton(page)).click();
    const menu = page.locator(".ask-menu");
    await menu.waitFor();
    await settle(page);
    const box = (await menu.boundingBox())!;
    assert.ok(box.y >= 0 && box.y + box.height <= 230, "menu left the screen");
    assert.ok(box.x >= 0 && box.x + box.width <= 360);
    assert.ok(
      await menu.evaluate((el) => el.scrollHeight > el.clientHeight),
      "the case needs an overflowing menu"
    );
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel(0, 400);
    for (let i = 0; i < 6; i++) await page.keyboard.press("ArrowDown");
    await settle(page);
    assert.equal(await menu.count(), 1);
    await page.close();
  },

  async "Ask options reports the chosen activity and closes"() {
    const page = await open({ ask: { block } });
    await (await askButton(page)).click();
    await page.getByRole("button", { name: /Brainstorm/ }).click();
    assert.deepEqual(await log(page), [
      { _tag: "RequestedExplore", id: "a", activity: "brainstorm" },
    ]);
    assert.equal(await page.locator(".ask-menu").count(), 0);
    assert.equal(await focused(page), "Ask options");
    await page.close();
  },

  async "Ask options on a passage rewrites it and clears the selection"() {
    const page = await open({
      ask: { block, quote: "this passage", offset: 7 },
    });
    await page.locator("#passage").selectText();
    await (await askButton(page)).click();
    await page.locator(".ask-menu").waitFor();
    await settle(page);
    assert.equal(
      await page.evaluate(() => getSelection()!.toString()),
      "Select this passage",
      "opening the menu dropped the selection"
    );
    assert.equal(
      await page
        .locator(".ask-menu")
        .evaluate((el) => getComputedStyle(el).whiteSpace),
      "normal"
    );
    await page.getByRole("button", { name: /Rewrite/ }).click();
    assert.deepEqual(await log(page), [
      {
        _tag: "RequestedRewrite",
        id: "a",
        mode: "rewrite",
        quote: "this passage",
        offset: 7,
      },
    ]);
    assert.equal(await page.evaluate(() => getSelection()!.toString()), "");
    await page.close();
  },

  async "Ask options hides edits a block cannot take"() {
    for (const [changed, offered] of [
      [{}, ["Rewrite…", "Summarize"]],
      [{ state: "running" }, []],
      [{ text: "" }, []],
      [{ summary: "s", collapsed: true }, []],
      [{ kind: "question" }, []],
      [{ kind: "question", children: ["b"] }, ["Summarize"]],
    ] as const) {
      const page = await open({
        ask: { block: { ...block, ...changed } as Block },
      });
      await (await askButton(page)).click();
      await page.locator(".ask-menu").waitFor();
      const names = await page.locator(".ask-menu button span").allInnerTexts();
      assert.deepEqual(
        names.slice(3).map((name) => name.split("\n")[0]),
        [...offered],
        JSON.stringify(changed)
      );
      await page.close();
    }
  },
};

const only = process.argv[2];
let failed = 0;
try {
  for (const [name, run] of Object.entries(cases)) {
    if (only && !name.includes(only)) continue;
    errors.length = 0;
    try {
      await run();
      assert.deepEqual(errors, []);
      console.log("ok   " + name);
    } catch (error) {
      failed++;
      console.log("FAIL " + name);
      console.log(error instanceof Error ? error.message : error);
      if (errors.length) console.log(errors);
      for (const context of browser.contexts()) await context.close();
    }
  }
} finally {
  await browser.close();
  await vite.close();
}
if (failed) process.exitCode = 1;
