// The browser sync client against an in-memory host. No server, port or database.
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";

import { Effect } from "effect";

import { connectWorkspace } from "../src/client/web/sync.ts";
import { applyChange, diff, type Change } from "../src/domain/changes.ts";
import { defaultModels } from "../src/domain/contract.ts";
import { insert, type Block, type Tree } from "../src/domain/tree.ts";
import { protocol } from "../src/domain/workspace.ts";

const outbox = "folio:outbox:p:";

function initial() {
  const tree: Tree = { roots: [], blocks: {} };
  insert(tree, "root", "Topic", undefined, "r");
  insert(tree, "answer", "T0", "r", "a");
  insert(tree, "answer", "Other", "r", "b");
  return tree;
}
function plan(tree: Tree, mutate: (next: Tree) => void) {
  const next = structuredClone(tree);
  mutate(next);
  return diff(tree, next);
}
const edit = (tree: Tree, id: string, text: string) =>
  plan(tree, (next) => {
    next.blocks[id].text = text;
  });

type Fault = (respond: () => Response) => Response | Promise<Response>;
type Delta = {
  revision: number;
  put: Block[];
  del: string[];
  roots?: string[];
};

function fakeHost() {
  let tree = initial();
  let epoch = "one";
  let revision = 1;
  let journal: Delta[] = [];
  const receipts = new Map<string, number>();
  const faults: Partial<Record<string, Fault>> = {};
  const posts: string[] = [];
  const reads: string[] = [];
  function commit(change: Change) {
    const prior = receipts.get(change.id);
    if (prior) return prior;
    const next = applyChange(tree, change);
    const delta = diff(tree, next);
    journal.push({
      revision: ++revision,
      put: delta.blocks.flatMap(([, b]) => (b ? [{ ...b }] : [])),
      del: delta.blocks.flatMap(([a, b]) => (a && !b ? [a.id] : [])),
      ...(delta.roots && { roots: [...delta.roots[1]] }),
    });
    tree = next;
    receipts.set(change.id, revision);
    return revision;
  }
  function respond(path: string, url: URL, body: string) {
    if (path === "GET /workspace")
      return Response.json({ epoch, revision, tree });
    if (path === "GET /changes") {
      const since = Number(url.searchParams.get("since"));
      const deltas = journal.filter((delta) => delta.revision > since);
      if (
        url.searchParams.get("epoch") !== epoch ||
        since > revision ||
        deltas.length !== revision - since
      )
        return new Response(null, { status: 410 });
      if (!deltas.length) return new Response(null, { status: 204 });
      return Response.json({ epoch, head: revision, deltas });
    }
    assert.equal(path, "POST /changes");
    try {
      return Response.json({ epoch, revision: commit(JSON.parse(body)) });
    } catch {
      return Response.json({ error: "Conflicting edits" }, { status: 409 });
    }
  }
  async function transport(input: string, init?: RequestInit) {
    const url = new URL(input, "https://folio.test");
    const path = (init?.method ?? "GET") + " " + url.pathname;
    const body = typeof init?.body === "string" ? init.body : "";
    if (init?.method === "POST") {
      assert.equal(
        new Headers(init.headers).get("X-Folio-Protocol"),
        protocol,
        path
      );
      posts.push(body);
    } else reads.push(url.pathname);
    const next = () => respond(path, url, body);
    const fault = faults[path];
    return fault ? await fault(next) : next();
  }
  return {
    faults,
    posts,
    reads,
    commit,
    get tree() {
      return tree;
    },
    prune() {
      journal = [];
    },
    restore() {
      epoch = "two";
      tree = initial();
      journal = [];
      receipts.clear();
    },
    fetch: transport,
  };
}

// Just enough of a browser for the sync client.
function browser(t: TestContext) {
  const host = fakeHost();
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
  const box = {
    text: "",
    buttons: [] as { textContent: string; onclick(): void }[],
    style: {},
    replaceChildren() {
      box.text = "";
      box.buttons = [];
    },
    append(item: string | { textContent: string; onclick(): void }) {
      if (typeof item === "string") box.text += item;
      else box.buttons.push(item);
    },
    removeAttribute() {},
  };
  const downloads: Blob[] = [];
  const window = new EventTarget();
  const globals = {
    fetch: host.fetch,
    localStorage: storage,
    window,
    location: { protocol: "https:", reload() {} },
    document: {
      getElementById: () => box,
      createElement: () => ({ style: {}, click() {} }),
    },
  };
  for (const [name, value] of Object.entries(globals))
    Object.defineProperty(globalThis, name, { value, configurable: true });
  t.mock.method(URL, "createObjectURL", (blob: Blob) => {
    downloads.push(blob);
    return "blob:test";
  });
  t.mock.method(URL, "revokeObjectURL", () => {});
  const stops: (() => void)[] = [];
  t.after(() => {
    for (const stop of stops) stop();
  });
  return {
    host,
    storage,
    box,
    downloads,
    queued: () =>
      Object.keys(storage)
        .filter((key) => key.startsWith(outbox))
        .toSorted()
        .map((key) => storage[key]),
    wake: () => window.dispatchEvent(new Event("online")),
    async connect() {
      const connection = await connectWorkspace("p", {
        session: {
          tree: initial(),
          focus: "r",
          active: "a",
          provider: "codex",
          models: defaultModels,
        },
        exists: false,
      });
      assert.ok(connection, box.text);
      const updates: { tree: Tree; touched: string[] }[] = [];
      const stop = connection.listen((tree, touched) =>
        updates.push({ tree, touched: [...touched].toSorted() })
      );
      stops.push(stop);
      // Let the first cycle, started by listen, finish.
      await sleep(5);
      return { connection, updates, stop };
    },
  };
}

async function until(check: () => unknown, what: string) {
  for (let tries = 0; tries < 300; tries++) {
    if (check()) return;
    await sleep(10);
  }
  assert.fail("Timed out: " + what);
}
// Holds the next response until released.
function hold(faults: Partial<Record<string, Fault>>, path: string) {
  const gate = Promise.withResolvers<void>();
  const reached = Promise.withResolvers<void>();
  faults[path] = async (respond) => {
    delete faults[path];
    reached.resolve();
    await gate.promise;
    return respond();
  };
  return { reached: reached.promise, release: () => gate.resolve() };
}

test("a submitted change is shown at once and retired after its delta", async (t) => {
  const b = browser(t);
  const { connection, updates } = await b.connect();
  const change = edit(connection.tree, "a", "T1");
  const tree = connection.submit(change);
  assert.equal(tree.blocks.a.text, "T1");
  assert.deepEqual(b.queued(), [JSON.stringify(change)]);
  await Effect.runPromise(connection.flush());
  assert.equal(b.host.tree.blocks.a.text, "T1");
  await until(() => !b.queued().length, "retired");
  assert.deepEqual(b.host.posts, [JSON.stringify(change)]);
  // The host's after-image matched what was shown.
  assert.deepEqual(updates, []);
});

test("remote updates name the touched blocks and keep other references", async (t) => {
  const b = browser(t);
  const { connection, updates } = await b.connect();
  const { a, b: other } = connection.tree.blocks;
  b.host.commit(edit(b.host.tree, "a", "Remote"));
  b.wake();
  await until(() => updates.length, "update");
  assert.deepEqual(updates[0].touched, ["a"]);
  assert.equal(updates[0].tree.blocks.a.text, "Remote");
  assert.equal(updates[0].tree.blocks.b, other);
  assert.notEqual(connection.tree.blocks.a, a);
  assert.equal(updates[0].tree.blocks, connection.tree.blocks);
  assert.deepEqual(b.queued(), []);
});

test("missing history is recovered from a snapshot", async (t) => {
  const b = browser(t);
  const { connection, updates } = await b.connect();
  const other = connection.tree.blocks.b;
  b.host.commit(
    plan(b.host.tree, (next) => {
      insert(next, "note", "New", "r", "n");
      next.blocks.r.children = ["n", "b"];
      delete next.blocks.a;
    })
  );
  b.host.prune();
  b.host.reads.length = 0;
  b.wake();
  await until(() => updates.length, "update");
  assert.deepEqual(b.host.reads.slice(0, 2), ["/changes", "/workspace"]);
  assert.deepEqual(updates[0].touched, ["a", "n", "r"]);
  assert.equal(connection.tree.blocks.a, undefined);
  assert.equal(connection.tree.blocks.b, other);
});

test("a queued insertion is replayed over another writer's insertion", async (t) => {
  const b = browser(t);
  const { connection, updates } = await b.connect();
  b.host.commit(
    plan(b.host.tree, (next) => {
      insert(next, "note", "Theirs", "r", "theirs");
    })
  );
  const read = hold(b.host.faults, "GET /changes");
  b.wake();
  await read.reached;
  const change = plan(connection.tree, (next) => {
    insert(next, "note", "Mine", "r", "mine");
  });
  const bytes = JSON.stringify(change);
  connection.submit(change);
  read.release();
  await until(() => updates.length, "rebased");
  assert.deepEqual(updates[0].tree.blocks.r.children.toSorted(), [
    "a",
    "b",
    "mine",
    "theirs",
  ]);
  await until(() => !b.queued().length, "retired");
  assert.deepEqual(b.host.posts, [bytes]);
  assert.deepEqual(
    connection.tree.blocks.r.children,
    b.host.tree.blocks.r.children
  );
});

test("a conflict keeps the draft and the original bytes", async (t) => {
  const b = browser(t);
  const { connection, updates } = await b.connect();
  b.host.commit(edit(b.host.tree, "a", "Theirs"));
  const read = hold(b.host.faults, "GET /changes");
  b.wake();
  await read.reached;
  const change = edit(connection.tree, "a", "Mine");
  const bytes = JSON.stringify(change);
  connection.submit(change);
  read.release();
  await until(() => b.box.text.startsWith("Two edits conflict."), "conflict");
  assert.equal(connection.tree.blocks.a.text, "Mine");
  assert.deepEqual(updates, []);
  assert.deepEqual(b.queued(), [bytes]);
  assert.equal(b.host.tree.blocks.a.text, "Theirs");
  await assert.rejects(Effect.runPromise(connection.flush()));
  b.box.buttons[0].onclick();
  assert.deepEqual(JSON.parse(await b.downloads[0].text()).changes, [
    JSON.parse(bytes),
  ]);
});

test("a lost acknowledgement resends the same bytes and keeps the answer", async (t) => {
  const b = browser(t);
  const first = await b.connect();
  const runId = crypto.randomUUID();
  const ask = plan(first.connection.tree, (next) => {
    Object.assign(insert(next, "question", "Why?", "r", "q"), {
      runId,
      state: "running",
    });
  });
  b.host.faults["POST /changes"] = (respond) => {
    respond();
    throw new TypeError("Connection lost");
  };
  first.connection.submit(ask);
  await until(() => b.box.text.startsWith("Reconnecting."), "warning");
  first.stop();
  // The run completes and the journal is pruned before this browser returns.
  b.host.commit(
    plan(b.host.tree, (next) => {
      delete next.blocks.q.state;
      delete next.blocks.q.runId;
      insert(next, "answer", "Once", "q", "once");
    })
  );
  b.host.prune();
  delete b.host.faults["POST /changes"];
  const { connection } = await b.connect();
  assert.deepEqual(b.queued(), []);
  assert.equal(new Set(b.host.posts).size, 1);
  assert.equal(b.host.posts.at(-1), JSON.stringify(ask));
  assert.equal(connection.tree.blocks.q.state, undefined);
  assert.deepEqual(connection.tree.blocks.q.children, ["once"]);
  assert.deepEqual(connection.tree.blocks.r.children, ["a", "b", "q"]);
});

test("offline changes stay queued and send in order when the host returns", async (t) => {
  const b = browser(t);
  const { connection } = await b.connect();
  b.host.faults["POST /changes"] = () => {
    throw new TypeError("Offline");
  };
  // The clock steps backwards between the two edits.
  const clock = t.mock.method(Date, "now", () => 2_000_000_000_000);
  const one = edit(connection.tree, "a", "T1");
  connection.submit(one);
  clock.mock.mockImplementation(() => 1_000_000_000_000);
  const two = edit(connection.tree, "a", "T2");
  connection.submit(two);
  const bytes = [one, two].map((change) => JSON.stringify(change));
  assert.deepEqual(b.queued(), bytes);
  await until(() => b.box.text.startsWith("Reconnecting."), "warning");
  delete b.host.faults["POST /changes"];
  b.wake();
  await until(() => !b.queued().length, "sent");
  assert.equal(b.host.tree.blocks.a.text, "T2");
  await until(() => !b.box.text, "warning cleared");
});

test("a restored host is sent an acknowledged change it no longer has", async (t) => {
  const b = browser(t);
  const { connection } = await b.connect();
  b.host.faults["GET /changes"] = (respond) => {
    delete b.host.faults["GET /changes"];
    b.host.restore();
    return respond();
  };
  const change = edit(connection.tree, "a", "T1");
  connection.submit(change);
  await until(() => !b.queued().length, "retired");
  assert.equal(b.host.tree.blocks.a.text, "T1");
  assert.equal(connection.tree.blocks.a.text, "T1");
  assert.deepEqual(b.host.posts, [
    JSON.stringify(change),
    JSON.stringify(change),
  ]);
});

test("an obsolete client keeps its queue and asks for a reload", async (t) => {
  const b = browser(t);
  const { connection, stop } = await b.connect();
  b.host.faults["POST /changes"] = () => new Response(null, { status: 426 });
  const change = edit(connection.tree, "a", "T1");
  connection.submit(change);
  await until(() => b.box.text.startsWith("Folio was updated."), "message");
  assert.deepEqual(
    b.box.buttons.map((button) => button.textContent),
    ["Reload", "Download changes"]
  );
  await assert.rejects(Effect.runPromise(connection.flush()));
  assert.deepEqual(b.queued(), [JSON.stringify(change)]);
  assert.equal(b.host.posts.length, 1);
  // Reload under the new protocol. Pre-history bodies replay byte-for-byte.
  stop();
  delete b.host.faults["POST /changes"];
  await b.connect();
  await until(() => !b.queued().length, "replayed after upgrade");
  assert.equal(b.host.tree.blocks.a.text, "T1");
  assert.equal(b.host.posts[1], JSON.stringify(change));
});
