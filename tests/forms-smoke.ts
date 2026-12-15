// Native focus, selection, IME, layout and form defaults on the built app.
// Component messages and state transitions run on TestHost in forms.test.ts.
import assert from "node:assert/strict";

import { insert, type Tree } from "../src/domain/tree.ts";
import { launchBrowser } from "./browser.ts";
import { disposableFolio } from "./disposable.ts";

const browser = await launchBrowser();
try {
  const folio = await disposableFolio();
  try {
    const tree: Tree = { blocks: {}, roots: [] };
    insert(tree, "root", "Topic", undefined, "root");
    insert(tree, "note", "One", "root", "first");
    insert(tree, "answer", "Select this passage", "root", "second");
    insert(tree, "note", "```js\nab\n```", "root", "code");
    folio.store.save({ tree, revision: 0 });
    const page = await browser.newPage({
      viewport: { width: 1280, height: 800 },
    });
    page.setDefaultTimeout(5000);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(folio.origin);
    const note = page.locator('[data-block="first"]');
    const answer = page.locator('[data-block="second"]');
    const editor = page.locator("textarea.edit:focus");
    const caret = (position: number) =>
      page.waitForFunction((at) => {
        const input = document.activeElement;
        return (
          input instanceof HTMLTextAreaElement &&
          input.selectionStart === at &&
          input.selectionEnd === at
        );
      }, position);
    // Growing and handing off the field must preserve the caret and draft.
    await note.locator(".text").click();
    await caret(3);
    const short = (await editor.boundingBox())!.height;
    await editor.press("Shift+Enter");
    await editor.press("Shift+Enter");
    await page.keyboard.type("two");
    assert.equal(await editor.inputValue(), "One\n\ntwo");
    // Growth follows the Effect UI render, after the native input event.
    await page.waitForFunction((height) => {
      const field = document.querySelector("textarea.edit:focus");
      return field && field.getBoundingClientRect().height > height * 2;
    }, short);
    await editor.press("Enter");
    await note.locator(".text").waitFor();
    await editor.waitFor();
    assert.equal(await editor.inputValue(), "");

    // Chromium supplies the composition range. A synthetic key must not
    // prematurely settle the editor while the input method owns the text.
    const ime = await page.context().newCDPSession(page);
    for (const text of ["に", "にほ"])
      await ime.send("Input.imeSetComposition", {
        text,
        selectionStart: text.length,
        selectionEnd: text.length,
      });
    for (const key of ["Enter", "Tab", "Escape"])
      await editor.dispatchEvent("keydown", { key, isComposing: true });
    await ime.send("Input.insertText", { text: "日本" });
    assert.equal(await editor.inputValue(), "日本");
    await answer.locator(".text").click();
    await page.getByText("日本", { exact: true }).waitFor();
    console.log("Editor growth, focus hand-off, composition and blur passed");

    // Structured drafts place the caret after the inserted indentation.
    const code = page.locator('[data-block="code"]');
    await code.locator(".text").click();
    await editor.evaluate((el: HTMLTextAreaElement) =>
      el.setSelectionRange(7, 7)
    );
    await editor.press("Tab");
    await caret(9);
    assert.equal(await editor.inputValue(), "```js\na  b\n```");
    await editor.evaluate((el: HTMLTextAreaElement) =>
      el.setSelectionRange(6, 10)
    );
    await editor.press("Tab");
    await caret(8);
    await editor.press("Enter");
    assert.equal(await editor.inputValue(), "```js\n  \n\n```");
    await editor.press("ControlOrMeta+Enter");
    await code.locator(".text").waitFor();
    console.log("Structured editing and caret placement passed");

    // Popover position, focus and native light dismissal need a real browser.
    const trigger = answer.locator(".ask-options");
    const menu = answer.locator(".ask-menu");
    const open = async () => {
      await answer.hover();
      await trigger.click();
      await menu.locator("button:focus").waitFor();
    };
    await open();
    const box = (await menu.boundingBox())!;
    const at = (await trigger.boundingBox())!;
    assert.ok(Math.abs(box.y - (at.y + at.height + 4)) < 2);
    assert.ok(box.x >= 0 && box.x + box.width <= 1280);
    const item = menu.getByRole("button", { name: /Test me/ });
    assert.ok((await item.boundingBox())!.height >= 36);
    await page.keyboard.press("ArrowUp");
    assert.match(
      await menu.locator("button:focus").innerText(),
      /^Delete block/
    );
    await page.keyboard.press("ArrowDown");
    assert.match(await menu.locator("button:focus").innerText(), /^Ask/);
    await page.mouse.click(1200, 720);
    await menu.waitFor({ state: "detached" });
    await open();
    await page.setViewportSize({ width: 1180, height: 720 });
    await menu.waitFor({ state: "detached" });
    await open();
    await page.evaluate(() => dispatchEvent(new Event("scroll")));
    await menu.waitFor({ state: "detached" });
    console.log("Menu layout, keyboard focus and dismissal passed");

    const passage = answer.locator(".text p");
    await passage.selectText();
    await page.locator(".pick .ask-options").click();
    const actions = page.locator(".pick .ask-menu");
    await page.locator(".pick .ask-menu:focus").waitFor();
    await page.keyboard.press("ArrowUp");
    assert.match(
      await actions.locator("button:focus").innerText(),
      /Summarize/
    );
    await page.keyboard.press("ArrowDown");
    assert.match(
      await actions.locator("button:focus").innerText(),
      /Make a playground/
    );
    assert.equal(
      await page.evaluate(() => getSelection()?.toString()),
      "Select this passage"
    );
    await page.getByRole("button", { name: /Rewrite…/ }).click();
    await page.locator(".composer textarea:focus").waitFor();
    assert.equal(await page.evaluate(() => getSelection()?.toString()), "");
    assert.equal(
      await page.locator(".composer .quote").textContent(),
      "Select this passage"
    );
    await page.keyboard.press("Escape");
    await page.locator(".composer").waitFor({ state: "detached" });

    // A human revision and its agent source are both inspectable.
    assert.equal(await answer.getAttribute("data-author"), "agent");
    await answer.locator(".text").click();
    await editor.fill("A human revision");
    await editor.blur();
    await answer.getByText("A human revision", { exact: true }).waitFor();
    assert.equal(await answer.getAttribute("data-author"), "human");
    await open();
    await menu.getByText("Version history").click();
    const versions = page.getByRole("dialog", { name: "Version history" });
    await versions.getByText("Select this passage", { exact: true }).waitFor();
    await versions.getByRole("button", { name: "Restore version" }).click();
    await versions.waitFor({ state: "detached" });
    await answer.getByText("Select this passage", { exact: true }).waitFor();
    assert.equal(await answer.getAttribute("data-author"), "agent");

    // The controlled model field round-trips through the real parent.
    await open();
    await answer.locator('[data-action="ask"]').click();
    const draft = page.locator(".composer textarea");
    await draft.fill("Why?");
    await draft.press("Shift+Enter");
    assert.equal(await draft.inputValue(), "Why?\n");
    await page.locator(".composer .options-toggle").click();
    const model = page.getByLabel("Model", { exact: true });
    await model.fill("gpt");
    await model.evaluate((el: HTMLInputElement) => el.setSelectionRange(1, 1));
    await model.pressSequentially("XY");
    assert.equal(await model.inputValue(), "gXYpt");
    await model.press("Enter");
    const call = await folio.agent();
    assert.match(call.prompt, /Why\?/);
    call.reply("Answer");
    await page.getByText("Answer", { exact: true }).waitFor();
    assert.deepEqual(errors, []);
    console.log("Selection, controlled caret and implicit form submit passed");
  } finally {
    await folio.close();
  }
} finally {
  await browser.close();
}
