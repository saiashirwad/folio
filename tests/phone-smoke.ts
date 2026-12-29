import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, X509Certificate } from "node:crypto";
import { copyFileSync, readFileSync } from "node:fs";
import { request, type Server } from "node:http";
import { createServer } from "node:https";
import { join } from "node:path";

import { http } from "../src/server/http.ts";
import { pairing } from "../src/server/pair.ts";
import { workspace } from "../src/server/workspace.ts";
// Exercise the loopback gateway through a disposable HTTPS proxy, with no tailnet changes.
import { launchBrowser } from "./browser.ts";
import { bindLoopback, listen, tempDir } from "./disposable.ts";

const tmp = tempDir("folio-smoke-");
let browser: Awaited<ReturnType<typeof launchBrowser>> | undefined;
let store: ReturnType<typeof workspace> | undefined;
const servers: Server[] = [];
async function start(server: Server) {
  servers.push(server);
  return listen(server);
}
try {
  const project = tmp;
  copyFileSync("public/icon-192.png", join(tmp, "icon.png"));
  store = workspace(project, tmp);
  const auth = pairing();
  const key = join(tmp, "test.key"),
    cert = join(tmp, "test.crt");
  execFileSync(
    "openssl",
    [
      "req",
      "-new",
      "-x509",
      "-nodes",
      "-newkey",
      "rsa:2048",
      "-days",
      "1",
      "-subj",
      "/CN=localhost",
      "-keyout",
      key,
      "-out",
      cert,
    ],
    { stdio: "ignore" }
  );
  // Chromium checks service worker TLS separately from page navigation.
  // Trust only this test's ephemeral certificate.
  const publicKey = new X509Certificate(readFileSync(cert)).publicKey.export({
    type: "spki",
    format: "der",
  });
  const pin = createHash("sha256").update(publicKey).digest("base64");
  browser = await launchBrowser([
    "--ignore-certificate-errors-spki-list=" + pin,
  ]);
  // Nothing here starts an agent. If a change ever does, keep real CLIs and
  // logins out of reach.
  process.env.PATH = "/usr/bin:/bin";
  process.env.HOME = tmp;
  let gateway: number;
  const tls = createServer(
    { key: readFileSync(key), cert: readFileSync(cert) },
    (req, res) => {
      const upstream = request(
        {
          hostname: "127.0.0.1",
          port: gateway,
          path: req.url,
          method: req.method,
          headers: req.headers,
        },
        (result) => {
          res.writeHead(result.statusCode!, result.headers);
          result.pipe(res);
        }
      );
      req.pipe(upstream);
    }
  );
  const remote = "https://127.0.0.1:" + (await start(tls));
  gateway = await start(http({ project, store, auth, origin: remote }));
  const desktop = await bindLoopback();
  servers.push(desktop.server);
  const local = desktop.origin;
  desktop.serve(http({ project, store, origin: local }));
  const computer = await browser.newPage();
  const mobile = await browser.newPage({
    hasTouch: true,
    isMobile: true,
    viewport: { width: 390, height: 844 },
  });
  for (const page of [computer, mobile]) {
    page.setDefaultTimeout(8500);
    page.on("pageerror", (err) => console.error(err.message));
  }
  const asset = computer.waitForResponse(
    (response) =>
      response.url().startsWith(local + "/assets/") &&
      response.url().endsWith(".js")
  );
  const shell = await computer.goto(local);
  assert.equal(shell?.headers()["cache-control"], "no-store");
  assert.match(
    (await asset).headers()["cache-control"],
    /private, .*immutable/
  );
  await computer
    .getByText("Keep a history of edits", { exact: true })
    .first()
    .waitFor();
  await computer.keyboard.press("Enter");
  await computer.getByLabel("Edit block").fill("From desktop");
  const saved = computer.waitForResponse(
    (res) =>
      res.url().endsWith("/changes") &&
      res.request().method() === "POST" &&
      res.ok(),
    { timeout: 2500 }
  );
  await computer.getByLabel("Edit block").press("Tab");
  await saved;
  const rootUrl = computer.url();
  await computer
    .getByRole("button", { name: "Zoom into From desktop" })
    .click();
  const branch = new URL(computer.url()).pathname;
  assert.match(branch, /^\/b\//);
  assert.notEqual(computer.url(), rootUrl);
  await computer.goBack();
  await computer.waitForURL(rootUrl);
  await computer.goForward();
  await computer.waitForURL(local + branch);
  await computer.reload();
  await computer
    .locator(".head")
    .getByText("From desktop", { exact: true })
    .waitFor();
  const launcher = "https://launcher.test/";
  const launch = async () => {
    await mobile.goto(launcher);
    await mobile.getByText("Open workspace").click();
    await mobile.waitForURL(remote + "/");
  };
  await mobile.route(launcher, (r) =>
    r.fulfill({
      contentType: "text/html",
      body: '<a href="' + remote + '/open">Open workspace</a>',
    })
  );
  await launch();
  await mobile.getByLabel("Pairing code").waitFor();
  await mobile.goto(remote + branch);
  await mobile.getByLabel("Pairing code").fill(auth.rotate());
  const script = mobile.waitForResponse(
    (res) => /\/assets\/index-.*\.js$/.test(res.url()) && res.ok()
  );
  const snapshot = mobile.waitForResponse(
    (res) => new URL(res.url()).pathname === "/workspace" && res.ok()
  );
  await mobile.getByRole("button", { name: "Connect" }).click();
  for (const reply of [await script, await snapshot]) {
    assert.equal(reply.headers()["content-encoding"], "br");
    assert.equal(reply.headers().vary, "Accept-Encoding");
  }
  await mobile.getByText("From desktop", { exact: true }).first().waitFor();
  assert.equal(mobile.url(), remote + branch);
  await mobile.locator(".more").click();
  await mobile.getByLabel("Edit block").fill("From phone");
  await mobile.getByLabel("Edit block").blur();
  await computer.getByText("From phone", { exact: true }).first().waitFor();
  await mobile.locator(".more").click();
  await mobile.getByLabel("Edit block").fill(`~~~html-live
<button onclick="this.textContent='Clicked'">Ready</button>
~~~`);
  await mobile.getByLabel("Edit block").blur();
  const frame = mobile.frameLocator("iframe");
  await frame.getByText("Ready").click();
  await frame.getByText("Clicked").waitFor();
  await mobile.locator(".more").click();
  await mobile.getByLabel("Edit block").fill("![Test icon](icon.png)");
  await mobile.getByLabel("Edit block").blur();
  await mobile.waitForFunction(
    () =>
      (document.querySelector<HTMLImageElement>('img[alt="Test icon"]')
        ?.naturalWidth ?? 0) > 0
  );
  assert.ok(await mobile.locator("link[rel=manifest]").count());
  const manifest = await mobile.evaluate(
    async () => await (await fetch("/manifest.webmanifest")).json()
  );
  assert.equal(manifest.display, "standalone");
  await mobile.waitForFunction(
    async () => !!(await navigator.serviceWorker.getRegistration())?.active
  );
  // A cross-site launch must reuse the existing Strict cookie without re-pairing.
  await launch();
  await mobile.getByText("From desktop", { exact: true }).first().waitFor();
  assert.equal(await mobile.getByLabel("Pairing code").count(), 0);
  // A lost connection should show only the offline instructions. Retrying
  // after reconnection should reuse the existing private session.
  await mobile.unroute(launcher);
  await mobile.reload();
  await mobile.waitForFunction(() => !!navigator.serviceWorker.controller);
  await mobile.context().setOffline(true);
  await mobile.reload();
  await mobile.getByText(/Can’t reach your computer/).waitFor();
  assert.equal(
    await mobile.getByText("From desktop", { exact: true }).count(),
    0
  );
  await mobile.context().setOffline(false);
  await mobile.getByRole("link", { name: "Try again" }).click();
  await mobile.getByText("From desktop", { exact: true }).first().waitFor();
  await computer.goto(local + "/b/constructor");
  await computer.locator(".route-notice").waitFor();
  assert.equal(computer.url(), local + branch);
  console.log(
    "HTTPS pairing, phone and desktop sync in both directions, manifest and offline recovery passed"
  );
} finally {
  await browser?.close();
  for (const server of servers) {
    server.close();
    server.closeAllConnections();
  }
  store?.close();
}
