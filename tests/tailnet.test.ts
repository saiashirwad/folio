import assert from "node:assert/strict";
import { test } from "node:test";

import { tailnetHost } from "../src/domain/tailnet.ts";

test("the launcher only accepts private Folio device names and origins", () => {
  const host = "mac-1.tail123.ts.net";
  for (const input of [host, "https://" + host])
    assert.equal(tailnetHost(input), host);
  assert.equal(
    tailnetHost("  HTTPS://MAC-1.tail123.ts.net:8443/ "),
    host + ":8443"
  );
  assert.equal(tailnetHost(host + ":8443"), host + ":8443");
  assert.equal(tailnetHost("https://" + host + ":10000/"), host + ":10000");
  assert.equal(tailnetHost(host + "/open"), host);
  assert.equal(tailnetHost("HTTPS://" + host + ":8443/open"), host + ":8443");
  for (const input of [
    host + ":10001",
    "",
    "http://" + host,
    host + ".evil.test",
    "evil.test@" + host,
    host + "@evil.test",
    host + ":443",
    host + "/pair",
    host + "/OPEN",
    host + "/open/",
    host + "/opening",
    host + "//open",
    host + "open",
    host + "/open/../pair",
    host + "/open?code=123",
    host + ":8443/open#token",
    "https://evil.test/open",
    host + "?code=123",
    host + "#token",
    "https://127.0.0.1",
    "javascript:alert(1)",
    "ts.net",
    "bad-.tail.ts.net",
    "a..ts.net",
    "0123456789abcdef",
  ])
    assert.equal(tailnetHost(input), undefined, input);
});
