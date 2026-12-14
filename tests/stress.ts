import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { chromium } from "playwright";

import { insert, type Tree } from "../src/domain/tree.ts";
import { http } from "../src/server/http.ts";
import { workspace } from "../src/server/workspace.ts";
const dir = mkdtempSync(join(tmpdir(), "folio-stress-"));
const browser = await chromium.launch({ executablePath: process.env.CHROME });
const store = workspace(dir, dir);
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
store.save({ tree, revision: 0 });
const probe = createServer().listen(0, "127.0.0.1");
await once(probe, "listening");
const address = probe.address();
assert.ok(address && typeof address !== "string");
await probe[Symbol.asyncDispose]();
const origin = "http://127.0.0.1:" + address.port;
const server = http({ origin, project: dir, store });
try {
  server.listen(address.port, "127.0.0.1");
  await once(server, "listening");
  const p = await browser.newPage({
    viewport: { width: 1280, height: 850 },
    serviceWorkers: "block",
  });
  const errors: string[] = [];
  p.on("pageerror", (e) => errors.push(e.message));
  p.setDefaultTimeout(10000);
  const start = Date.now();
  await p.goto(origin);
  const rows = p.locator(".roots li");
  await rows.nth(499).waitFor({ state: "attached" });
  console.log(
    "500 sessions, " +
      Object.keys(tree.blocks).length +
      " blocks. Initial render ms",
    Date.now() - start
  );
  const search = p.getByLabel("Find a session");
  await search.fill("Session 123 ");
  assert.equal(await rows.count(), 1);
  await p.getByRole("button", { name: /Archive Session 123 / }).click();
  await p.getByRole("button", { name: /Restore Session 123 / }).waitFor();
  await p.waitForFunction(() =>
    Object.keys(localStorage).some((k) => localStorage[k] === "indexeddb")
  );
  await search.fill("");
  await rows.nth(498).waitFor({ state: "attached" });
  assert.equal(await rows.count(), 499);
  await p.waitForFunction(async () => {
    const s = await (await fetch("/workspace")).json();
    return s.revision >= 2;
  });
  const saved = workspace(dir, dir).read().tree!;
  assert.equal(saved.blocks[tree.roots[377]].archived, true);
  // Remove the test server snapshot from the browser's view. Reopen from IndexedDB alone.
  await p.route("**/workspace*", (r) => r.fulfill({ status: 204 }));
  await p.reload();
  await search.fill("Session 123 ");
  await p.getByRole("button", { name: /Restore Session 123 / }).click();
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
  server.close();
  rmSync(dir, { recursive: true, force: true });
}
