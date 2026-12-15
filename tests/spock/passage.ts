import assert from "node:assert/strict";

import type { Page } from "playwright";

import { blockPath } from "../../src/domain/routes.ts";
import {
  authorOf,
  insert,
  type Block,
  type Tree,
} from "../../src/domain/tree.ts";
import { launchBrowser } from "../browser.ts";
import { disposableFolio } from "../disposable.ts";

const words = { Original: "word", Typed: "x", Pasted: "fresh" };
const markdown = (word: string) => "First **word**, then **" + word + "**.";

function value(source: string) {
  for (const [name, word] of Object.entries(words))
    if (source === markdown(word)) return name;
  throw Error("Unexpected Markdown: " + source);
}

function reader(page: Page, read: () => Block) {
  const row = page.locator('.row[data-kind="answer"]');
  const word = row.locator(".text strong").last();
  const pick = page.locator('[data-action="edit-quote"]');
  const editor = row.locator("textarea.edit:focus");
  const history = page.getByRole("dialog", { name: "Version history" });

  async function observe() {
    const block = read();
    const ui = await row.evaluate((el) => {
      const field = el.querySelector<HTMLTextAreaElement>("textarea.edit");
      const bold = el.querySelectorAll(".text strong");
      return {
        agent: el.getAttribute("data-author") === "agent",
        draft: field?.value,
        start: field?.selectionStart,
        end: field?.selectionEnd,
        rendered: el.querySelector(".text")?.textContent,
        bold: Array.from(bold, (node) => node.textContent),
      };
    });
    const editing = ui.draft !== undefined;
    if (editing) await pick.waitFor({ state: "hidden" });
    const selected = await pick.isVisible();
    const inspecting = await history.isVisible();
    const latest = ui.draft ?? markdown(ui.bold[1]);
    const start = "First **word**, then **".length;
    if (!editing) {
      assert.deepEqual(ui.bold, ["word", ui.bold[1]]);
      assert.equal(ui.rendered, latest.replaceAll("**", ""));
    }
    if (selected)
      assert.equal(
        await page.evaluate(() => getSelection()?.toString()),
        ui.bold[1]
      );
    assert.equal(authorOf(block) === "agent", ui.agent);
    for (const version of block.history ?? [])
      assert.equal(
        version.author,
        version.text === markdown(words.Original) ? "agent" : "human"
      );
    return {
      mode: editing
        ? "Editing"
        : selected
          ? "Picked"
          : inspecting
            ? "Inspecting"
            : "Reading",
      shown: value(latest),
      targeted: ui.start === start && ui.end === latest.length - 3,
      agent: ui.agent,
      saved: value(block.text),
      older: (block.history ?? []).map((v) => value(v.text)),
      versions: (await history.locator("pre").allTextContents()).map(value),
    };
  }

  // Wait for the host's real response before measuring a durable change.
  const save = () =>
    page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname === "/changes"
    );
  const steps = {
    select_word: async () => {
      await word.selectText();
      await pick.waitFor();
    },
    edit: async () => {
      await pick.click();
      await editor.waitFor();
    },
    click: async () => {
      await word.click();
      await editor.waitFor();
    },
    type_over: async () => {
      await page.keyboard.type("x");
      await editor.waitFor();
    },
    paste: async () => {
      // Drive the real paste listener without touching the OS clipboard.
      await page.evaluate(() => {
        const clipboardData = new DataTransfer();
        clipboardData.setData("text/plain", "fresh");
        document.body.dispatchEvent(
          new ClipboardEvent("paste", {
            clipboardData,
            bubbles: true,
            cancelable: true,
          })
        );
      });
      await editor.waitFor();
    },
    native_undo: () => editor.press("ControlOrMeta+z"),
    cancel: async () => {
      await editor.press("Escape");
      await word.waitFor();
    },
    blur: async () => {
      const dirty = (await editor.inputValue()) !== read().text;
      await Promise.all([dirty && save(), editor.blur()]);
      await word.waitFor();
    },
    inspect: async () => {
      await row.hover();
      await row.locator(".ask-options").click();
      await row.getByText("Version history").click();
      await history.waitFor();
    },
    restore: async () => {
      await Promise.all([
        save(),
        history
          .getByRole("button", { name: "Restore version" })
          .first()
          .click(),
      ]);
      await history.waitFor({ state: "detached" });
    },
    reload: async () => {
      await page.reload();
      await word.waitFor();
    },
  };
  return { observe, steps, word };
}

type Action = keyof ReturnType<typeof reader>["steps"];
const runs: Record<string, Action[]> = {
  "manual edit and cancelled replacement": [
    "click",
    "cancel",
    "select_word",
    "edit",
    "type_over",
    "cancel",
    "reload",
  ],
  "native undo before saving the selected word": [
    "select_word",
    "type_over",
    "native_undo",
    "cancel",
    "reload",
  ],
  "undo a paste then blur without creating history": [
    "select_word",
    "paste",
    "native_undo",
    "blur",
    "reload",
  ],
  "type, persist and restore the agent version": [
    "select_word",
    "type_over",
    "blur",
    "reload",
    "inspect",
    "restore",
    "reload",
    "inspect",
  ],
  "paste, manual replacement and restore": [
    "select_word",
    "paste",
    "blur",
    "select_word",
    "edit",
    "type_over",
    "blur",
    "inspect",
    "restore",
    "reload",
    "inspect",
  ],
};

export async function passage() {
  const browser = await launchBrowser();
  try {
    const folio = await disposableFolio();
    try {
      const tree: Tree = { roots: [], blocks: {} };
      const entries = Object.entries(runs);
      for (const [i] of entries.entries()) {
        insert(tree, "root", "Session", undefined, "session" + i);
        insert(
          tree,
          "answer",
          markdown(words.Original),
          "session" + i,
          "answer" + i
        );
      }
      folio.store.save({ tree, revision: 0 });
      const traces = [];
      for (const [i, [name, actions]] of entries.entries()) {
        const page = await browser.newPage();
        page.setDefaultTimeout(5000);
        const { observe, steps, word } = reader(
          page,
          () => folio.store.read().tree!.blocks["answer" + i]
        );
        await page.goto(folio.origin + blockPath("session" + i));
        await word.waitFor();
        const events: {
          action?: Action;
          state: Awaited<ReturnType<typeof observe>>;
        }[] = [{ state: await observe() }];
        for (const action of actions) {
          await steps[action]();
          events.push({ action, state: await observe() });
        }
        traces.push({ name, events });
        await page.close();
      }
      return traces;
    } finally {
      await folio.close();
    }
  } finally {
    await browser.close();
  }
}
