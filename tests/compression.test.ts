import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { get, type IncomingHttpHeaders } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { brotliDecompressSync, gunzipSync } from "node:zlib";

import { insert, type Tree } from "../src/domain/tree.ts";
import { http } from "../src/server/http.ts";
import { pairing } from "../src/server/pair.ts";
import { workspace } from "../src/server/workspace.ts";
import { listen } from "./disposable.ts";

const origin = "https://folio.example.test:8443";
type Reply = { status: number; headers: IncomingHttpHeaders; body: Buffer };

async function host(t: TestContext, paired: boolean, blocks = 200) {
  const dir = mkdtempSync(join(tmpdir(), "folio-compression-"));
  const store = workspace("test", dir);
  const tree: Tree = { roots: [], blocks: {} };
  const root = insert(tree, "root", "Topic");
  for (let i = 0; i < blocks; i++)
    insert(tree, "note", "Paragraph é " + i, root.id);
  store.save({ revision: 0, tree });
  const auth = pairing();
  const cookie = auth.accept(auth.rotate())!.split(";")[0];
  const server = http({
    origin,
    store,
    project: "test",
    ...(paired && { auth }),
  });
  t.after(() => {
    server.close();
    server.closeAllConnections();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const port = await listen(server);
  const open = (path: string, accept?: string, session = cookie) =>
    get({
      host: "127.0.0.1",
      port,
      path,
      headers: {
        host: new URL(origin).host,
        cookie: session,
        ...(accept !== undefined && { "accept-encoding": accept }),
      },
    });
  const read = (...args: Parameters<typeof open>) =>
    new Promise<Reply>((resolve, reject) => {
      open(...args)
        .on("error", reject)
        .on("response", (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (chunk: Buffer) => chunks.push(chunk));
          res.on("end", () =>
            resolve({
              status: res.statusCode!,
              headers: res.headers,
              body: Buffer.concat(chunks),
            })
          );
        });
    });
  return { store, open, read, root: root.id };
}

test("a paired device gets a compressed workspace in a coding it accepts", async (t) => {
  const { store, read } = await host(t, true);
  const expected = JSON.parse(JSON.stringify(store.read()));
  for (const [accept, coding] of [
    ["gzip, deflate, br, zstd", "br"],
    ["gzip;q=1, br;q=0.1", "br"],
    ["GZIP, BR;Q=0", "gzip"],
    ["br;q=0.000, gzip", "gzip"],
    ["*", "br"],
    ["br;q=0, *;q=0.5", "gzip"],
    ["br;q=0, gzip;q=0", undefined],
    ["*;q=0", undefined],
    ["brotli, x-br", undefined],
    ["", undefined],
    [undefined, undefined],
  ] as const) {
    const { headers, body } = await read("/workspace", accept);
    assert.equal(headers["content-encoding"], coding, accept);
    assert.equal(headers["content-length"], String(body.length));
    assert.equal(headers.vary, "Accept-Encoding");
    assert.equal(headers["content-type"], "application/json");
    assert.equal(headers["cache-control"], "no-store");
    assert.equal(headers["x-content-type-options"], "nosniff");
    assert.match(String(headers["content-security-policy"]), /default-src/);
    const text =
      coding === "br"
        ? brotliDecompressSync(body)
        : coding
          ? gunzipSync(body)
          : body;
    assert.deepEqual(JSON.parse(text.toString()), expected);
  }
});

test("missed changes are compressed, and small, empty and refused replies are not", async (t) => {
  const { store, read, root } = await host(t, true);
  const { epoch } = store.head();
  const before = store.read().tree!.blocks[root];
  store.apply({
    id: crypto.randomUUID(),
    blocks: [[before, { ...before, text: "Renamed" }]],
  });
  const changes = "/changes?epoch=" + epoch + "&since=";
  const page = await read(changes + "1", "br");
  assert.equal(page.headers["content-encoding"], "br");
  assert.equal(JSON.parse(brotliDecompressSync(page.body).toString()).head, 2);
  for (const [path, status, session] of [
    [changes + "2", 204],
    ["/workspace?since=2&epoch=" + epoch, 204],
    [changes + "9", 410],
    ["/changes?since=x", 400],
    ["/project", 200],
    ["/missing", 404],
    ["/workspace", 401, ""],
  ] as const) {
    const reply = await read(path, "br", session);
    assert.equal(reply.status, status, path);
    assert.equal(reply.headers["content-encoding"], undefined, path);
    assert.equal(reply.headers["cache-control"], "no-store");
  }
});

test("the local listener never compresses", async (t) => {
  const { read } = await host(t, false);
  const { headers, body } = await read("/workspace", "gzip, br");
  assert.equal(headers["content-encoding"], undefined);
  assert.equal(headers["content-length"], String(body.length));
  JSON.parse(body.toString());
});

test("a phone that disconnects while the workspace compresses leaves the host serving", async (t) => {
  const { store, open, read } = await host(t, true, 20_000);
  const errors = t.mock.method(console, "error", () => {});
  const original = store.read;
  let reads = 0;
  t.mock.method(store, "read", () => {
    reads++;
    return original();
  });
  const requests = Array.from({ length: 4 }, () =>
    open("/workspace", "br").on("error", () => {})
  );
  while (reads < requests.length) await sleep(1);
  for (const req of requests) req.destroy();
  const next = await read("/workspace", "br");
  assert.equal(next.status, 200);
  assert.equal(
    Object.keys(
      JSON.parse(brotliDecompressSync(next.body).toString()).tree.blocks
    ).length,
    20_001
  );
  assert.equal(errors.mock.calls.length, 0);
});
