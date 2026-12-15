// Browser sync and storage failure paths. Run after `pnpm build`.
// Every scenario gets its own server, database and browser profile.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";

import type { Page, Route } from "playwright";

import { diff } from "../src/domain/changes.ts";
import type { Tree } from "../src/domain/tree.ts";
import { http } from "../src/server/http.ts";
import {
  backupDatabase,
  databaseFile,
  restoreDatabase,
} from "../src/server/migration.ts";
import { createRuns } from "../src/server/runs.ts";
import { workspace } from "../src/server/workspace.ts";
import { launchBrowser } from "./browser.ts";
import { bindLoopback, tempDir } from "./disposable.ts";
const browser = await launchBrowser();

function session(id: string, text: string): Tree {
  return {
    roots: [id],
    blocks: {
      [id]: { id, kind: "root", text: "Session " + id, children: [id + "-a"] },
      [id + "-a"]: { id: id + "-a", kind: "answer", text, children: [] },
    },
  };
}
const legacy = (tree: Tree) =>
  JSON.stringify({ repaired: true, focus: tree.roots[0], tree });

async function until(check: () => unknown, what: string) {
  for (let tries = 0; tries < 200; tries++) {
    if (await check()) return;
    await sleep(50);
  }
  assert.fail("Timed out: " + what);
}

async function fixture(t: TestContext, tree?: Tree) {
  const dir = tempDir("folio-sync-");
  const front = await bindLoopback();
  const { origin, server } = front;
  t.after(async () => {
    server.closeAllConnections();
    await server[Symbol.asyncDispose]();
  });
  let store = workspace(dir, dir);
  if (tree) store.save({ revision: 0, tree });
  // Jobs stay queued: no scenario starts a model CLI.
  const runs = { ...createRuns(dir), drain() {} };
  front.serve(http({ origin, project: dir, store, runs }));
  t.after(() => store.close());
  const context = await browser.newContext({
    serviceWorkers: "block",
    acceptDownloads: true,
  });
  const page = await context.newPage();
  page.setDefaultTimeout(12000);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  t.after(async () => {
    await context.close();
    assert.deepEqual(errors, []);
  });
  const name = encodeURIComponent(dir);
  return {
    page,
    get store() {
      return store;
    },
    backup() {
      const file = databaseFile(dir, dir);
      const backup = join(dir, "backup.sqlite");
      function reopen() {
        store = workspace(dir, dir);
        front.serve(http({ origin, project: dir, store, runs }));
      }
      store.close();
      backupDatabase(file, backup);
      reopen();
      return () => {
        store.close();
        restoreDatabase(backup, file);
        reopen();
      };
    },
    keys: {
      v3: "folio:v3:" + dir,
      view: "folio:view:" + dir,
      migrated: "folio:sqlite:" + dir,
      outbox: "folio:outbox:" + name + ":",
      aside: "folio:unsynced:" + name + ":",
    },
    // Fill this origin's storage before the app first runs.
    async prepare(items: Record<string, string>) {
      await page.goto(origin + "/manifest.webmanifest");
      await page.evaluate((entries) => {
        for (const [key, value] of entries) localStorage.setItem(key, value);
      }, Object.entries(items));
    },
    open: () => page.goto(origin),
    text: (id: string) => store.read().tree!.blocks[id]?.text,
  };
}

const banner = (page: Page) => page.locator("#connection-status");
const notice = (page: Page, text: string | RegExp) =>
  banner(page).getByText(text).waitFor();
const press = (page: Page, name: string) =>
  banner(page).getByRole("button", { name, exact: true }).click();
const row = (page: Page, text: string) =>
  page.locator("[data-block] .text").filter({ hasText: text }).first();
const stored = (page: Page, key: string) =>
  page.evaluate((k) => localStorage.getItem(k), key);
const storedKeys = (page: Page, prefix: string) =>
  page.evaluate(
    (p) => Object.keys(localStorage).filter((k) => k.startsWith(p)),
    prefix
  );
// Read IndexedDB the way idb-keyval lays it out.
const indexed = (page: Page, key: string) =>
  page.evaluate(
    (k) =>
      new Promise((resolve, reject) => {
        const open = indexedDB.open("keyval-store");
        open.addEventListener("upgradeneeded", () =>
          open.result.createObjectStore("keyval")
        );
        open.addEventListener("error", () => reject(open.error));
        open.addEventListener("success", () => {
          const request = open.result
            .transaction("keyval")
            .objectStore("keyval")
            .get(k);
          request.addEventListener("success", () => {
            open.result.close();
            resolve(request.result);
          });
        });
      }),
    key
  );
async function edit(page: Page, from: string, to: string) {
  const block = page.locator("[data-block]").filter({ hasText: from }).first();
  await block.hover();
  await block.locator(".text").click();
  const box = page.getByLabel("Edit block");
  await box.fill(to);
  await box.blur();
  await row(page, to).waitFor();
}
async function download(page: Page, button: string) {
  const event = page.waitForEvent("download");
  await press(page, button);
  return readFileSync(await (await event).path(), "utf8");
}
const accept = (page: Page) =>
  page.once("dialog", (dialog) => void dialog.accept());

await test("migration keeps the legacy copy and then saves only navigation", async (t) => {
  const f = await fixture(t);
  const original = legacy(session("mine", "First thought"));
  await f.prepare({ [f.keys.v3]: original });
  await f.open();
  await row(f.page, "First thought").waitFor();
  assert.equal(f.text("mine-a"), "First thought");
  assert.equal(await indexed(f.page, f.keys.migrated), true);
  await f.page.keyboard.press("ArrowUp");
  await edit(f.page, "First thought", "Second thought");
  await until(() => f.text("mine-a") === "Second thought", "edit saved");
  assert.equal(await stored(f.page, f.keys.v3), original);
  const view = JSON.parse((await stored(f.page, f.keys.view))!);
  assert.deepEqual(Object.keys(view).toSorted(), [
    "active",
    "focus",
    "models",
    "provider",
  ]);
  await f.page.reload();
  await row(f.page, "Second thought").waitFor();
});

await test("a second profile is imported once, and marked only after the ack", async (t) => {
  const f = await fixture(t, session("shared", "Server text"));
  const mine = session("extra", "Only on this device");
  const stale = session("shared", "Stale text");
  await f.prepare({
    [f.keys.v3]: legacy({
      roots: [...stale.roots, ...mine.roots],
      blocks: { ...stale.blocks, ...mine.blocks },
    }),
  });
  await f.page.route("**/changes", (r) => r.fulfill({ status: 503 }));
  await f.open();
  await notice(f.page, /Couldn’t import/);
  await row(f.page, "Server text").waitFor();
  assert.equal(await indexed(f.page, f.keys.migrated), undefined);
  assert.equal(f.text("extra-a"), undefined);

  // The server commits, but the response never arrives.
  await f.page.unroute("**/changes");
  await f.page.route("**/changes", async (r) => {
    await r.fetch();
    await r.abort();
  });
  await f.page.reload();
  await notice(f.page, /Couldn’t import/);
  assert.equal(await indexed(f.page, f.keys.migrated), undefined);
  assert.equal(f.text("extra-a"), "Only on this device");

  await f.page.unroute("**/changes");
  let posts = 0;
  f.page.on("request", (r) => {
    if (r.url().endsWith("/changes")) posts++;
  });
  await f.page.reload();
  await row(f.page, "Server text").waitFor();
  assert.equal(await indexed(f.page, f.keys.migrated), true);
  assert.equal(posts, 0);
  assert.deepEqual(f.store.read().tree!.roots, ["shared", "extra"]);
  assert.equal(f.text("shared-a"), "Server text");
});

await test("an expired pairing keeps the edit until reconnect", async (t) => {
  const f = await fixture(t, session("s", "Before"));
  await f.open();
  await f.page.route("**/changes", (r) => r.fulfill({ status: 401 }));
  await edit(f.page, "Before", "After pairing");
  await notice(f.page, "Pairing expired.");
  assert.equal((await storedKeys(f.page, f.keys.outbox)).length, 1);
  assert.equal(f.text("s-a"), "Before");
  await f.page.unroute("**/changes");
  await press(f.page, "Reconnect");
  await until(() => f.text("s-a") === "After pairing", "replayed");
  await until(
    async () => (await storedKeys(f.page, f.keys.outbox)).length === 0,
    "outbox cleared"
  );
});

for (const status of [400, 413]) {
  await test(
    "a rejected edit survives reload and can be downloaded (" + status + ")",
    async (t) => {
      const f = await fixture(t, session("s", "Original"));
      await f.open();
      await f.page.route("**/changes", (r) => r.fulfill({ status }));
      await edit(f.page, "Original", "Unsaved text");
      const reason = status === 413 ? /too large/ : /couldn't save/;
      await notice(f.page, reason);
      await f.page.reload();
      await notice(f.page, reason);
      assert.match(await download(f.page, "Download changes"), /Unsaved text/);
      assert.equal(f.text("s-a"), "Original");
      await f.page.unroute("**/changes");
      await f.page.reload();
      await row(f.page, "Unsaved text").waitFor();
      assert.equal(f.text("s-a"), "Unsaved text");
    }
  );
}

await test("a conflict can be exported and set aside without losing later edits", async (t) => {
  const f = await fixture(t, session("s", "Original"));
  await f.open();
  await f.page.route("**/changes", (r) => r.abort());
  await edit(f.page, "Original", "Mine");
  await notice(f.page, /Reconnecting/);
  const before = f.store.read().tree!;
  const theirs = structuredClone(before);
  theirs.blocks["s-a"].text = "Theirs";
  f.store.apply(diff(before, theirs));
  await f.page.unroute("**/changes");
  await f.page.evaluate(() => dispatchEvent(new Event("online")));
  await notice(f.page, /Two edits conflict/);
  assert.match(await download(f.page, "Download changes"), /Mine/);
  // An edit made after the export must not be swept away with it.
  await edit(f.page, "Mine", "Mine, revised");
  await press(f.page, "Use server copy");
  await notice(f.page, /more edits/);
  assert.equal((await storedKeys(f.page, f.keys.outbox)).length, 2);
  assert.match(await download(f.page, "Download changes"), /Mine, revised/);
  accept(f.page);
  await press(f.page, "Use server copy");
  await row(f.page, "Theirs").waitFor();
  await notice(f.page, /set aside/);
  assert.equal((await storedKeys(f.page, f.keys.outbox)).length, 0);
  assert.equal((await storedKeys(f.page, f.keys.aside)).length, 2);
  assert.match(await download(f.page, "Download"), /Mine, revised/);
  accept(f.page);
  await press(f.page, "Delete device copy");
  await until(
    async () => (await storedKeys(f.page, f.keys.aside)).length === 0,
    "set-aside copy deleted"
  );
  assert.equal(f.text("s-a"), "Theirs");
});

await test(
  "choosing the restored server copy cannot replay a receipt from the old history",
  { timeout: 30000 },
  async (t) => {
    const original = session("s", "Original");
    const f = await fixture(t, original);
    const first = session("s", "First");
    const changes = [
      diff(original, first),
      diff(first, session("s", "Second")),
    ];
    await f.prepare({
      [f.keys.outbox + "1"]: JSON.stringify(changes[0]),
      [f.keys.outbox + "2"]: JSON.stringify(changes[1]),
    });
    // Restore the actual database after commit, before delivery of the receipt.
    const restore = f.backup();
    const firstPost = Promise.withResolvers<Route>();
    await f.page.route("**/changes", (route) => firstPost.resolve(route), {
      times: 1,
    });
    await f.open();
    const route = await firstPost.promise;
    const response = await route.fetch();
    assert.equal(response.status(), 200);
    assert.equal(f.text("s-a"), "First");
    restore();
    assert.equal(f.text("s-a"), "Original");
    await route.fulfill({ response });
    await notice(f.page, /Two edits conflict/);
    const saved = JSON.parse(await download(f.page, "Download changes"));
    assert.deepEqual(saved.changes, JSON.parse(JSON.stringify(changes)));
    accept(f.page);
    await press(f.page, "Use server copy");
    await notice(f.page, /set aside/);
    await row(f.page, "Original").waitFor();
    assert.equal((await storedKeys(f.page, f.keys.outbox)).length, 0);
    assert.equal((await storedKeys(f.page, f.keys.aside)).length, 2);
    assert.equal(f.text("s-a"), "Original");
  }
);

await test("a restore clears undo even when every saved row is identical", async (t) => {
  const f = await fixture(t, session("s", "Original"));
  await f.open();
  await edit(f.page, "Original", "Saved");
  await until(
    async () =>
      f.text("s-a") === "Saved" &&
      (await storedKeys(f.page, f.keys.outbox)).length === 0,
    "saved edit"
  );
  const restore = f.backup();
  const snapshot = f.page.waitForResponse(
    (r) => r.url().endsWith("/workspace") && r.request().method() === "GET"
  );
  restore();
  await snapshot;
  await f.page.waitForResponse(
    (r) => r.url().includes("/changes?") && r.status() === 204
  );
  await f.page.keyboard.press("ControlOrMeta+z");
  await f.page.waitForResponse(
    (r) => r.url().includes("/changes?") && r.status() === 204
  );
  assert.equal(f.text("s-a"), "Saved");
  assert.ok(await row(f.page, "Saved").isVisible());
});

await test("blocked session storage leaves local undo and sync working", async (t) => {
  const f = await fixture(t, session("s", "Original"));
  await f.page.addInitScript(() => {
    Object.defineProperty(window, "sessionStorage", {
      get() {
        throw new DOMException("Disabled", "SecurityError");
      },
    });
  });
  await f.open();
  await edit(f.page, "Original", "Changed");
  await until(() => f.text("s-a") === "Changed", "save");
  await f.page.keyboard.press("ControlOrMeta+z");
  await until(() => f.text("s-a") === "Original", "undo");
  await f.page.reload();
  await row(f.page, "Original").waitFor();
});

await test("a remote fold waits for the open editor to finish", async (t) => {
  const start = session("s", "Branch");
  start.blocks["s-a"].children.push("leaf");
  start.blocks.leaf = {
    id: "leaf",
    kind: "answer",
    text: "Leaf",
    children: [],
  };
  const f = await fixture(t, start);
  await f.open();
  const block = f.page.locator('[data-block="leaf"]');
  await block.hover();
  await block.locator(".text").click();
  const field = f.page.getByLabel("Edit block");
  await field.fill("Local draft");
  const next = structuredClone(start);
  next.blocks["s-a"].collapsed = true;
  next.blocks["s-a"].text = "Folded elsewhere";
  f.store.apply(diff(start, next));
  await row(f.page, "Folded elsewhere").waitFor();
  assert.equal(await field.count(), 1);
  assert.equal(await field.inputValue(), "Local draft");
  await field.blur();
  await until(() => f.text("leaf") === "Local draft", "draft committed");
  await block.waitFor({ state: "detached" });
  assert.equal(f.store.read().tree!.blocks["s-a"].collapsed, true);
});

await test("declining discard after the second backup fails leaves the whole outbox", async (t) => {
  const f = await fixture(t, session("s", "Server"));
  const first = session("s", "First");
  const changes = [
    diff(session("s", "Original"), first),
    diff(first, session("s", "Second")),
  ];
  const queued = changes.map((c) => JSON.stringify(c));
  await f.prepare({
    [f.keys.outbox + "1"]: queued[0],
    [f.keys.outbox + "2"]: queued[1],
  });
  await f.open();
  await notice(f.page, /Two edits conflict/);
  await download(f.page, "Download changes");
  await f.page.evaluate((key) => {
    const save = localStorage.setItem.bind(localStorage);
    Storage.prototype.setItem = function setItem(k, value) {
      if (k === key) throw Error("Full");
      save(k, value);
    };
    IDBObjectStore.prototype.put = () => {
      throw Error("Full");
    };
  }, f.keys.aside + "2");
  const dialogs: string[] = [];
  f.page.on("dialog", async (dialog) => {
    dialogs.push(dialog.message());
    if (dialogs.length === 1) await dialog.accept();
    else await dialog.dismiss();
  });
  await press(f.page, "Use server copy");
  await notice(f.page, /Two edits conflict/);
  assert.match(dialogs[1], /Discard/);
  for (const [i, body] of queued.entries())
    assert.equal(await stored(f.page, f.keys.outbox + (i + 1)), body);
});

await test("a blocked outbox deletion keeps the conflict recoverable until retry", async (t) => {
  const f = await fixture(t, session("s", "Server"));
  const change = diff(session("s", "Before"), session("s", "Mine"));
  const key = f.keys.outbox + "blocked";
  await f.prepare({ [key]: JSON.stringify(change) });
  await f.open();
  await notice(f.page, /Two edits conflict/);
  await download(f.page, "Download changes");
  await f.page.evaluate((blocked) => {
    const remove = localStorage.removeItem.bind(localStorage);
    Storage.prototype.removeItem = function removeItem(name) {
      if (name === blocked) {
        Storage.prototype.removeItem = remove;
        throw Error("Blocked");
      }
      remove(name);
    };
  }, key);
  accept(f.page);
  await press(f.page, "Use server copy");
  await notice(f.page, /Could not clear queued edits/);
  assert.equal(await stored(f.page, key), JSON.stringify(change));
  assert.equal(
    await stored(f.page, f.keys.aside + "blocked"),
    JSON.stringify(change)
  );
  accept(f.page);
  await press(f.page, "Retry");
  await notice(f.page, /set aside/);
  await row(f.page, "Server").waitFor();
  assert.equal(await stored(f.page, key), null);
  assert.equal(f.text("s-a"), "Server");
});

await test("a corrupt queued change is set aside and the rest still send", async (t) => {
  const start = session("s", "Before");
  const f = await fixture(t, start);
  const next = structuredClone(start);
  next.blocks["s-a"].text = "Queued earlier";
  await f.prepare({
    [f.keys.outbox + "1-broken"]: "{nope",
    [f.keys.outbox + "2-shape"]: '{"id":"wrong"}',
    [f.keys.outbox + "3-good"]: JSON.stringify(diff(start, next)),
  });
  // Allow only the startup refresh, so the first render must already be current.
  let refreshes = 0;
  await f.page.route("**/changes?since=*", (r) =>
    refreshes++ ? r.abort() : r.continue()
  );
  await f.open();
  await row(f.page, "Queued earlier").waitFor();
  await f.page.unroute("**/changes?since=*");
  await notice(f.page, /set aside/);
  assert.equal(f.text("s-a"), "Queued earlier");
  assert.equal((await storedKeys(f.page, f.keys.outbox)).length, 0);
  assert.equal(await stored(f.page, f.keys.aside + "1-broken"), "{nope");
  const saved = await download(f.page, "Download");
  assert.match(saved, /\{nope/);
  assert.match(saved, /wrong/);
});

await test("failing to delete an acknowledged change does not stall the queue", async (t) => {
  const f = await fixture(t, session("s", "One"));
  await f.page.addInitScript(() => {
    const remove = localStorage.removeItem.bind(localStorage);
    Storage.prototype.removeItem = function removeItem(key) {
      if (key.startsWith("folio:outbox:")) throw Error("Blocked");
      remove(key);
    };
  });
  await f.open();
  await edit(f.page, "One", "Two");
  await until(() => f.text("s-a") === "Two", "first edit");
  await edit(f.page, "Two", "Three");
  await until(() => f.text("s-a") === "Three", "second edit");
  // The leftovers replay harmlessly.
  await f.page.reload();
  await row(f.page, "Three").waitFor();
  assert.equal(f.text("s-a"), "Three");
});

await test("changes overflow to IndexedDB and replay after a reload", async (t) => {
  const f = await fixture(t, session("s", "Before"));
  await f.page.addInitScript(() => {
    const save = localStorage.setItem.bind(localStorage);
    Storage.prototype.setItem = function setItem(key, value) {
      if (key.startsWith("folio:outbox:")) throw Error("Full");
      save(key, value);
    };
  });
  await f.open();
  await f.page.route("**/changes", (r) => r.abort());
  await edit(f.page, "Before", "Overflowed");
  await notice(f.page, /Reconnecting/);
  await f.page.unroute("**/changes");
  await f.page.reload();
  await row(f.page, "Overflowed").waitFor();
  assert.equal(f.text("s-a"), "Overflowed");
});

await test("a missing IndexedDB copy does not block the server workspace", async (t) => {
  const f = await fixture(t, session("s", "Intact"));
  await f.prepare({ [f.keys.v3]: "indexeddb" });
  await f.open();
  await row(f.page, "Intact").waitFor();
  await notice(f.page, /Couldn’t read/);
  await press(f.page, "Dismiss");
  await f.page.reload();
  await row(f.page, "Intact").waitFor();
  assert.equal(await banner(f.page).textContent(), "");
  await edit(f.page, "Intact", "Still editable");
  await until(() => f.text("s-a") === "Still editable", "edit saved");
  assert.equal(await stored(f.page, f.keys.v3), "indexeddb");
  assert.equal(await indexed(f.page, f.keys.migrated), undefined);
});

await test("an unreadable folio is not replaced without a choice", async (t) => {
  const f = await fixture(t);
  await f.prepare({ [f.keys.v3]: "{damaged" });
  await f.open();
  await notice(f.page, /Couldn’t read/);
  assert.equal(f.store.read().tree, null);
  assert.match(await download(f.page, "Download saved data"), /\{damaged/);
  accept(f.page);
  await press(f.page, "Start without it");
  await f.page.locator("[data-block]").first().waitFor();
  assert.ok(f.store.read().tree);
  assert.equal(await stored(f.page, f.keys.v3), "{damaged");
});

await test("a preference that cannot be saved raises no data warning", async (t) => {
  const f = await fixture(t, session("s", "Calm"));
  await f.page.addInitScript(() => {
    const save = localStorage.setItem.bind(localStorage);
    Storage.prototype.setItem = function setItem(key, value) {
      if (key.startsWith("folio:preferences")) throw Error("Full");
      save(key, value);
    };
  });
  await f.open();
  // A preference change alone writes no session, so nothing can mask a warning.
  await f.page.getByRole("button", { name: "Settings" }).click();
  await f.page.getByRole("button", { name: "Dark", exact: true }).click();
  await f.page.getByRole("button", { name: "Close settings" }).click();
  assert.equal(await f.page.getByText(/Storage full/).count(), 0);
  await edit(f.page, "Calm", "Still calm");
  await until(() => f.text("s-a") === "Still calm", "edit saved");
  assert.equal(await f.page.getByText(/Storage full/).count(), 0);
});

await test("Stop distinguishes an unavailable run from an interrupted run awaiting a save", async (t) => {
  const f = await fixture(t, session("s", "Answer"));
  await f.open();
  await f.page.locator(".bar .new").click();
  await f.page.locator(".composer textarea").fill("Waiting");
  await f.page.locator(".composer textarea").press("Enter");
  for (const [status, error] of [
    [404, "Run unavailable."],
    [503, "Run stopped but not saved yet."],
  ] as const) {
    await f.page.route(
      "**/stop",
      (r) => r.fulfill({ status, json: { error } }),
      { times: 1 }
    );
    const dialog = f.page.waitForEvent("dialog");
    const click = f.page
      .getByRole("button", { name: "Stop", exact: true })
      .click();
    const alert = await dialog;
    await alert.accept();
    await click;
    assert.equal(alert.message(), error);
  }
});

await test("stopping while offline backs off and then reports failure", async (t) => {
  const f = await fixture(t, session("s", "Answer"));
  await f.open();
  await f.page.locator(".bar .new").click();
  await f.page.locator(".composer textarea").fill("Keep running");
  await f.page.locator(".composer textarea").press("Enter");
  const stop = f.page.getByRole("button", { name: "Stop", exact: true });
  await stop.waitFor();
  await until(() => f.store.read().tree!.roots.length === 2, "question saved");
  let attempts = 0;
  await f.page.route("**/changes", async (r) => {
    attempts++;
    await r.abort();
  });
  // Leave a change waiting so that Stop has something to flush.
  await f.page.keyboard.press("e");
  const box = f.page.getByLabel(/Edit (block|title)/);
  await box.fill("Renamed while offline");
  await box.blur();
  await notice(f.page, /Reconnecting/);
  const alert = f.page.waitForEvent("dialog", { timeout: 30000 });
  const started = Date.now();
  await stop.click();
  const dialog = await alert;
  assert.equal(dialog.message(), "Unable to save request.");
  await dialog.accept();
  assert.ok(Date.now() - started >= 7000, "gave up too early");
  assert.ok(attempts <= 12, "hammered the host: " + attempts);
});

await browser.close();
