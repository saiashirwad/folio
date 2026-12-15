import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { protocol } from "../src/domain/workspace.ts";
import { http } from "../src/server/http.ts";
import { pairing } from "../src/server/pair.ts";
import { workspace } from "../src/server/workspace.ts";

const sample = {
  roots: ["r"],
  blocks: {
    r: { id: "r", kind: "root", text: "Topic", children: ["a"] },
    a: { id: "a", kind: "answer", text: "Related", children: [], heading: 2 },
  },
};
test("atomic snapshots keep metadata and reject stale or cyclic trees", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "folio-host-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = workspace("test", dir);
  assert.equal(store.save({ revision: 0, tree: sample }), 1);
  assert.equal(store.save({ revision: 0, tree: sample }), false);
  const bad = structuredClone(sample);
  bad.blocks.r.children.push("r");
  assert.throws(() => store.save({ revision: 1, tree: bad }));
  assert.deepEqual(workspace("test", dir).read(), {
    epoch: store.head().epoch,
    revision: 1,
    tree: sample,
  });
});
test("only a paired device can read or change a private workspace", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "folio-pair-"));
  const auth = pairing();
  const origin = "https://folio.example.test:8443";
  const store = workspace("test", dir);
  const server = http({ origin, auth, store, project: "test" });
  t.after(() => {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const { port } = address;
  const { request } = await import("node:http");
  function send(route: string, body?: string, cookie = "", from = origin) {
    return new Promise<{
      status: number;
      cookie?: string | undefined;
      data: string;
      cache?: string | undefined;
    }>((accept, reject) => {
      const req = request(
        {
          host: "127.0.0.1",
          port,
          path: route,
          method: body ? "POST" : "GET",
          headers: {
            host: new URL(origin).host,
            origin: from,
            cookie,
            "X-Folio-Protocol": protocol,
            "content-type": "application/json",
          },
        },
        (res) => {
          let data = "";
          res.on("data", (chunk) => (data += chunk));
          res.on("end", () =>
            accept({
              status: res.statusCode!,
              cache: res.headers["cache-control"],
              cookie: res.headers["set-cookie"]?.[0],
              data,
            })
          );
        }
      );
      req.on("error", reject);
      req.end(body);
    });
  }
  for (const path of [
    "/project",
    "/workspace",
    "/changes",
    "/stop",
    "/image?path=photo.png",
    "/visual.html",
  ])
    assert.equal(
      (
        await send(
          path,
          ["/changes", "/stop"].includes(path) ? "{}" : undefined
        )
      ).status,
      401
    );
  const code = auth.rotate();
  assert.equal((await send("/pair", "code=wrong")).status, 403);
  const refused = await send("/b/demo", "code=wrong");
  assert.equal(refused.status, 403);
  assert.match(refused.data, /href="\/b\/demo"/);
  const paired = await send("/pair", "code=" + code);
  assert.equal(paired.status, 303);
  assert.match(paired.cookie!, /HttpOnly; Secure; SameSite=Strict/);
  assert.equal((await send("/pair", "code=" + code)).status, 403);
  const cookie = paired.cookie!.split(";")[0];
  assert.equal((await send("/project", undefined, cookie)).status, 200);
  // Stopping names a run this host is executing. Nothing else starts or reads one.
  const run = JSON.stringify({ runId: crypto.randomUUID() });
  const gone = await send("/stop", run, cookie);
  assert.equal(gone.status, 404);
  assert.match(gone.data, /Run unavailable/);
  for (const path of ["/ask", "/result"])
    assert.match((await send(path, run, cookie)).data, /Unknown operation/);
  const payload = JSON.stringify({ revision: 0, tree: sample });
  assert.equal((await send("/workspace", payload, cookie)).status, 409);
  assert.equal(store.save(JSON.parse(payload)), 1);
  assert.equal(
    (await send("/workspace", payload, cookie, "https://other.invalid")).status,
    403
  );
  assert.equal((await send("/workspace", payload, cookie)).status, 409);
  assert.equal(
    (
      await send(
        "/workspace?since=1&epoch=" + store.head().epoch,
        undefined,
        cookie
      )
    ).status,
    204
  );
  assert.equal(
    (
      await send(
        "/workspace",
        JSON.stringify({ revision: 1, tree: sample }),
        cookie
      )
    ).status,
    200
  );
  assert.equal(
    JSON.parse((await send("/workspace", undefined, cookie)).data).revision,
    2
  );

  const read = () => send("/workspace", undefined, cookie);
  assert.equal((await read()).cache, "no-store");
  assert.equal(
    (await send("/assets/missing-12345678.js", undefined, cookie)).status,
    404
  );
  for (const invalid of ["{", "{}"]) {
    assert.equal((await send("/changes", invalid, cookie)).status, 400);
  }
  const logs = t.mock.method(console, "error", () => {});
  assert.equal((await send("//")).status, 400);
  assert.equal(logs.mock.calls.length, 0);
  const fail = () => {
    throw Error("Simulated storage failure");
  };
  t.mock.method(store, "read", fail);
  t.mock.method(store, "apply", fail);
  for (const reply of [
    await read(),
    await send(
      "/changes",
      JSON.stringify({ id: crypto.randomUUID(), blocks: [] }),
      cookie
    ),
  ]) {
    assert.equal(reply.status, 500);
    assert.doesNotMatch(reply.data, /Simulated/);
    assert.equal(reply.cache, "no-store");
  }
  assert.equal(logs.mock.calls.length, 2);
});
