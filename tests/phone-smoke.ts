// Exercise the loopback gateway through a disposable HTTPS proxy, with no tailnet changes.
import { chromium } from "playwright";
import { createServer } from "node:https";
import { request, type Server } from "node:http";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import assert from "node:assert/strict";
import { http } from "../src/server/http.ts";
import { pairing } from "../src/server/pair.ts";
import { workspace } from "../src/server/workspace.ts";

const tmp = mkdtempSync(join(tmpdir(), "folio-smoke-"));
const browser = await chromium.launch({ executablePath: process.env.CHROME });
const servers: Server[] = [];
async function start(server: Server) {
  servers.push(server);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw Error();
  return address.port;
}
try {
  const project = tmp;
  copyFileSync("public/icon-192.png", join(tmp, "icon.png"));
  const store = workspace(project, tmp);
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
    { stdio: "ignore" },
  );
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
        },
      );
      req.pipe(upstream);
    },
  );
  const remote = "https://127.0.0.1:" + (await start(tls));
  gateway = await start(http({ project, store, auth, origin: remote }));
  const desktopServer = createServer({
    key: readFileSync(key),
    cert: readFileSync(cert),
  });
  const port = await start(desktopServer);
  await new Promise<void>((done) => desktopServer.close(() => done()));
  const local = "http://127.0.0.1:" + port;
  const desktop = http({ project, store, origin: local });
  servers.push(desktop);
  desktop.listen(port, "127.0.0.1");
  await once(desktop, "listening");
  const computer = await browser.newPage();
  const mobile = await browser.newPage({
    ignoreHTTPSErrors: true,
    hasTouch: true,
    isMobile: true,
    viewport: { width: 390, height: 844 },
  });
  for (const page of [computer, mobile]) {
    page.setDefaultTimeout(8500);
    page.on("pageerror", (err) => console.error(err.message));
  }
  await computer.goto(local);
  await computer
    .getByText("Keep a history of edits", { exact: true })
    .first()
    .waitFor();
  await computer.keyboard.press("Enter");
  await computer.getByLabel("Edit block").fill("From desktop");
  await computer.getByLabel("Edit block").press("Tab");
  await computer
    .waitForResponse(
      (res) =>
        res.url().endsWith("/workspace") &&
        res.request().method() === "POST" &&
        res.ok(),
      { timeout: 2500 },
    )
    .catch(() => {});
  await mobile.goto(remote);
  await mobile.getByLabel("Pairing code").fill(auth.rotate());
  await mobile.getByRole("button", { name: "Connect" }).click();
  await mobile.getByText("From desktop", { exact: true }).first().waitFor();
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
        ?.naturalWidth ?? 0) > 0,
  );
  assert.ok(await mobile.locator("link[rel=manifest]").count());
  const manifest = await mobile.evaluate(
    async () => await (await fetch("/manifest.webmanifest")).json(),
  );
  assert.equal(manifest.display, "standalone");
  await mobile.waitForFunction(
    async () => !!(await navigator.serviceWorker.getRegistration())?.active,
  );
  console.log(
    "HTTPS pairing, phone and desktop sync in both directions, manifest and service worker passed",
  );
} finally {
  await browser.close();
  for (const server of servers) server.close();
  rmSync(tmp, { recursive: true, force: true });
}
