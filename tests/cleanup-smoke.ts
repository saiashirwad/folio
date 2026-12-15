import assert from "node:assert/strict";
import { copyFileSync } from "node:fs";
import { join } from "node:path";

import type { Page } from "playwright";

import { themes } from "../src/client/web/chrome/themes.ts";
import { defaults, themeNames } from "../src/domain/preferences.ts";
import { insert, type Tree } from "../src/domain/tree.ts";
import { launchBrowser } from "./browser.ts";
import { disposableFolio } from "./disposable.ts";

const browser = await launchBrowser();
const cleanups: (() => Promise<void>)[] = [];

function sample() {
  const tree: Tree = { blocks: {}, roots: [] };
  insert(tree, "root", "Topic", undefined, "root");
  insert(tree, "answer", "[A link](https://example.invalid/)", "root", "link");
  insert(tree, "answer", "Second paragraph", "root", "second");
  insert(tree, "answer", "Nested paragraph", "second", "nested");
  insert(tree, "question", "A follow-up", "second", "question").children = [];
  insert(tree, "answer", "Its reply", "question", "reply");
  insert(tree, "answer", "Last paragraph", "root", "last");
  return tree;
}

async function open(tree: Tree, { malformed = false, height = 850 } = {}) {
  const folio = await disposableFolio();
  cleanups.push(() => folio.close());
  const { store, origin, project } = folio;
  copyFileSync("public/icon-192.png", join(project, "50%off.png"));
  if (!malformed) store.save({ tree, revision: 0 });
  const context = await browser.newContext({
    viewport: { width: 1280, height },
    serviceWorkers: "block",
  });
  const page = await context.newPage();
  page.setDefaultTimeout(4000);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  // A corrupt snapshot cannot be saved through the host's graph validation.
  if (malformed)
    await page.route("**/workspace*", (r) =>
      r.fulfill({ json: { epoch: "mock", tree, revision: 1 } })
    );
  await page.goto(origin);
  return {
    page,
    errors,
    origin,
    tree: () => store.read().tree!,
    agent: () => folio.agent(),
    // Another device saves a new tree.
    remote: (change: (t: Tree) => void) => {
      const { tree: current, revision } = store.read();
      const next = structuredClone(current!);
      change(next);
      assert.ok(store.save({ tree: next, revision }));
    },
  };
}
const row = (page: Page, id: string) => page.locator(`[data-block="${id}"]`);
const count = (tree: Tree) => Object.keys(tree.blocks).length;
const settle = (page: Page) => page.waitForTimeout(250);
async function until(check: () => boolean | Promise<boolean>, what: string) {
  for (let i = 0; i < 60; i++) {
    if (await check()) return;
    await new Promise((done) => {
      setTimeout(done, 50);
    });
  }
  assert.fail(what);
}
function detach(t: Tree, id: string) {
  for (const b of Object.values(t.blocks))
    b.children = b.children.filter((k) => k !== id);
}

const checks: Record<string, () => Promise<void>> = {
  async "wrapped passage highlights and Ask follow all light and dark palettes"() {
    const tree = sample();
    tree.blocks.second.text =
      "A selection can wrap onto another line without the toolbar covering the words. ".repeat(
        3
      );
    const { page, errors } = await open(tree);
    await page.setViewportSize({ width: 530, height: 850 });
    const paragraph = row(page, "second").locator(".text p");
    await paragraph.waitFor();
    const highlights = new Set<string>();
    const toolbars = new Set<string>();
    for (const mode of ["light", "dark"] as const) {
      for (const name of themeNames) {
        await page.evaluate(
          (prefs) => {
            const key = "folio:preferences:v1";
            localStorage.setItem(key, JSON.stringify(prefs));
            dispatchEvent(new StorageEvent("storage", { key }));
          },
          { ...defaults, mode, light: name, dark: name }
        );
        await page.waitForFunction(
          (accent) =>
            document.documentElement.style.getPropertyValue("--accent") ===
            accent,
          themes[name][mode].accent
        );
        await paragraph.selectText();
        const pick = page.locator(".pick");
        await pick.waitFor();
        const toolbar = (await pick.boundingBox())!;
        const range = await page.evaluate(() => {
          const rect = getSelection()!.getRangeAt(0).getBoundingClientRect();
          return { top: rect.top, bottom: rect.bottom };
        });
        assert.ok(range.bottom - range.top > 40);
        assert.ok(
          toolbar.y + toolbar.height < range.top || toolbar.y > range.bottom
        );
        highlights.add(
          await paragraph.evaluate(
            (el) => getComputedStyle(el, "::selection").backgroundColor
          )
        );
        const panel = await pick.evaluate((el) => {
          const style = getComputedStyle(el);
          const ctx = document.createElement("canvas").getContext("2d")!;
          const brightness = (color: string) => {
            ctx.fillStyle = color;
            ctx.fillRect(0, 0, 1, 1);
            const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
            return (r + g + b) / 3;
          };
          return {
            background: style.backgroundColor,
            difference:
              brightness(style.color) - brightness(style.backgroundColor),
          };
        });
        assert.ok(panel.difference > 110, name + " " + mode);
        toolbars.add(panel.background);
        await page.keyboard.press("Escape");
        await pick.waitFor({ state: "hidden" });
      }
    }
    assert.equal(highlights.size, themeNames.length * 2);
    assert.equal(toolbars.size, themeNames.length * 2);
    assert.deepEqual(errors, []);
  },
  async "plain notes reveal the outline only for a highlighted branch without moving text"() {
    const fixture = sample();
    insert(fixture, "note", "A parent note", "root", "parent");
    insert(fixture, "note", "An ordinary note", "parent", "leaf");
    const { page, errors } = await open(fixture);
    const parent = row(page, "parent");
    const leaf = row(page, "leaf");
    const text = parent.locator(".text p");
    const guide = page.locator('[data-block="parent"] + .kids > .guide');
    const fold = parent.locator("button.fold");
    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme });
      for (const width of [1280, 390]) {
        await page.setViewportSize({ width, height: 850 });
        await text.hover();
        await settle(page);
        const before = await text.boundingBox();
        assert.ok(await guide.isHidden());
        assert.equal(
          await fold.evaluate((el) => getComputedStyle(el).opacity),
          "0"
        );
        assert.ok(
          await page
            .locator(".zoom-block")
            .evaluateAll((els) =>
              els.every((el) => getComputedStyle(el).opacity === "0")
            )
        );
        await text.selectText();
        await guide.waitFor();
        assert.equal(
          await fold.evaluate((el) => getComputedStyle(el).opacity),
          "1"
        );
        assert.deepEqual(await text.boundingBox(), before);
        await leaf.locator(".text p").selectText();
        await guide.waitFor({ state: "hidden" });
        assert.equal(await leaf.locator("button.fold").count(), 0);
        assert.equal(
          await leaf
            .locator(".zoom-block")
            .evaluate((el) => getComputedStyle(el).opacity),
          "0"
        );
        await page.keyboard.press("Escape");
        await page.locator(".pick").waitFor({ state: "hidden" });
      }
    }
    await fold.click();
    await leaf.waitFor({ state: "detached" });
    await text.hover();
    assert.equal(
      await fold.evaluate((el) => getComputedStyle(el).opacity),
      "0"
    );
    await text.selectText();
    await parent.locator("[aria-expanded=false].fold").waitFor();
    await fold.click();
    await leaf.waitFor();
    assert.deepEqual(errors, []);
  },
  async "menu deletion restores a nested branch with one undo and no confirmation"() {
    const { page, tree, errors } = await open(sample());
    const dialogs: string[] = [];
    page.on("dialog", (dialog) => {
      dialogs.push(dialog.message());
      void dialog.dismiss();
    });
    const branch = row(page, "second");
    await branch.hover();
    await branch.locator(".ask-options").click();
    await page.getByRole("button", { name: "Delete block" }).click();
    await branch.waitFor({ state: "detached" });
    await until(() => !tree().blocks.reply, "delete full branch");
    await page.keyboard.press("ControlOrMeta+z");
    await branch.waitFor();
    await until(() => !!tree().blocks.reply, "restore grandchildren");
    assert.deepEqual(tree().blocks.second.children, ["nested", "question"]);
    await page.keyboard.press("ControlOrMeta+Shift+z");
    await until(() => !tree().blocks.second, "redo menu deletion");
    assert.deepEqual(dialogs, []);
    assert.deepEqual(errors, []);
  },
  async "undo crosses from typing into structure and redo recovers the unsaved draft"() {
    const { page, tree, errors } = await open(sample());
    await row(page, "last").locator(".text").click();
    const field = page.locator("textarea.edit:focus");
    await field.press("Enter");
    await row(page, "last").locator(".text").waitFor();
    await field.pressSequentially("Draft");
    await field.press("ControlOrMeta+z");
    assert.equal(await field.inputValue(), "");
    await field.press("ControlOrMeta+z");
    await field.waitFor({ state: "detached" });
    await until(
      () => tree().blocks.root.children.at(-1) === "last",
      "undo Enter"
    );
    await page.keyboard.press("ControlOrMeta+Shift+z");
    await until(
      () => tree().blocks.root.children.at(-1) !== "last",
      "redo Enter"
    );
    await page.keyboard.press("ControlOrMeta+Shift+z");
    await field.waitFor();
    assert.equal(await field.inputValue(), "Draft");
    assert.deepEqual(errors, []);
  },
  async "outline undo and redo work immediately after Enter and leave typing to the textarea"() {
    const { page, tree, errors } = await open(sample());
    await row(page, "last").locator(".text").click();
    const field = page.locator("textarea.edit:focus");
    await field.press("Enter");
    await row(page, "last").locator(".text").waitFor();
    await field.press("ControlOrMeta+z");
    await field.waitFor({ state: "detached" });
    await until(
      () => tree().blocks.root.children.at(-1) === "last",
      "undo Enter"
    );
    await page.keyboard.press("Control+Shift+z");
    await until(
      () => tree().blocks.root.children.at(-1) !== "last",
      "redo Enter"
    );
    const note = tree().blocks.root.children.at(-1)!;
    await row(page, note).locator(".text").click();
    await field.pressSequentially("Typed");
    await field.press("ControlOrMeta+z");
    assert.equal(await field.inputValue(), "");
    await field.press("ControlOrMeta+Shift+z");
    assert.equal(await field.inputValue(), "Typed");
    await field.blur();
    await until(
      () => tree().blocks[note]?.text === "Typed",
      "save typed draft"
    );
    await page.keyboard.press("Control+z");
    await until(() => !tree().blocks[note], "undo insertion and text together");
    await page.keyboard.press("Control+Shift+z");
    await until(
      () => tree().blocks[note]?.text === "Typed",
      "redo insertion and text together"
    );
    assert.deepEqual(errors, []);
  },
  async "note indentation and keyboard order agree across mixed children"() {
    const fixture = sample();
    insert(fixture, "note", "nice", "second", "parent");
    insert(fixture, "note", "wowsers", "parent", "tabbed").indented = true;
    insert(fixture, "note", "p", "parent", "plain");
    const { page, tree, errors } = await open(fixture);
    const text = (id: string) => row(page, id).locator(".text");
    const left = (id: string) =>
      text(id).evaluate((el) => el.getBoundingClientRect().left);
    for (const [width, step] of [
      [390, 12],
      [1280, 18],
    ]) {
      await page.setViewportSize({ width, height: 850 });
      await settle(page);
      assert.equal(await left("tabbed"), await left("plain"));
      assert.equal((await left("plain")) - (await left("parent")), step);
      assert.equal((await left("parent")) - (await left("second")), step);
    }
    await text("tabbed").click();
    const editor = page.locator("textarea.edit:focus");
    await editor.press("Enter");
    await text("tabbed").waitFor();
    await editor.fill("new sibling");
    await editor.press("Shift+Enter");
    await editor.press("ArrowUp");
    assert.equal(await editor.inputValue(), "new sibling\n");
    await editor.press("ArrowDown");
    assert.equal(await editor.inputValue(), "new sibling\n");
    await editor.fill("new sibling");
    await editor.press("ArrowDown");
    await row(page, "plain").locator("textarea:focus").waitFor();
    await editor.press("ArrowUp");
    await text("plain").waitFor();
    assert.equal(await editor.inputValue(), "new sibling");
    await until(() => {
      const { blocks } = tree();
      return blocks[blocks.parent.children[1]].text === "new sibling";
    }, "missing child edit");
    const saved = tree();
    const [before, first, after] = saved.blocks.parent.children;
    assert.deepEqual([before, after], ["tabbed", "plain"]);
    assert.equal(saved.blocks[first].text, "new sibling");
    assert.deepEqual(errors, []);
  },

  async "Shift+Tab promotes the edited branch and Enter continues at its new level"() {
    const fixture = sample();
    insert(fixture, "note", "Parent", "last", "parent");
    insert(fixture, "note", "Move me", "parent", "branch");
    insert(fixture, "note", "Descendant", "branch", "leaf");
    insert(fixture, "note", "Stay here", "parent", "stay");
    insert(fixture, "note", "After", "last", "after");
    const { page, tree, errors } = await open(fixture);
    const branch = row(page, "branch");
    await branch.locator(".text").click();
    const field = branch.locator("textarea:focus");
    await field.fill("Moved");
    await field.press("Shift+Tab");
    await until(
      () => tree().blocks.last.children[1] === "branch",
      "branch was not promoted"
    );
    assert.equal(await field.inputValue(), "Moved");
    await page.keyboard.type(" up");
    await field.press("Enter");
    await branch.locator(".text").waitFor();
    const next = page.locator("textarea.edit:focus");
    await next.fill("New sibling");
    await next.blur();
    await until(() => {
      const { blocks } = tree();
      return (
        blocks.last.children.map((id) => blocks[id].text).join() ===
        "Parent,Moved up,New sibling,After"
      );
    }, "typing did not continue at the parent level");
    assert.deepEqual(tree().blocks.branch.children, ["leaf"]);
    assert.deepEqual(tree().blocks.parent.children, ["stay"]);
    assert.deepEqual(errors, []);
  },
  async "deep notes show Tab and repeated Enter stays at the same level"() {
    const fixture = sample();
    let parent = "second";
    for (const id of ["one", "two", "three", "four"]) {
      insert(fixture, "note", id, parent, id);
      parent = id;
    }
    const { page, tree } = await open(fixture);
    const editor = page.locator("textarea.edit:focus");
    const four = row(page, "four");
    await four.locator(".text").click();
    await editor.press("Enter");
    await four.locator(".text").waitFor();
    const x = () =>
      editor.evaluate((el) => el.closest(".row")!.getBoundingClientRect().left);
    const start = await x();
    await editor.press("Tab");
    await until(
      async () => (await x()) >= start + 10,
      "Tab should visibly indent under four"
    );
    const nested = await x();
    await editor.fill("five");
    await editor.press("Enter");
    await page.getByText("five", { exact: true }).waitFor();
    assert.equal(await x(), nested);
    await editor.fill("six");
    await editor.blur();
    await until(() => {
      const { blocks } = tree();
      return (
        blocks.four.children.map((id) => blocks[id].text).join() === "five,six"
      );
    }, "Enter made a child instead of a sibling");
  },
  async "block drag deletes complete rows including blanks and preserves unselected children"() {
    const fixture = sample();
    insert(fixture, "note", "nice", "last", "nice");
    insert(fixture, "note", "", "nice", "blank");
    insert(fixture, "note", "testing", "nice", "testing");
    insert(fixture, "note", "keep", "testing", "keep");
    const { page, tree, errors } = await open(fixture);
    await row(page, "keep").waitFor();
    await page.evaluate(() => document.fonts.ready);
    const point = (id: string) =>
      row(page, id)
        .locator(".text p")
        .evaluate((el) => {
          const r = document.createRange();
          r.selectNodeContents(el);
          const box = r.getBoundingClientRect();
          return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
        });
    for (const key of ["Backspace", "Delete"]) {
      const a = await point("testing");
      const b = await point("nice");
      const [from, to] = key === "Backspace" ? [a, b] : [b, a];
      await page.mouse.move(from.x, from.y);
      await page.mouse.down();
      await page.mouse.move(to.x, to.y, { steps: 8 });
      await page.mouse.up();
      await page.locator("[data-range]").first().waitFor();
      assert.deepEqual(
        await page
          .locator("[data-range]")
          .evaluateAll((els) => els.map((el) => el.getAttribute("data-block"))),
        ["nice", "blank", "testing"]
      );
      const menu = (await page.locator(".pick").boundingBox())!;
      const surface = (await page.locator(".block-range").boundingBox())!;
      const first = (await row(page, "nice").boundingBox())!;
      const last = (await row(page, "testing").boundingBox())!;
      assert.ok(last.x > first.x);
      assert.equal(surface.x, first.x);
      assert.equal(surface.y, first.y);
      assert.equal(surface.width, first.width);
      assert.equal(surface.y + surface.height, last.y + last.height);
      assert.ok(menu.y + menu.height < surface.y);
      assert.ok(Math.abs(menu.x + menu.width - surface.x - surface.width) < 3);
      await page.keyboard.press(key);
      await row(page, "nice").waitFor({ state: "detached" });
      await page.locator(".block-range").waitFor({ state: "hidden" });
      assert.equal(await page.getByRole("dialog").count(), 0);
      await until(
        () => tree().blocks.last.children[0] === "keep",
        "surviving child not promoted"
      );
      assert.equal(tree().blocks.blank, undefined);
      await page.keyboard.press("Control+z");
      await row(page, "nice").waitFor();
      await until(
        () => tree().blocks.testing?.children[0] === "keep",
        "undo failed"
      );
      assert.deepEqual(tree().blocks.nice.children, ["blank", "testing"]);
    }
    assert.deepEqual(errors, []);
  },

  async "a whole row selection offers AI actions and inline replacement with undo"() {
    const fixture = sample();
    insert(fixture, "note", "First choice", "last", "n1");
    insert(fixture, "note", "Second choice", "last", "n2");
    insert(fixture, "note", "Untouched", "last", "n3");
    const { page, agent, tree, errors } = await open(fixture);
    const select = async () => {
      const point = async (id: string) => {
        const box = (await row(page, id).locator(".text p").boundingBox())!;
        return [box.x + 20, box.y + box.height / 2] as const;
      };
      await page.mouse.move(...(await point("n1")));
      await page.mouse.down();
      await page.mouse.move(...(await point("n2")), { steps: 6 });
      await page.mouse.up();
      await page.locator(".pick").waitFor();
    };
    await select();
    await page.keyboard.type("Combined");
    await page.locator("textarea.edit:focus").blur();
    await until(
      () => tree().blocks.n1.text === "Combined" && !tree().blocks.n2,
      "inline replacement"
    );
    await page.keyboard.press("Control+z");
    await until(
      () => tree().blocks.n1.text === "First choice" && !!tree().blocks.n2,
      "undo replacement"
    );
    await select();
    await page.locator(".pick .ask-options").click();
    const menu = page.locator(".pick .ask-menu");
    await menu.waitFor();
    const toolbar = (await page.locator(".pick").boundingBox())!;
    const panel = (await menu.boundingBox())!;
    assert.ok(Math.abs(panel.x + panel.width - toolbar.x - toolbar.width) < 1);
    assert.ok(
      panel.y + panel.height < toolbar.y || panel.y > toolbar.y + toolbar.height
    );
    assert.equal(await menu.locator("small").count(), 0);
    for (const name of [
      "Make a playground",
      "Test me",
      "Brainstorm",
      "Summarize",
      "Rewrite…",
    ])
      assert.ok((await menu.innerText()).includes(name));
    await menu.getByRole("button", { name: /Rewrite/ }).click();
    const composer = page.getByLabel("Rewrite selected blocks");
    await composer.fill("Shorten them");
    await composer.press("Enter");
    const call = await agent();
    assert.match(call.prompt, /Second choice/);
    assert.doesNotMatch(call.prompt, /Untouched/);
    call.reply('[{"index":0,"markdown":"One"},{"index":1,"markdown":"Two"}]');
    await row(page, "n2").getByText("Two", { exact: true }).waitFor();
    await row(page, "n1").getByRole("button", { name: "Undo rewrite" }).click();
    await row(page, "n2").getByText("Second choice").waitFor();
    assert.deepEqual(errors, []);
  },
  async "direct editing replaces just the selected Markdown and supports undo"() {
    const tree = sample();
    const source = "Read **this** and then **this**.";
    tree.blocks.second.text = source;
    const { page, tree: saved, errors } = await open(tree);
    const word = row(page, "second").locator("strong").last();
    const select = async () => {
      await word.evaluate((el) => {
        const range = document.createRange();
        range.selectNodeContents(el);
        getSelection()!.removeAllRanges();
        getSelection()!.addRange(range);
      });
      await page.locator(".pick").waitFor();
    };
    const editor = page.getByLabel("Edit block");
    await select();
    assert.equal(
      await page.locator(".pick").getByRole("button", { name: "Edit" }).count(),
      0
    );
    await page.keyboard.type("t");
    assert.equal(await editor.inputValue(), "Read **this** and then **t**.");
    await editor.press("ControlOrMeta+z");
    assert.equal(await editor.inputValue(), source);
    await editor.press("Escape");
    await select();
    await page.keyboard.press("Backspace");
    assert.equal(await editor.inputValue(), "Read **this** and then .");
    await editor.press("Escape");
    await select();
    await page.keyboard.type("there");
    await page.locator(".page").click({ position: { x: 5, y: 5 } });
    await until(
      () => saved().blocks.second.text === "Read **this** and then **there**.",
      "source replacement"
    );
    assert.equal(saved().blocks.second.history?.[0].text, source);
    await page.reload();
    await word.waitFor();
    assert.equal(await word.textContent(), "there");
    assert.deepEqual(errors, []);
  },
  async "direct editing across blocks continues at the selection and keeps both tails"() {
    const { page, tree } = await open(sample());
    await row(page, "nested").locator(".text p").waitFor();
    await page.evaluate(() => {
      const text = (id: string) =>
        document.querySelector('[data-block="' + id + '"] .text p')!
          .firstChild!;
      getSelection()!.setBaseAndExtent(text("nested"), 6, text("second"), 7);
    });
    await page.keyboard.type("test");
    const dialog = page.getByRole("dialog", { name: "Edit selected blocks" });
    const fields = dialog.getByRole("textbox");
    await until(
      async () => (await fields.first().inputValue()) === "Second test",
      "the mounted review field receives every buffered letter"
    );
    assert.equal(await fields.last().inputValue(), " paragraph");
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    assert.equal(tree().blocks.second.text, "Second paragraph");
  },
  async "direct editing across a partial delimiter requires manual Markdown review"() {
    const fixture = sample();
    const source = "A **bold word** with prose";
    fixture.blocks.second.text = source;
    const { page, tree } = await open(fixture);
    await row(page, "second")
      .locator("strong")
      .evaluate((el) => {
        getSelection()!.setBaseAndExtent(el.firstChild!, 2, el.nextSibling!, 5);
      });
    await page.keyboard.type("new");
    await until(
      async () =>
        (await page.getByLabel("Replacement to copy").inputValue()) === "new",
      "manual review retains the full replacement"
    );
    assert.equal(await page.getByLabel("Block 1").inputValue(), source);
    await page.keyboard.press("Escape");
    assert.equal(tree().blocks.second.text, source);
  },
  async "drag selection crosses nested code in either direction"() {
    const tree = sample();
    tree.blocks.nested.text = "```js\nconst alpha = 12;\nreturn alpha;\n```";
    const { page, errors } = await open(tree);
    const code = row(page, "nested").locator("pre code");
    await code.locator(".hljs-keyword").first().waitFor();
    await page.evaluate(() => document.fonts.ready);
    const point = (id: string, selector: string, end: boolean) =>
      row(page, id)
        .locator(selector)
        .evaluate((el, atEnd) => {
          const range = document.createRange();
          range.selectNodeContents(el);
          const rects = [...range.getClientRects()];
          const r = atEnd ? rects.at(-1)! : rects[0];
          return {
            x: atEnd ? r.right - 1 : r.left + 1,
            y: r.top + r.height / 2,
          };
        }, end);
    const top = await point("second", ".text p", false);
    const bottom = await point("nested", "pre code", true);
    const selected = () =>
      page.evaluate(() => getSelection()?.toString().trim());
    for (const [from, to] of [
      [bottom, top],
      [top, bottom],
    ] as const) {
      await page.mouse.move(from.x, from.y);
      await page.mouse.down();
      await page.mouse.move(from.x + (to.x - from.x) * 0.55, from.y, {
        steps: 6,
      });
      assert.ok(await selected());
      assert.equal(await page.locator(".pick").count(), 0);
      await page.mouse.move(to.x, to.y, { steps: 12 });
      await page.mouse.up();
      const ask = page.locator('[data-action="ask-quote"]');
      await ask.waitFor();
      const expected = "Second paragraph\n\nconst alpha = 12;\nreturn alpha;";
      assert.equal(await selected(), expected);
      if (from === bottom) {
        await page.keyboard.press("e");
        await page.locator("textarea.edit:focus").waitFor();
        assert.equal(await page.getByRole("dialog").count(), 0);
        await page.keyboard.press("Escape");
        await ask.waitFor({ state: "hidden" });
        assert.equal(await selected(), "");
      } else {
        await ask.click();
        const quote = page.locator(".composer .quote");
        await quote.waitFor();
        assert.equal(await quote.textContent(), expected);
      }
    }
    await page.keyboard.press("Escape");
    await page.locator(".composer").waitFor({ state: "hidden" });
    await page.mouse.move(bottom.x, bottom.y);
    await page.mouse.down();
    await page.mouse.move(top.x, top.y, { steps: 10 });
    await page.mouse.up();
    await page.locator(".pick .ask-options").click();
    const menu = page.locator(".pick .ask-menu");
    await menu.waitFor();
    assert.match(await menu.innerText(), /Make a playground/);
    assert.match(await menu.innerText(), /Rewrite/);
    assert.match(await menu.innerText(), /Summarize/);
    await menu.getByRole("button", { name: /Rewrite/ }).click();
    await page.getByLabel("Rewrite selected blocks").waitFor();
    assert.deepEqual(errors, []);
  },
  async "a drag holds back row menus by marking rows and never the page"() {
    const { page, errors } = await open(sample());
    // The cursor row offers its menu too. Leave its editor to get one.
    await row(page, "link").click();
    await page.getByLabel("Edit block").press("Escape");
    await page.locator('.row.active[data-block="link"] .ask-options').waitFor();
    // A page attribute would restyle every row of a long answer.
    await page.evaluate(() => {
      const state = window as unknown as { pageChanges: number };
      state.pageChanges = 0;
      new MutationObserver((records) => {
        state.pageChanges += records.length;
      }).observe(document.querySelector(".page")!, { attributes: true });
    });
    const quiet = () =>
      page.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>(".row[data-quiet]")].map(
          (el) => el.dataset.block
        )
      );
    // Row menus a reader could see or press right now.
    const offered = () =>
      page.evaluate(() =>
        [...document.querySelectorAll(".row .ask-options")]
          .filter((el) => getComputedStyle(el).opacity !== "0")
          .map((el) => el.closest<HTMLElement>(".row")!.dataset.block)
      );
    const box = async (id: string) =>
      (await row(page, id).locator("> .body > .text p").boundingBox())!;
    const second = await box("second");
    const last = await box("last");
    const y = second.y + second.height / 2;
    // The click's own marks clear with the next frame.
    await until(
      async () => (await offered()).join() === "link",
      "the cursor row offers its menu"
    );
    await page.mouse.move(second.x + 2, y);
    assert.deepEqual(await offered(), ["link", "second"]);
    await page.mouse.down();
    await page.mouse.move(second.x + 60, y, { steps: 5 });
    assert.deepEqual(await quiet(), ["link", "second"]);
    assert.deepEqual(await offered(), []);
    await page.mouse.move(last.x + 40, last.y + last.height / 2, { steps: 8 });
    assert.deepEqual(await offered(), []);
    assert.equal(await page.locator(".pick").count(), 0);
    await page.mouse.up();
    await page.locator(".pick").waitFor();
    assert.deepEqual(await quiet(), ["link", "last"]);
    assert.deepEqual(await offered(), []);
    // The menu stays with the passage while the pointer visits another row.
    await page.mouse.move(second.x + 2, y, { steps: 4 });
    assert.deepEqual(await quiet(), ["link", "second"]);
    assert.deepEqual(await offered(), []);
    await page.keyboard.press("Escape");
    await page.locator(".pick").waitFor({ state: "detached" });
    assert.deepEqual(await quiet(), []);
    assert.deepEqual(await offered(), ["link", "second"]);

    // Escape during a drag leaves nothing selected, shown or marked.
    await page.mouse.down();
    await page.mouse.move(second.x + 60, y, { steps: 5 });
    assert.ok(await page.evaluate(() => getSelection()?.toString()));
    await page.keyboard.press("Escape");
    await page.mouse.up();
    await settle(page);
    assert.equal(await page.evaluate(() => getSelection()?.toString()), "");
    assert.equal(await page.locator(".pick").count(), 0);
    assert.deepEqual(await quiet(), []);
    assert.equal(
      await page.evaluate(
        () => (window as unknown as { pageChanges: number }).pageChanges
      ),
      0
    );
    assert.deepEqual(errors, []);
  },
  async "focused buttons and links keep Enter, Space and Tab"() {
    const { page, tree } = await open(sample());
    await row(page, "second").click();
    const before = count(tree());
    const toggle = page.getByRole("button", { name: "Toggle outlines" });
    await toggle.press("Enter");
    assert.equal(await toggle.getAttribute("aria-expanded"), "false");
    await toggle.press("Space");
    assert.equal(await toggle.getAttribute("aria-expanded"), "true");
    await toggle.press("Tab");
    assert.ok(await toggle.evaluate((el) => el !== document.activeElement));
    const link = page.getByRole("link", { name: "A link" });
    await page
      .context()
      .route("https://example.invalid/**", (route) =>
        route.fulfill({ body: "ok" })
      );
    const popup = page
      .context()
      .waitForEvent("page", { timeout: 2000 })
      .catch(() => null);
    await link.press("Enter");
    assert.ok(await popup, "the link did not open");
    await settle(page);
    assert.equal(count(tree()), before);
    // Arrows still move the outline cursor after a button was used.
    await toggle.focus();
    await page.keyboard.press("ArrowDown");
    await page.locator('.row.active[data-block="nested"]').waitFor();
  },

  async "the keyboard cursor never sits or acts on a hidden prompt"() {
    const { page, tree } = await open(sample());
    const prompt = row(page, "question").locator(".text");
    await row(page, "nested").locator(".fold").click();
    await prompt.waitFor({ state: "hidden" });
    await page.keyboard.press("ArrowDown");
    await prompt.waitFor();
    await page.keyboard.press("ArrowDown");
    await prompt.waitFor({ state: "hidden" });
    await page.keyboard.press("ArrowUp");
    await prompt.waitFor();
    // Hiding it from the bubble still works, and the next key only shows it again.
    await page
      .getByRole("button", { name: "Hide prompt: A follow-up" })
      .click();
    await prompt.waitFor({ state: "hidden" });
    await page.locator(".page").click({ position: { x: 5, y: 5 } });
    let asked = false;
    page.on("dialog", (dialog) => {
      asked = true;
      void dialog.dismiss();
    });
    const before = count(tree());
    await page.keyboard.press("Delete");
    await prompt.waitFor();
    assert.equal(asked, false);
    assert.equal(count(tree()), before);
    await page.keyboard.press("Delete");
    await until(() => !tree().blocks.question, "immediate branch deletion");
    assert.equal(asked, false);
    assert.ok(!tree().blocks.reply);
    await page.keyboard.press("Meta+z");
    await until(() => !!tree().blocks.reply, "undo branch deletion");
    assert.deepEqual(tree().blocks.question.children, ["reply"]);
    await page.keyboard.press("Control+y");
    await until(() => !tree().blocks.reply, "redo branch deletion");
    assert.ok(!tree().blocks.question);
  },

  async "Back drops a new blank note and keeps typed text"() {
    const { page, tree, origin } = await open(sample());
    const start = count(tree());
    const enter = async () => {
      await page.goto(origin + "/b/root");
      await row(page, "second").locator(".zoom-block").click();
      await page.waitForURL("**/b/second");
      await page.locator(".more").click();
      await page.getByRole("textbox", { name: "Edit block" }).waitFor();
    };
    await enter();
    await page.goBack();
    await page.waitForURL("**/b/root");
    await settle(page);
    assert.equal(count(tree()), start, "blank note survived Back");
    // Clicking the browser's Back button first blurs the window, not the field.
    await enter();
    await page
      .getByRole("textbox", { name: "Edit block" })
      .dispatchEvent("focusout");
    await page.goBack();
    await page.waitForURL("**/b/root");
    await settle(page);
    assert.equal(count(tree()), start, "blank note survived window blur");
    // An ordinary click elsewhere still commits and closes the editor.
    await enter();
    await page.locator(".page").click({ position: { x: 5, y: 5 } });
    await page
      .getByRole("textbox", { name: "Edit block" })
      .waitFor({ state: "detached" });
    await page.keyboard.press("Delete");
    await until(() => count(tree()) === start, "could not remove the note");
    await enter();
    await page.keyboard.type("Real words");
    await page.goBack();
    await page.waitForURL("**/b/root");
    await until(
      () =>
        Object.values(tree().blocks).some((b) => b.text === "Real words") &&
        count(tree()) === start + 1,
      "typed text was lost"
    );
  },

  async "remote removal of the focused block replaces its history entry"() {
    const { page, remote } = await open(sample());
    await row(page, "second").locator(".zoom-block").click();
    await page.waitForURL("**/b/second");
    await page.locator('[data-block="nested"] .zoom-block').click();
    await page.waitForURL("**/b/nested");
    const length = await page.evaluate(() => history.length);
    remote((t) => {
      detach(t, "nested");
      delete t.blocks.nested;
    });
    await page.waitForURL("**/b/root");
    assert.equal(await page.evaluate(() => history.length), length);
    await page.goBack();
    await page.waitForURL("**/b/second");
    assert.equal(await page.locator(".route-notice").count(), 0);
  },

  async "remote removal preserves the draft as a new topic"() {
    const { page, remote } = await open(sample());
    await row(page, "last").hover();
    await row(page, "last").locator(".ask-options").first().click();
    await row(page, "last").locator('[data-action="ask"]').click();
    await page.locator(".composer textarea").fill("Half a question");
    remote((t) => {
      detach(t, "last");
      delete t.blocks.last;
    });
    await page.getByText(/The original block was removed/).waitFor();
    const draft = page.getByRole("textbox", { name: "New topic" });
    assert.equal(await draft.inputValue(), "Half a question");
    await draft.press("Escape");
    await row(page, "second").hover();
    await row(page, "second").locator(".ask-options").first().click();
    await row(page, "second").locator('[data-action="ask"]').first().click();
    assert.equal(await page.locator(".composer textarea").inputValue(), "");
  },

  async "Block menu closes from its own button and returns focus to it"() {
    const { page } = await open(sample());
    await row(page, "second").hover();
    const button = row(page, "second")
      .getByRole("button", { name: "Block actions" })
      .first();
    const menu = page.locator(".ask-menu");
    await button.click();
    await menu.waitFor();
    assert.doesNotMatch(
      await menu.innerText(),
      /Human|Agent|Add child|Select for combine|Deselect/
    );
    assert.match((await button.getAttribute("title"))!, /Agent/);
    await button.click();
    await settle(page);
    assert.equal(await menu.count(), 0, "second click left the menu open");
    await button.press("Enter");
    await menu.waitFor();
    await page.mouse.move(0, 0);
    await page.keyboard.press("Escape");
    await menu.waitFor({ state: "detached" });
    assert.ok(
      await button.evaluate((el) => el === document.activeElement),
      "Escape lost the focus"
    );
  },

  async "Block menu scrolls in a short window without closing"() {
    const { page } = await open(sample(), { height: 230 });
    await row(page, "second").hover();
    // Click where the button settled, so no scroll is still in flight.
    await settle(page);
    const at = (await row(page, "second")
      .getByRole("button", { name: "Block actions" })
      .first()
      .boundingBox())!;
    await page.mouse.click(at.x + at.width / 2, at.y + at.height / 2);
    const menu = page.locator(".ask-menu");
    await menu.waitFor();
    const box = (await menu.boundingBox())!;
    assert.ok(box.y >= 0 && box.y + box.height <= 230, "menu left the screen");
    assert.ok(
      await menu.evaluate((el) => el.scrollHeight > el.clientHeight),
      "the case needs an overflowing menu"
    );
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel(0, 400);
    await settle(page);
    assert.equal(await menu.count(), 1, "scrolling the menu closed it");
    for (let i = 0; i < 6; i++) await page.keyboard.press("ArrowDown");
    await settle(page);
    assert.equal(await menu.count(), 1, "arrowing through the menu closed it");
  },

  async "a literal percent sign in an image path loads"() {
    const tree = sample();
    tree.blocks.last.text = "![Sale](50%off.png)";
    const { page } = await open(tree);
    const image = page.getByRole("img", { name: "Sale" });
    await image.waitFor();
    await until(
      () => image.evaluate((el: HTMLImageElement) => el.naturalWidth > 0),
      "image did not load"
    );
  },

  async "SVG pictures take the theme through variable fallbacks"() {
    const tree = sample();
    tree.blocks.last.text =
      '```svg\n<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10" style="--_b:var(--pele-bg,#fff)"><rect width="10" height="10" fill="var(--agent, #ff0000)" stroke="var( --ink , rgb(1, 2, 3))"/><path fill="var(--_b)" d="M0 0h1v1z"/></svg>\n```';
    const { page } = await open(tree);
    const image = page.getByRole("img", { name: "SVG illustration" });
    await image.waitFor();
    const svg = decodeURIComponent((await image.getAttribute("src"))!);
    assert.doesNotMatch(svg, /var\(\s*--(agent|ink)\b/);
    assert.match(svg, /--pele-bg:/);
  },

  async "Enter inside a fence that follows prose adds a line"() {
    const tree = sample();
    tree.blocks.last.text = "Intro\n\n```js\nconst a = 1;\n```";
    const { page, tree: saved } = await open(tree);
    const before = count(saved());
    await row(page, "last").hover();
    await row(page, "last").locator(".text").click();
    const box = page.getByRole("textbox", { name: "Edit block" });
    await box.evaluate((el: HTMLTextAreaElement) => {
      const at = el.value.indexOf(";");
      el.setSelectionRange(at, at);
    });
    await box.press("Enter");
    await settle(page);
    assert.equal(await box.count(), 1);
    assert.equal(
      await box.inputValue(),
      tree.blocks.last.text.replace(";", "\n;")
    );
    assert.equal(count(saved()), before);
  },

  async "a missing child is skipped instead of breaking the page"() {
    const tree = sample();
    tree.blocks.second.children.push("gone");
    tree.blocks.root.children.push("also-gone");
    const { page, errors } = await open(tree, { malformed: true });
    await row(page, "last").waitFor();
    await row(page, "nested").locator(".fold").click();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await row(page, "second").locator(".zoom-block").click();
    await row(page, "nested").waitFor();
    await page.keyboard.press("ArrowRight");
    await page.locator('.row.active[data-block="nested"]').waitFor();
    assert.deepEqual(errors, []);
  },
};

const failed: string[] = [];
try {
  const only = process.env.ONLY;
  for (const [name, check] of Object.entries(checks)) {
    if (only && !name.includes(only)) continue;
    try {
      await check();
      console.log("✔ " + name);
    } catch (error) {
      failed.push(name);
      console.log(
        "✖ " +
          name +
          "\n  " +
          String(error).split("\n").slice(0, 4).join("\n  ")
      );
    }
  }
} finally {
  await browser.close();
  for (const cleanup of cleanups.reverse()) await cleanup();
}
if (failed.length) process.exitCode = 1;
