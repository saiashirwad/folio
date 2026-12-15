// The browser supplies the selection and review UI. The host supplies the
// committed texts, their histories, tree edges and revision number.
import assert from "node:assert/strict";

import type { Browser, Page } from "playwright";

import { insert, type Tree } from "../../src/domain/tree.ts";
import { launchBrowser } from "../browser.ts";
import { disposableFolio } from "../disposable.ts";

const row = (page: Page, id: string) =>
  page.locator(`[data-block="${id}"] .text p`);

async function drag(page: Page, backwards: boolean) {
  await page.evaluate(() => document.fonts.ready);
  const point = (id: string) =>
    row(page, id).evaluate((p) => {
      const range = document.createRange();
      range.selectNodeContents(p);
      const r = range.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    });
  const parent = await point("parent");
  const child = await point("child");
  const [start, end] = backwards ? [child, parent] : [parent, child];
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(end.x, end.y, { steps: 8 });
  await page.mouse.up();
}

const runs = {
  "delete two rows, promote the leaf and undo atomically": [
    "select",
    "backspace",
    "reload",
    "undo",
    "reload",
    "redo",
    "undo",
    "reload",
  ],
  "save two drafts in one revision": [
    "select",
    "edit",
    "type_parent",
    "type_child",
    "save",
    "reload",
  ],
  "clear a parent without losing its descendants": [
    "select",
    "edit",
    "clear_parent",
    "save",
    "reload",
  ],
  "cancel discards both drafts before reopening": [
    "select",
    "edit",
    "type_child",
    "type_parent",
    "cancel",
    "select",
    "edit",
    "save",
    "reload",
  ],
  "a remote edit blocks both drafts until a fresh selection": [
    "select",
    "edit",
    "type_parent",
    "type_child",
    "elsewhere",
    "save",
    "escape",
    "select",
    "edit",
    "type_child",
    "save",
    "reload",
  ],
} as const;
type Action = (typeof runs)[keyof typeof runs][number];

const version = (value: string) => (value === "" ? "Blank" : value);

async function record(
  browser: Browser,
  name: string,
  actions: readonly Action[],
  backwards: boolean
) {
  const folio = await disposableFolio();
  try {
    const tree: Tree = { blocks: {}, roots: [] };
    insert(tree, "root", "Session", undefined, "root");
    insert(tree, "answer", "Parent", "root", "parent");
    insert(tree, "answer", "Child", "parent", "child");
    insert(tree, "answer", "Leaf", "child", "leaf");
    folio.store.save({ tree, revision: 0 });
    const open = async () => {
      const p = await browser.newPage({ serviceWorkers: "block" });
      p.setDefaultTimeout(5000);
      await p.goto(folio.origin);
      await row(p, "leaf").waitFor();
      return p;
    };
    const page = await open();
    const pick = page.locator('[data-action="ask-quote"]');
    const dialog = page.getByRole("dialog", { name: "Edit selected blocks" });
    const fields = dialog.getByRole("textbox");
    const save = dialog.getByRole("button", { name: "Save changes" });
    const warning = dialog.getByRole("alert");
    const observe = async () => {
      const drafts = await fields.evaluateAll((items: HTMLTextAreaElement[]) =>
        items.map((field) => field.value)
      );
      const { tree: current, revision } = folio.store.read();
      const { root, parent, child, leaf } = current!.blocks;
      // Also check the visible text after synchronization and reload.
      assert.equal(!!parent, !!child);
      if (!parent) {
        assert.equal(await row(page, "parent").count(), 0);
        assert.equal(await row(page, "child").count(), 0);
      }
      for (const b of parent ? [parent, child, leaf] : [leaf])
        assert.equal(await row(page, b.id).textContent(), b.text || "Empty");
      return {
        picked: await pick.isVisible(),
        drafts: drafts.map(version),
        warning: await warning.isVisible(),
        enabled: (await save.isVisible()) && (await save.isEnabled()),
        parent: parent ? version(parent.text) : "Missing",
        child: child ? version(child.text) : "Missing",
        older_parent: parent?.history?.map((b) => version(b.text)) ?? [],
        older_child: child?.history?.map((b) => version(b.text)) ?? [],
        revision,
        linked:
          (parent
            ? root.children.join() === "parent" &&
              parent.children.join() === "child" &&
              child.children.join() === "leaf"
            : root.children.join() === "leaf") && leaf.text === "Leaf",
      };
    };
    const events: {
      action?: string;
      state: Awaited<ReturnType<typeof observe>>;
    }[] = [{ state: await observe() }];
    for (const action of actions) {
      switch (action) {
        case "select":
          await drag(page, backwards);
          await pick.waitFor();
          break;
        case "backspace":
        case "redo":
        case "undo": {
          const sent = page.waitForResponse(
            (r) =>
              r.request().method() === "POST" &&
              r.url() === folio.origin + "/changes",
            { timeout: 5000 }
          );
          await page.keyboard.press(
            action === "undo"
              ? "Control+z"
              : action === "redo"
                ? "Control+Shift+z"
                : "Backspace"
          );
          assert.ok((await sent).ok());
          await pick.waitFor({ state: "hidden" });
          await row(page, "parent").waitFor({
            state: action === "undo" ? "visible" : "detached",
          });
          break;
        }
        case "edit":
          // A keyboard selection that starts inside the first word retains
          // its unselected prefix. Only this partial range needs review.
          await page.evaluate(() => {
            const node = (id: string) =>
              document.querySelector('[data-block="' + id + '"] .text p')!
                .firstChild!;
            getSelection()!.setBaseAndExtent(
              node("parent"),
              1,
              node("child"),
              node("child").textContent!.length
            );
          });
          await page.keyboard.type("lus");
          await dialog.waitFor();
          await page.waitForFunction(
            () =>
              document.querySelector<HTMLTextAreaElement>(
                ".review-edits textarea"
              )?.value === "Plus"
          );
          break;
        case "type_parent":
        case "clear_parent":
          await fields.first().fill(action === "type_parent" ? "Revised" : "");
          break;
        case "type_child":
          await fields.last().fill("Updated");
          break;
        case "elsewhere": {
          const other = await open();
          await row(other, "child").click();
          await other.getByLabel("Edit block").fill("Remote");
          await other.locator(".page").click({ position: { x: 5, y: 5 } });
          await warning.waitFor();
          await other.close();
          break;
        }
        case "save": {
          if (await save.isDisabled()) {
            // A disabled native button ignores activation, even by script.
            await save.evaluate((button: HTMLButtonElement) => button.click());
            break;
          }
          const { drafts, parent, child } = events.at(-1)!.state;
          const changed = drafts[0] !== parent || drafts[1] !== child;
          const sent =
            changed &&
            page.waitForResponse(
              (r) =>
                r.request().method() === "POST" &&
                r.url() === folio.origin + "/changes"
            );
          await save.click();
          await dialog.waitFor({ state: "detached" });
          if (sent) assert.ok((await sent).ok());
          break;
        }
        case "cancel":
        case "escape":
          if (action === "escape") await page.keyboard.press("Escape");
          else await dialog.getByRole("button", { name: "Cancel" }).click();
          await dialog.waitFor({ state: "detached" });
          break;
        case "reload":
          await page.reload();
          await row(page, "leaf").waitFor();
          break;
      }
      events.push({
        action: action === "escape" ? "cancel" : action,
        state: await observe(),
      });
    }
    await page.close();
    return { name, events };
  } finally {
    await folio.close();
  }
}

export async function review() {
  const browser = await launchBrowser();
  try {
    const traces = [];
    for (const [name, actions] of Object.entries(runs))
      traces.push(
        await record(browser, name, actions, traces.length % 2 === 0)
      );
    return traces;
  } finally {
    await browser.close();
  }
}
