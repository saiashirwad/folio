import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Effect } from "effect";
import { chromium } from "playwright";

import { http } from "../src/server/http.ts";
import { createRuns } from "../src/server/runs.ts";
import { workspace } from "../src/server/workspace.ts";
const tmp = mkdtempSync(join(tmpdir(), "folio-jobs-"));
const browser = await chromium.launch({ executablePath: process.env.CHROME });
const probe = createServer().listen(0, "127.0.0.1");
await once(probe, "listening");
const address = probe.address();
assert.ok(address && typeof address !== "string");
const origin = "http://127.0.0.1:" + address.port;
await probe[Symbol.asyncDispose]();
const runs = createRuns(tmp);
const store = workspace(tmp, tmp);
const server = http({ origin, project: tmp, runs, store });
try {
  writeFileSync(
    join(tmp, "codex"),
    `#!/bin/sh
prompt=$(cat)
echo '{"type":"item.completed","item":{"type":"agent_message","phase":"commentary","text":"Hidden progress"}}'
case "$prompt" in
  *"Edit the selected passage only"*)
    echo '{"type":"item.completed","item":{"type":"agent_message","phase":"final_answer","text":"a clearer answer"}}'
    exit 0 ;;
  *"Edit the block and its descendants"*)
    echo '{"type":"item.completed","item":{"type":"agent_message","phase":"final_answer","text":"A condensed branch."}}'
    exit 0 ;;
  *"Edit the block only"*)
    printf '%s\\n' '{"type":"item.completed","item":{"type":"agent_message","phase":"final_answer","text":"~~~mermaid\\nflowchart LR\\nA --> B\\n~~~"}}'
    exit 0 ;;
  *"NameThisSession"*)
    printf '%s\\n' '{"type":"item.completed","item":{"type":"agent_message","phase":"final_answer","text":"Folio title: The mechanics of attention\\n\\nAn explanation."}}'
    exit 0 ;;
  *"Revise the selected playground"*)
    printf '%s' "$prompt" > revision
    printf '%s\\n' '{"type":"item.completed","item":{"type":"agent_message","phase":"final_answer","text":"## Updated\\n\\n~~~html-live\\n<button>Changed</button>\\n~~~"}}'
    exit 0 ;;
  *"Answer about the selected playground"*)
    printf '%s' "$prompt" > explanation
    echo '{"type":"item.completed","item":{"type":"agent_message","phase":"final_answer","text":"The input changed."}}'
    exit 0 ;;
  *"Build a small interactive playground"*)
    printf '%s' "$prompt" > playground
    printf '%s\\n' '{"type":"item.completed","item":{"type":"agent_message","phase":"final_answer","text":"~~~html-live\\n<input type=range id=weight value=5><input type=password><input type=text><button onclick=this.textContent=42>Try</button><script>window.folioState={steps:7}</script>\\n~~~"}}'
    exit 0 ;;
  *"Ask exactly one short question"*)
    echo '{"type":"item.completed","item":{"type":"agent_message","phase":"final_answer","text":"What would change if the input doubled?"}}'
    exit 0 ;;
  *"Ask exactly one open-ended question"*)
    echo '{"type":"item.completed","item":{"type":"agent_message","phase":"final_answer","text":"Which constraint matters most?"}}'
    exit 0 ;;
  *NoBrowser*)
    echo started >> unattended
    while ! test -f return; do sleep 0.03; done ;;
  *SlowNotebook*)
    echo started >> starts
    while ! test -f finish; do sleep 0.03; done ;;
  *CancelNotebook*)
    trap '' TERM
    sleep 45 &
    echo "$$ $!" > pids
    wait ;;
esac
echo '{"type":"item.completed","item":{"type":"agent_message","phase":"final_answer","text":"Only the final answer."}}'
echo '{"type":"turn.completed"}'
`,
    { mode: 0o755 }
  );
  process.env.PATH = tmp + ":" + process.env.PATH;
  server.listen(address.port, "127.0.0.1");
  await once(server, "listening");
  const p = await browser.newPage({ serviceWorkers: "block" });
  p.setDefaultTimeout(8500);
  await p.addInitScript((project) => {
    const key = "folio:v3:" + project;
    if (!localStorage.getItem(key))
      localStorage.setItem(
        key,
        JSON.stringify({
          repaired: true,
          focus: "old",
          tree: {
            roots: ["old"],
            blocks: {
              old: {
                id: "old",
                kind: "root",
                text: "Old undo session",
                children: ["formula"],
              },
              formula: {
                id: "formula",
                kind: "answer",
                children: [],
                text: String.raw`\[ \frac{dL}{de} = 2e = 20 \]`,
              },
            },
          },
        })
      );
  }, tmp);
  await p.goto(origin);
  await p.locator(".katex .mfrac").waitFor();
  assert.equal(store.read().tree!.blocks.old.text, "Old undo session");
  async function ask(title: string) {
    await p.locator(".bar .new").click();
    await p.locator(".composer textarea").fill(title);
    await p.locator(".composer textarea").press("Enter");
    await p.getByRole("button", { name: "Stop", exact: true }).waitFor();
  }
  async function file(name: string) {
    for (let i = 0; i < 100; i++) {
      try {
        return readFileSync(join(tmp, name), "utf8").trim();
      } catch {
        await p.waitForTimeout(30);
      }
    }
    throw Error("Missing " + name);
  }
  // Lose the request before it reaches the host, then reload the submitting tab.
  await p.route("**/changes", (r) => r.abort(), { times: 1 });
  await ask("SlowNotebook");
  await p
    .locator("#connection-status")
    .getByText(/Reconnecting/)
    .waitFor();
  await p.reload();
  await file("starts");
  const second = await browser.newPage({ serviceWorkers: "block" });
  second.setDefaultTimeout(8500);
  await second.goto(p.url());
  await second.getByRole("button", { name: "Stop", exact: true }).waitFor();
  await ask("CancelNotebook");
  const pids = (await file("pids")).split(" ").map(Number);
  await p.getByRole("button", { name: "Stop", exact: true }).click();
  await p.getByText("Stopped.", { exact: true }).waitFor();
  for (const pid of pids)
    assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
  await p
    .locator(".roots li > button:first-child")
    .filter({ hasText: "SlowNotebook" })
    .click();
  await p.reload();
  await p.getByRole("button", { name: "Stop", exact: true }).waitFor();
  assert.equal(await p.getByText("Hidden progress").count(), 0);
  await p
    .locator(".roots li > button:first-child")
    .filter({ hasText: "undo" })
    .first()
    .click();
  writeFileSync(join(tmp, "finish"), "");
  await p.waitForFunction(() =>
    localStorage
      .getItem(
        Object.keys(localStorage).find((k) => k.startsWith("folio:v3:"))!
      )
      ?.includes("Only the final answer.")
  );
  assert.equal(await p.getByText("Only the final answer.").count(), 0);
  await p
    .locator(".roots li > button:first-child")
    .filter({ hasText: "SlowNotebook" })
    .click();
  await p.getByText("Only the final answer.", { exact: true }).waitFor();
  assert.equal(await file("starts"), "started");
  await second.getByText("Only the final answer.", { exact: true }).waitFor();
  assert.deepEqual(
    await p
      .locator("[data-block]")
      .evaluateAll((rows) => rows.map((row) => row.getAttribute("data-block"))),
    await second
      .locator("[data-block]")
      .evaluateAll((rows) => rows.map((row) => row.getAttribute("data-block")))
  );
  assert.equal(await second.locator("#connection-status").innerText(), "");
  await ask("NoBrowser");
  await file("unattended");
  const addressBeforeClose = p.url();
  await second.close();
  await p.close();
  writeFileSync(join(tmp, "return"), "");
  for (let attempt = 0; attempt < 150; attempt++) {
    const saved = store.read().tree!;
    if (saved.blocks[saved.roots[0]].children.length) break;
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 30);
    });
  }
  const reopened = workspace(tmp, tmp);
  const saved = reopened.read().tree!;
  assert.equal(saved.blocks[saved.roots[0]].children.length, 1);
  reopened.close();
  const fresh = await browser.newPage();
  await fresh.goto(addressBeforeClose);
  await fresh
    .getByText("Only the final answer.", { exact: true })
    .waitFor({ timeout: 6000 });
  assert.equal(readFileSync(join(tmp, "unattended"), "utf8").trim(), "started");
  fresh.setDefaultTimeout(6500);
  assert.equal(
    await fresh
      .locator(".headtools .ask-options, .headtools [data-action=ask]")
      .count(),
    0
  );
  const firstAnswer = fresh.locator(".row[data-kind=answer]").first();
  const options = firstAnswer.locator(".ask-options");
  await firstAnswer.hover();
  await options.click();
  await fresh.keyboard.press("Escape");
  await fresh.locator(".ask-menu").waitFor({ state: "hidden" });
  const passage = fresh.locator(".row .text p").first();
  await passage.evaluate((el) => {
    const range = document.createRange();
    range.setStart(el.firstChild!, 5);
    range.setEnd(el.firstChild!, 21);
    const selection = getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
  });
  await fresh.locator(".pick .ask-options").click();
  await fresh.getByRole("button", { name: /Make a playground/ }).click();
  const toy = fresh.frameLocator("iframe").getByRole("button", { name: "Try" });
  await toy.click();
  await fresh.frameLocator("iframe").getByText("42").waitFor();
  assert.match(
    await file("playground"),
    /Selected passage:\nthe final answer\n/
  );
  const bubble = fresh.getByRole("button", {
    name: "Show prompt: Make a playground",
  });
  await bubble.click();
  await fresh.getByText("Make a playground", { exact: true }).waitFor();
  await fresh
    .getByRole("button", { name: "Hide prompt: Make a playground" })
    .click();
  await fresh
    .getByText("Make a playground", { exact: true })
    .waitFor({ state: "hidden" });
  await fresh.frameLocator("iframe").getByText("42").waitFor();
  const updated = store.read().tree!;
  const source = updated.blocks[updated.blocks[saved.roots[0]].children[0]];
  assert.equal(updated.blocks[source.children[0]].activity, "playground");
  await fresh.reload();
  await toy.waitFor();
  const original = fresh.frameLocator("iframe").first();
  await original.locator("#weight").press("ArrowRight");
  await original.locator("input[type=password]").fill("excluded-value");
  await original.locator("input[type=text]").fill("excluded-text");
  await fresh.getByRole("button", { name: "Ask about this state" }).click();
  await fresh.locator(".snapshot summary").click();
  assert.match(await fresh.locator(".snapshot dl").innerText(), /weight\s*6/);
  await fresh.locator(".composer textarea").fill("What happened?");
  await fresh.locator(".composer textarea").press("Enter");
  await fresh.getByText("The input changed.").waitFor();
  const explanation = await file("explanation");
  assert.match(explanation, /\["weight","6"\]/);
  assert.match(explanation, /\["steps","7"\]/);
  assert.doesNotMatch(explanation, /excluded-value|excluded-text/);
  await fresh.getByRole("button", { name: "Revise", exact: true }).click();
  await fresh.locator(".snapshot summary").click();
  await fresh.getByRole("button", { name: "Remove state" }).click();
  await fresh.locator(".composer textarea").fill("Change the button");
  await fresh.locator(".composer textarea").press("Enter");
  await fresh.frameLocator("iframe").nth(1).getByText("Changed").waitFor();
  const revision = await file("revision");
  assert.match(revision, /this.textContent=42/);
  assert.doesNotMatch(revision, /Playground snapshot|The input changed/);
  await fresh.getByLabel("Open revision").selectOption({ index: 1 });
  await fresh.getByRole("button", { name: /Previous/ }).click();
  assert.equal(await original.locator("#weight").inputValue(), "6");
  await fresh.reload();
  await fresh.getByLabel("Open revision").waitFor();
  await fresh.frameLocator("iframe").nth(1).getByText("Changed").waitFor();
  console.log(
    "Captured state, privacy exclusions, source-only revision and version links passed"
  );
  await fresh.setViewportSize({ width: 360, height: 740 });
  await firstAnswer.hover();
  await options.click();
  const bounds = await fresh.locator(".ask-menu").boundingBox();
  assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= 360);
  await fresh.keyboard.press("ArrowDown");
  await fresh.keyboard.press("Enter");
  await fresh.getByText("What would change if the input doubled?").waitFor();
  await fresh.getByRole("button", { name: "Answer", exact: true }).click();
  await fresh.locator(".composer textarea").fill("I expect twice the output.");
  await fresh.locator(".composer textarea").press("Enter");
  await fresh
    .locator(".kids .kids .kids")
    .getByText("Only the final answer.", { exact: true })
    .waitFor();
  await firstAnswer.hover();
  await options.click();
  await fresh.getByRole("button", { name: /Brainstorm/ }).click();
  await fresh.getByText("Which constraint matters most?").waitFor();
  await fresh.getByRole("button", { name: "Respond", exact: true }).click();
  assert.equal(await fresh.locator(".composer textarea").inputValue(), "");
  const phone = await browser.newPage({
    hasTouch: true,
    isMobile: true,
    viewport: { width: 320, height: 740 },
  });
  phone.setDefaultTimeout(5000);
  await phone.goto(addressBeforeClose);
  const row = phone.locator(".row[data-kind=answer]").first();
  await row.locator(".text").tap();
  await row.locator(".ask-options").tap();
  await phone.touchscreen.tap(2, 2);
  await phone.locator(".ask-menu").waitFor({ state: "hidden" });
  await row.locator(".ask-options").tap();
  await phone.locator(".ask-menu").waitFor();
  await phone.close();
  await fresh.setViewportSize({ width: 1200, height: 800 });
  await fresh.reload();
  const parent = fresh.locator('[data-block="' + source.id + '"]');
  await parent.locator(".text p").evaluate((el) => {
    const range = document.createRange();
    range.setStart(el.firstChild!, 5);
    range.setEnd(el.firstChild!, 21);
    getSelection()!.removeAllRanges();
    getSelection()!.addRange(range);
  });
  await fresh.locator(".pick .ask-options").click();
  await fresh.getByRole("button", { name: /Rewrite…/ }).click();
  await fresh.getByLabel("Rewrite selection").fill("Simplify");
  await fresh.getByLabel("Rewrite selection").press("Enter");
  await fresh.getByText("Only a clearer answer.", { exact: true }).waitFor();
  await fresh.reload();
  await fresh.getByRole("button", { name: "Undo rewrite" }).click();
  await fresh
    .getByText("Only the final answer.", { exact: true })
    .first()
    .waitFor();

  await parent.hover();
  await parent.locator(".ask-options").click();
  await fresh.getByRole("button", { name: /Summarize/ }).click();
  await parent.getByText("A condensed branch.").waitFor();
  assert.equal(await fresh.locator("iframe").count(), 0);
  await parent.getByRole("button", { name: "Unfold", exact: true }).click();
  await original.getByRole("button", { name: "Try" }).waitFor();
  await parent.getByRole("button", { name: "Remove summary" }).click();
  await parent.hover();
  await parent.locator(".ask-options").click();
  await fresh.getByRole("button", { name: /Rewrite…/ }).click();
  await fresh.getByLabel("Rewrite block").fill("Turn this into Mermaid");
  await fresh.getByLabel("Rewrite block").press("Enter");
  await parent.locator("img.mermaid").waitFor();
  await parent.getByRole("button", { name: "Undo rewrite" }).click();
  await fresh.locator(".bar .new").click();
  await fresh
    .locator(".composer textarea")
    .fill("NameThisSession " + "long prompt ".repeat(200));
  await fresh.locator(".composer textarea").press("Enter");
  await fresh
    .getByRole("heading", { name: "The mechanics of attention" })
    .waitFor();
  await fresh.reload();
  assert.equal(await fresh.locator(".opening > div").isVisible(), false);
  await fresh.locator(".opening summary").click();
  assert.match(
    await fresh.locator(".opening > div").innerText(),
    /^NameThisSession/
  );
  console.log(
    "Durable selection rewrite, undo, folded summaries, Mermaid and session naming passed"
  );
  console.log(
    "Passage playground, SQLite reload, quiz reply and brainstorming passed"
  );
  console.log(
    "Interrupted delivery, two observers, closed tabs and SQLite reopen passed"
  );
  console.log(
    "Notebook switching, reconnect, final-only output, scoped Stop and child cleanup passed"
  );
} finally {
  await browser.close();
  await Effect.runPromise(runs.shutdown());
  server.close();
  store.close();
  rmSync(tmp, { force: true, recursive: true });
}
