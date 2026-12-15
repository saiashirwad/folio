// Real key events and editor focus in Chrome, with the saved side of each
// transition read from the disposable project's SQLite database.
import assert from "node:assert/strict";

import type { Page } from "playwright";

import { insert, intact, visible, type Tree } from "../../src/domain/tree.ts";
import { launchBrowser } from "../browser.ts";
import { disposableFolio } from "../disposable.ts";

const field = (page: Page) => page.locator("textarea.edit:focus");
const press = (name: string) => (page: Page) => page.keyboard.press(name);
const type = (text: string) => async (page: Page) => {
  await field(page).selectText();
  await page.keyboard.type(text);
};

const deletion = (accept: boolean) => async (page: Page) => {
  let prompted = false;
  page.once("dialog", async (dialog) => {
    prompted = dialog.type() === "confirm";
    if (accept) await dialog.accept();
    else await dialog.dismiss();
  });
  await page.keyboard.press("Backspace");
  await paint(page);
  assert.ok(prompted, "Missing deletion confirmation");
};

const steps = {
  click_first: (page: Page) =>
    page.locator('[data-block="seed"] .text').click(),
  click_second: (page: Page) =>
    page.locator('.row:not([data-block="seed"]) .text').click(),
  edit: type("Edited"),
  write: type("Note"),
  clear: (page: Page) => field(page).fill(""),
  enter: press("Enter"),
  up: press("ArrowUp"),
  down: press("ArrowDown"),
  tab: press("Tab"),
  shift_tab: press("Shift+Tab"),
  escape: press("Escape"),
  backspace: press("Backspace"),
  decline: deletion(false),
  confirm: deletion(true),
  blur: (page: Page) => field(page).blur(),
  reload: (page: Page) => page.reload(),
};
type Action = keyof typeof steps;

const runs: Record<string, Action[]> = {
  "arrows save the draft and keep editing the adjacent visible row": [
    "click_first",
    "enter",
    "write",
    "up",
    "edit",
    "down",
    "escape",
    "reload",
  ],
  "moving back to the previous sibling drops an unused placeholder": [
    "click_first",
    "enter",
    "up",
    "escape",
    "reload",
  ],
  "Tab nests a blank sibling and keeps it ready for typing": [
    "click_first",
    "enter",
    "tab",
    "shift_tab",
    "tab",
    "write",
    "blur",
    "reload",
  ],
  "Enter creates a sibling, Tab nests it and Shift+Tab promotes it": [
    "click_first",
    "edit",
    "enter",
    "write",
    "tab",
    "reload",
    "click_second",
    "edit",
    "shift_tab",
    "reload",
  ],
  "moving between fields commits only the one left behind": [
    "click_first",
    "enter",
    "write",
    "click_first",
    "edit",
    "click_second",
    "edit",
    "escape",
    "reload",
  ],
  "Escape discards drafts and Backspace removes a fresh placeholder": [
    "click_first",
    "edit",
    "escape",
    "click_first",
    "enter",
    "escape",
    "click_first",
    "enter",
    "write",
    "escape",
    "click_first",
    "enter",
    "backspace",
    "reload",
  ],
  "clearing a saved note preserves its history across dismissal and reload": [
    "click_first",
    "enter",
    "write",
    "blur",
    "click_second",
    "clear",
    "blur",
    "reload",
    "click_second",
    "escape",
    "click_second",
    "decline",
    "escape",
    "reload",
  ],
  "declining deletion keeps the editor usable until removal is confirmed": [
    "click_first",
    "enter",
    "write",
    "blur",
    "click_second",
    "clear",
    "decline",
    "edit",
    "tab",
    "click_second",
    "clear",
    "confirm",
    "reload",
  ],
};

function paint(page: Page) {
  return page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      })
  );
}

const value = (text?: string) =>
  text === undefined ? "Missing" : text || "Blank";

async function observe(
  page: Page,
  folio: Awaited<ReturnType<typeof disposableFolio>>
) {
  await page.locator('[data-block="seed"]').waitFor();
  await paint(page);
  // Even an empty note created by Enter is a real, persisted change.
  await page.waitForFunction(
    () =>
      !Object.keys(localStorage).some((key) => key.startsWith("folio:outbox:"))
  );
  const rows = await page.locator(".row").evaluateAll((elements) =>
    elements.map((row) => {
      const input = row.querySelector<HTMLTextAreaElement>("textarea.edit");
      return {
        id: row.getAttribute("data-block"),
        text: row.querySelector(".text .blank")
          ? ""
          : row.querySelector(".text")?.textContent,
        draft: input?.value,
        focused: input === document.activeElement,
        nested: !!row.closest("li")?.parentElement?.closest("li"),
      };
    })
  );
  const tree = folio.store.read().tree!;
  assert.ok(intact(tree));
  assert.deepEqual(
    rows.map((row) => row.id),
    visible(tree, "root").slice(1)
  );
  assert.equal(rows[0].id, "seed");
  assert.ok(rows.length <= 2);
  for (const row of rows) {
    if (row.draft === undefined)
      assert.equal(row.text, tree.blocks[row.id!].text);
  }
  const editors = rows.filter((row) => row.draft !== undefined);
  assert.ok(editors.length <= 1);
  const [input] = editors;
  const second = rows[1];
  const nested = tree.blocks.seed.children.length > 0;
  assert.equal(second?.nested ?? false, nested);
  return {
    first: value(tree.blocks.seed.text),
    second: value(second ? tree.blocks[second.id!].text : undefined),
    nested,
    history: !!second && !!tree.blocks[second.id!].history?.length,
    editor: !input ? "Closed" : input.id === "seed" ? "First" : "Second",
    draft: value(input?.draft),
    focused: input?.focused ?? false,
  };
}

export async function writing() {
  const browser = await launchBrowser();
  try {
    const traces = [];
    for (const [name, actions] of Object.entries(runs)) {
      const folio = await disposableFolio();
      try {
        const tree: Tree = { roots: [], blocks: {} };
        insert(tree, "root", "Topic", undefined, "root");
        insert(tree, "note", "Seed", "root", "seed");
        folio.store.save({ tree, revision: 0 });
        const page = await browser.newPage({ serviceWorkers: "block" });
        page.setDefaultTimeout(5000);
        const errors: Error[] = [];
        page.on("pageerror", (error) => errors.push(error));
        await page.goto(folio.origin);
        const events: {
          action?: Action;
          state: Awaited<ReturnType<typeof observe>>;
        }[] = [{ state: await observe(page, folio) }];
        for (const action of actions) {
          await steps[action](page);
          events.push({ action, state: await observe(page, folio) });
        }
        assert.deepEqual(errors, []);
        traces.push({ name, events });
        await page.close();
      } finally {
        await folio.close();
      }
    }
    return traces;
  } finally {
    await browser.close();
  }
}
