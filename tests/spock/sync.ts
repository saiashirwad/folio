// Runs of the browser sync client against the SQLite store, recorded as traces
// for sync.spock. Every request waits for the scenario to answer it, so each
// event is one step and holds what the step left behind. No port, no timers.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setImmediate as settled } from "node:timers/promises";

import { connectWorkspace } from "../../src/client/web/sync.ts";
import { diff, type Change } from "../../src/domain/changes.ts";
import { defaultModels } from "../../src/domain/contract.ts";
import { insert, intact, type Tree } from "../../src/domain/tree.ts";
import {
  backupDatabase,
  databaseFile,
  restoreDatabase,
} from "../../src/server/migration.ts";
import { workspace } from "../../src/server/workspace.ts";

type Event = {
  action?: string;
  args?: string[];
  state: Record<string, unknown>;
};
type Trace = { name: string; events: Event[] };

// The model's changes. Each one adds the note of its name below the root.
const ids = {
  a: "00000000-0000-4000-8000-00000000000a",
  b: "00000000-0000-4000-8000-00000000000b",
  w: "00000000-0000-4000-8000-00000000000c",
};
type Name = keyof typeof ids;
const names = Object.keys(ids) as Name[];
const nameOf = (id: string) => {
  const name = names.find((n) => ids[n] === id);
  assert.ok(name, "Unknown change " + id);
  return name;
};
function initial() {
  const tree: Tree = { roots: [], blocks: {} };
  insert(tree, "root", "Topic", undefined, "r");
  return tree;
}
function add(tree: Tree, name: Name): Change {
  const next = structuredClone(tree);
  insert(next, "note", name, "r", name);
  return { ...diff(tree, next), id: ids[name] };
}

const project = "spock";
const outbox = "folio:outbox:" + project + ":";
// The model's KEEP.
const history = 2;

type Call = {
  route: string;
  url: URL;
  body: string;
  answer(status: number, data?: unknown): void;
  fail(): void;
};

function setGlobals(values: Record<string, unknown>) {
  const prior = Object.keys(values).map(
    (name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const
  );
  for (const [name, value] of Object.entries(values))
    Object.defineProperty(globalThis, name, { value, configurable: true });
  return () => {
    for (const [name, descriptor] of prior)
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
  };
}

type Steps = Awaited<ReturnType<typeof start>>["steps"];

function start() {
  const dir = mkdtempSync(join(tmpdir(), "folio-spock-sync-"));
  const file = databaseFile(project, dir);
  const open = () => workspace(project, dir, { history });
  let store = open();
  store.save({ revision: 0, tree: initial() });
  // The backup a restore brings back: the seeded folio, before any change.
  store.close();
  const kept = join(dir, "backup.sqlite");
  backupDatabase(file, kept);
  store = open();

  // Epochs are random. The model counts them in the order the host made them.
  const epochs = [store.head().epoch];
  const epochOf = (epoch: string) => epochs.indexOf(epoch);

  const storage = Object.create({
    getItem(this: Record<string, string>, key: string) {
      return Object.hasOwn(this, key) ? this[key] : null;
    },
    setItem(this: Record<string, string>, key: string, value: string) {
      this[key] = value;
    },
    removeItem(this: Record<string, string>, key: string) {
      delete this[key];
    },
  }) as Record<string, string>;
  const sent = new Map<Name, string>();
  let waiting: Call | undefined;
  const restoreGlobals = setGlobals({
    fetch: (input: string, init?: RequestInit) =>
      new Promise((resolve, reject) => {
        assert.equal(waiting, undefined, "One request at a time");
        const url = new URL(input, "https://folio.test");
        waiting = {
          route: (init?.method ?? "GET") + " " + url.pathname,
          url,
          body: typeof init?.body === "string" ? init.body : "",
          answer: (status, data) =>
            resolve({
              status,
              ok: status >= 200 && status < 300,
              json: () => Promise.resolve(data),
            }),
          fail: () => reject(new TypeError("Connection lost")),
        };
      }),
    localStorage: storage,
    window: new EventTarget(),
    location: { protocol: "https:", reload() {} },
    // No status box: the client skips its messages.
    document: { getElementById: () => null },
  });

  type Tab = NonNullable<Awaited<ReturnType<typeof connectWorkspace>>>;
  let tab: Tab | undefined;
  let opened = false;
  const events: Event[] = [];

  // What the store holds, read from its file as another process would.
  function host() {
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      const receipts = new Map(
        db
          .prepare("SELECT id, revision FROM changes")
          .all()
          .map((row) => [String(row.id), Number(row.revision)])
      );
      const oldest = db
        .prepare("SELECT MIN(revision) AS oldest FROM journal")
        .get()?.oldest;
      const { epoch, revision } = store.head();
      return {
        epoch: epochOf(epoch),
        head: revision,
        floor: oldest ? Number(oldest) - 1 : revision,
        log: names.map((name) => [name, receipts.get(ids[name]) ?? null]),
      };
    } finally {
      db.close();
    }
  }
  // The tab's confirmed copy and receipts are private. The view shows the
  // confirmed copy alone once nothing is queued. `also` carries what a request
  // or response showed of the rest.
  function record(action?: string, args?: string[], also?: object) {
    const queue = Object.keys(storage)
      .filter((key) => key.startsWith(outbox))
      .toSorted()
      .map((key) => nameOf(JSON.parse(storage[key]).id));
    const state: Event["state"] = { ...host(), queue, open: opened };
    if (tab) {
      assert.ok(intact(tab.tree));
      state.view = Object.keys(tab.tree.blocks).filter((id) => id !== "r");
      if (!queue.length) state.confirmed = state.view;
    }
    events.push({
      ...(action && { action }),
      ...(args && { args }),
      state: { ...state, ...also },
    });
  }
  async function request() {
    await settled();
    const call = waiting;
    assert.ok(call, "The client is not waiting on a request");
    waiting = undefined;
    return call;
  }
  function tree() {
    const current = store.read().tree;
    assert.ok(current);
    return current;
  }

  const steps = {
    // Starts a tab. Its first request is the snapshot. The outbox it restored
    // and its first pull follow as requests of their own.
    async open() {
      assert.ok(!opened);
      void connectWorkspace(project, {
        session: {
          tree: initial(),
          focus: "r",
          active: "r",
          provider: "codex",
          models: defaultModels,
        },
        exists: false,
      }).then((connection) => {
        tab = connection ?? undefined;
      });
      const call = await request();
      assert.equal(call.route, "GET /workspace");
      call.answer(200, store.read());
      opened = true;
      await settled();
      record("load");
    },
    close() {
      tab = undefined;
      opened = false;
      record("close");
    },
    submit(name: Name) {
      assert.ok(tab);
      tab.submit(add(tab.tree, name));
      record("submit", [name]);
    },
    // One round of the client's loop: send what is unsent, then pull. Leaving
    // at once keeps the client from scheduling the next round itself.
    cycle() {
      assert.ok(tab);
      tab.listen(() => {})();
    },
    // Answers the client's next request from the store. A lost answer reaches
    // the store and not the client.
    async answer(lost = false) {
      const call = await request();
      if (call.route === "POST /changes") {
        const change = JSON.parse(call.body);
        const name = nameOf(change.id);
        if (sent.has(name))
          assert.equal(call.body, sent.get(name), "Retry changed bytes");
        sent.set(name, call.body);
        const revision = store.apply(change);
        const { epoch } = store.head();
        if (lost) call.fail();
        else call.answer(200, { epoch, revision });
        await settled();
        if (lost) record("lose", [name]);
        else
          record("post", [name], {
            ["receipt[" + name + "]"]: [epochOf(epoch), revision],
          });
        return;
      }
      assert.equal(call.route, "GET /changes");
      const since = Number(call.url.searchParams.get("since"));
      const epoch = call.url.searchParams.get("epoch") ?? "";
      // The request names the tab's history and cursor as the last step left them.
      Object.assign(events.at(-1)!.state, {
        seen: epochOf(epoch),
        cursor: since,
      });
      const page = store.changes(since, epoch);
      if (page === "gone") {
        call.answer(410);
        const read = await request();
        assert.equal(read.route, "GET /workspace");
        read.answer(200, store.read());
      } else if (page === "current") call.answer(204);
      else call.answer(200, page);
      await settled();
      record(page === "gone" ? "resync" : "pull");
    },
    write(name: Name) {
      store.apply(add(tree(), name));
      record("write", [name]);
    },
    restore() {
      store.close();
      restoreDatabase(kept, file);
      store = open();
      epochs.push(store.head().epoch);
      record("restore");
    },
  };
  record();
  return {
    steps,
    events,
    checkConvergence() {
      assert.ok(tab);
      assert.equal(waiting, undefined, "Unanswered request");
      assert.deepEqual(events.at(-1)?.state.queue, [], "Outbox not drained");
      assert.deepEqual(tab.tree, tree(), "Final client and host trees differ");
    },
    stop() {
      restoreGlobals();
      store.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

async function trace(name: string, run: (steps: Steps) => Promise<void>) {
  const fixture = start();
  try {
    // A tab's first pull finds nothing new.
    await fixture.steps.open();
    await fixture.steps.answer();
    await run(fixture.steps);
    fixture.checkConvergence();
    return { name, events: fixture.events };
  } finally {
    fixture.stop();
  }
}

const scenarios: [string, (steps: Steps) => Promise<void>][] = [
  [
    "lost-ack-retry",
    async (s) => {
      s.submit("a");
      s.cycle();
      await s.answer(true);
      // The retry gets the first receipt, and the pull that includes it retires.
      s.cycle();
      await s.answer();
      await s.answer();
    },
  ],
  [
    "retire-after-pull",
    async (s) => {
      s.write("w");
      s.submit("a");
      s.cycle();
      await s.answer();
      // Acknowledged, not yet read back. An edit arrives during the pull.
      s.submit("b");
      await s.answer();
      s.cycle();
      await s.answer();
      await s.answer();
    },
  ],
  [
    "restore-resends-acknowledged",
    async (s) => {
      s.submit("a");
      s.cycle();
      await s.answer();
      s.restore();
      // The receipt is from the replaced history: the change is sent again.
      await s.answer();
      s.cycle();
      await s.answer();
      await s.answer();
    },
  ],
  [
    "receipts-across-histories",
    async (s) => {
      s.submit("a");
      s.submit("b");
      s.cycle();
      await s.answer();
      s.restore();
      await s.answer();
      // B is confirmed in the new history but cannot retire ahead of A.
      await s.answer();
      s.cycle();
      await s.answer();
      await s.answer();
    },
  ],
  [
    "restore-reuses-revision",
    async (s) => {
      s.submit("a");
      s.cycle();
      await s.answer();
      await s.answer();
      // The new history reaches the tab's cursor with other content.
      s.restore();
      s.write("w");
      s.cycle();
      await s.answer();
    },
  ],
  [
    "pruned-history-snapshot",
    async (s) => {
      s.submit("a");
      s.submit("b");
      s.cycle();
      await s.answer();
      await s.answer();
      // A third revision prunes the one after the tab's cursor.
      s.write("w");
      await s.answer();
    },
  ],
  [
    "reload-replays-outbox",
    async (s) => {
      s.submit("a");
      s.cycle();
      await s.answer(true);
      s.close();
      await s.open();
      await s.answer();
      await s.answer();
    },
  ],
];

export async function sync() {
  const traces: Trace[] = [];
  for (const [name, run] of scenarios) traces.push(await trace(name, run));
  return traces;
}
