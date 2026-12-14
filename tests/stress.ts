import assert from "node:assert/strict";

import { chromium } from "playwright";

import { insert, type Tree } from "../src/domain/tree.ts";
import { disposableFolio } from "./disposable.ts";

const browser = await chromium.launch({ executablePath: process.env.CHROME });
const folio = await disposableFolio();
const tree: Tree = { roots: [], blocks: {} };
for (let n = 1; n <= 500; n++) {
  const root = insert(
    tree,
    "root",
    "Session " +
      n +
      " · What happens if two clients edit the same paragraph before reconnecting to their workspace?"
  );
  for (let j = 0; j < (n === 499 ? 350 : 25); j++)
    insert(
      tree,
      "answer",
      "Compare the revision to the one you downloaded before saving. ".repeat(
        5
      ) + j,
      root.id
    );
}
let parent = tree.roots[0];
for (let n = 1; n <= 32; n++) {
  const anchor = insert(
    tree,
    "answer",
    "Consider the next failure in the sequence. Which part of the operation can we safely repeat?",
    parent
  );
  parent = insert(
    tree,
    "question",
    "Follow-up " + n + " · Can the worker retry?",
    anchor.id
  ).id;
}
insert(tree, "answer", "Deepest answer " + "x".repeat(260), parent);
insert(
  tree,
  "answer",
  "| First | Second | Third |\n|---|---|---|\n| AAAAAAAAAAAAAA | BBBBBBBBBBBB | CCCCCCCCCCCCC |",
  parent
);
insert(
  tree,
  "answer",
  "~~~html-live\n<button>Deep visual</button>\n~~~",
  parent
);
insert(
  tree,
  "answer",
  "~~~ts\nconst longValue = '" + "x".repeat(180) + "'\n~~~",
  parent
);
folio.store.save({ tree, revision: 0 });
try {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 850 },
    serviceWorkers: "block",
  });
  let p = await context.newPage();
  const errors: string[] = [];
  const watch = () => {
    p.on("pageerror", (e) => errors.push(e.message));
    p.setDefaultTimeout(10000);
  };
  watch();
  const start = Date.now();
  await p.goto(folio.origin);
  let rows = p.locator(".roots li");
  await rows.nth(499).waitFor({ state: "attached" });
  console.log(
    "500 sessions, " +
      Object.keys(tree.blocks).length +
      " blocks. Initial render ms",
    Date.now() - start
  );
  let search = p.getByLabel("Find a session");
  await search.fill("Session 123 ");
  assert.equal(await rows.count(), 1);
  await p.getByRole("button", { name: /Archive Session 123 / }).click();
  await p.getByRole("button", { name: /Restore Session 123 / }).waitFor();
  assert.equal(
    await p.evaluate(() =>
      Object.keys(localStorage).some((k) => k.startsWith("folio:v3:"))
    ),
    false
  );
  await search.fill("");
  await rows.nth(498).waitFor({ state: "attached" });
  assert.equal(await rows.count(), 499);
  await p.waitForFunction(async () => {
    const s = await (await fetch("/workspace")).json();
    return s.revision >= 2;
  });
  assert.equal(folio.store.read().tree!.blocks[tree.roots[377]].archived, true);
  // Simulate a legacy browser whose large session overflowed localStorage.
  await p.evaluate(
    async ({ id, data }) => {
      await new Promise<void>((resolve, reject) => {
        const request = indexedDB.open("keyval-store");
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const tx = request.result.transaction("keyval", "readwrite");
          tx.objectStore("keyval").put(data, id);
          tx.oncomplete = () => {
            request.result.close();
            resolve();
          };
          tx.onabort = () => reject(tx.error);
        };
      });
      localStorage.setItem(id, "indexeddb");
    },
    {
      id: "folio:v3:" + folio.project,
      data: JSON.stringify({ tree: folio.store.read().tree, repaired: true }),
    }
  );
  await p.close();
  await folio.reset();
  assert.equal(folio.store.read().tree, null);
  p = await context.newPage();
  watch();
  await p.goto(folio.origin);
  search = p.getByLabel("Find a session");
  rows = p.locator(".roots li");
  await rows.nth(498).waitFor({ state: "attached" });
  const restored = folio.store.read().tree!;
  assert.equal(
    Object.keys(restored.blocks).length,
    Object.keys(tree.blocks).length
  );
  assert.equal(restored.blocks[tree.roots[377]].archived, true);
  await search.fill("Session 123 ");
  await p.getByRole("button", { name: /Restore Session 123 / }).click();
  await p.waitForFunction(
    async (id) =>
      !(await (await fetch("/workspace")).json()).tree.blocks[id].archived,
    tree.roots[377]
  );
  await search.fill("Session 499 ");
  await rows.first().locator("button").first().click();
  await p.locator(".row").nth(349).waitFor({ state: "attached" });
  const ticks = p.locator(".ticks button");
  assert.ok((await ticks.count()) > 20);
  await search.fill("Session 500 ");
  await rows.first().locator("button").first().click();
  await p.getByText(/^Deepest answer/).waitFor();
  assert.equal(await ticks.count(), 33);
  await ticks.nth(9).hover();
  const preview = p.locator(".map-preview");
  assert.match(await preview.innerText(), /Follow-up 9 .*Consider the next/s);
  await ticks.nth(9).focus();
  await p.keyboard.press("ArrowDown");
  await p.keyboard.press("Enter");
  await p
    .locator('.ticks [aria-current][aria-label^="Follow-up 10 "]')
    .waitFor();
  await ticks.first().click();
  await p.waitForFunction(
    () => document.querySelector("main")!.scrollTop === 0
  );
  await p.setViewportSize({ width: 320, height: 820 });
  await p.getByLabel("Page outline").click();
  await p.locator("#page-outline button").nth(12).click();
  await p.waitForFunction(() => document.querySelector("main")!.scrollTop > 0);
  assert.equal(await p.locator("#page-outline").isVisible(), false);
  for (const width of [1280, 390, 320]) {
    await p.setViewportSize({ width, height: 820 });
    for (const layout of ["Steps", "Flat"]) {
      await p.getByLabel("Reply layout").selectOption(layout);
      const measured = await p.evaluate(() => {
        const m = document.querySelector("main")!;
        const widths = Array.from(
          document.querySelectorAll(
            "li[data-kind=question] > .kids > ul > li:first-child > .row > .body"
          ),
          (n) => n.clientWidth
        );
        return {
          min: Math.min(...widths),
          overflow: m.scrollWidth - m.clientWidth,
          levels: widths.length,
        };
      });
      console.log(width, layout, measured);
      assert.equal(measured.levels, 32);
      assert.equal(measured.overflow, 0);
      assert.ok(measured.min > width * 0.45);
    }
  }
  await p.locator(".prompt-bubble").nth(9).click();
  await p.getByLabel("Reply layout").selectOption("Focus");
  await p.getByRole("heading", { name: /Follow-up 10 / }).waitFor();
  await p.locator(".enter-branch").click();
  await p.getByRole("heading", { name: /Follow-up 11 / }).waitFor();
  await p.locator(".back-level").click();
  await p.getByRole("heading", { name: /Follow-up 10 / }).waitFor();
  await p.getByLabel("Reply layout").selectOption("Steps");
  await p.getByText(/^Deepest answer/).waitFor();
  const example = async (title: RegExp) => {
    await p.getByLabel("Toggle outlines").click();
    await p.locator(".samples button").filter({ hasText: title }).click();
    await p.locator(".head").filter({ hasText: title }).waitFor();
  };
  await example(/queue drain/);
  const study = p.frameLocator("iframe");
  await study.locator("#time").filter({ hasText: "30 min" }).waitFor();
  await study.locator("#workers").press("ArrowRight");
  await study.locator("#time").filter({ hasText: "20 min" }).waitFor();
  await example(/Two devices/);
  await p.locator("table").first().waitFor();
  await p.waitForFunction(
    () => document.querySelector<HTMLImageElement>("img.mermaid")?.naturalWidth
  );
  await example(/split the service/);
  await p.locator(".prompt-bubble").nth(13).waitFor();
  await p.waitForFunction(
    () => document.querySelector<HTMLImageElement>(".rich img")?.naturalWidth
  );
  assert.deepEqual(errors, []);
  console.log(
    "Archive, restore, IndexedDB reload, 350 paragraphs and deep focus navigation passed"
  );
} finally {
  await browser.close();
  await folio.close();
}
