import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { launchBrowser } from "./browser.ts";

const browser = await launchBrowser();
try {
  const page = await browser.newPage({ viewport: { width: 320, height: 640 } });
  page.setDefaultTimeout(process.env.FOLIO_CONNECT_URL ? 30000 : 4500);
  const site = process.env.FOLIO_CONNECT_URL || "https://launcher.test/";
  const host = "mac.tail123.ts.net";
  const destination = "https://" + host + ":8443/open";
  const alternate = "https://" + host + ":10000/open";
  const requests: string[] = [];
  const headers = Object.fromEntries(
    readFileSync("connect/dist/_headers", "utf8")
      .trim()
      .split("\n")
      .slice(1)
      .map((line) => {
        const i = line.indexOf(":");
        return [line.slice(0, i).trim(), line.slice(i + 1).trim()];
      })
  );
  await page.route("**/*", (route) => {
    const req = route.request();
    requests.push(req.method() + " " + req.url());
    if (req.url() === destination || req.url() === alternate)
      return route.fulfill({
        contentType: "text/html",
        body: "Private gateway",
      });
    const url = new URL(req.url());
    if (
      url.origin !== new URL(site).origin ||
      !(url.pathname === "/" || url.pathname.startsWith("/assets/"))
    )
      return route.abort();
    if (process.env.FOLIO_CONNECT_URL) return route.continue();
    return route.fulfill({
      path:
        "connect/dist" + (url.pathname === "/" ? "/index.html" : url.pathname),
      headers,
    });
  });
  const response = await page.goto(site);
  assert.match(
    response?.headers()["content-security-policy"] ?? "",
    /connect-src 'none'/
  );
  const open = () => page.getByRole("button", { name: "Open Folio" }).click();
  for (const width of [1360, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 800 });
    await page.evaluate(() => document.fonts.ready);
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth),
      width
    );
  }
  assert.ok(
    await page
      .locator("figure img")
      .evaluate((image: HTMLImageElement) => image.naturalWidth > 0)
  );
  await page.getByRole("button", { name: "Get started" }).first().click();
  await page.getByRole("dialog", { name: "Get started with Folio" }).waitFor();
  await page.evaluate(() => {
    navigator.clipboard.writeText = (text) => {
      document.body.dataset.copied = text;
      return Promise.resolve();
    };
  });
  await page.getByRole("button", { name: "Copy setup prompt" }).click();
  assert.match(
    await page.evaluate(() => document.body.dataset.copied ?? ""),
    /github\.com\/saiashirwad\/folio/
  );
  await page.keyboard.press("Escape");
  await page.getByRole("link", { name: "Try the demo" }).click();
  await page.getByRole("button", { name: "The color of the sky" }).click();
  await page.locator("#follow summary").click();
  await page.getByText(/Less violet light/).waitFor();
  await page.getByRole("button", { name: "Reset" }).click();
  assert.equal(await page.locator("#follow").getAttribute("open"), null);
  await page.getByText("How do magnolias attract pollinators?").waitFor();
  await page.goto(site);
  await open();
  const address = page.getByLabel("Tailscale address");
  await address.fill("mac.ts.net.evil.test");
  await address.press("Enter");
  await page.getByRole("alert").waitFor();
  assert.equal(page.url(), site);
  await address.fill(host);
  await address.press("Enter");
  await page.getByRole("button", { name: "Open on 8443" }).click();
  await page.waitForURL(destination);
  await page.goto(site);
  assert.equal(await page.locator("#recent").isVisible(), false);
  await page.evaluate(
    (name) => localStorage.setItem("folio:servers", JSON.stringify([name])),
    host
  );
  await page.reload();
  await page.getByRole("button", { name: host, exact: true }).click();
  await page.getByRole("button", { name: "Open on 10000" }).click();
  await page.waitForURL(alternate);
  await page.goto(site);
  assert.equal(await page.locator("li").count(), 1);
  await page
    .getByRole("button", { name: host + ":10000", exact: true })
    .click();
  await page.waitForURL(alternate);
  await page.goto(site);
  await page.getByRole("button", { name: /Forget/ }).click();
  await address.fill(host + ":8443");
  await page.getByRole("checkbox").check();
  await address.press("Enter");
  await page.waitForURL(destination);
  await page.goto(site);
  await page.getByRole("button", { name: host + ":8443", exact: true }).click();
  await page.waitForURL(destination);
  await page.goto(site);
  await page.getByRole("button", { name: /Forget/ }).click();
  await address.fill("https://" + host + ":10000/");
  await page.getByRole("checkbox").check();
  await address.press("Enter");
  await page.waitForURL(alternate);
  await page.goto(site);
  assert.equal(
    await page.evaluate(() => document.documentElement.scrollWidth),
    320
  );
  await page
    .getByRole("button", { name: host + ":10000", exact: true })
    .click();
  await page.waitForURL(alternate);
  await page.goto(site);
  await page.getByRole("button", { name: /Forget/ }).click();
  await page.reload();
  assert.equal(await page.locator("#recent").isVisible(), false);

  // The private launch page is accepted as an address. Only its host is saved.
  const saved = () =>
    page.evaluate(() => localStorage.getItem("folio:servers"));
  await open();
  await address.fill(destination);
  await page.getByRole("checkbox").check();
  await address.press("Enter");
  await page.waitForURL(destination);
  await page.goto(site);
  assert.equal(await saved(), JSON.stringify([host + ":8443"]));

  // A damaged list starts empty, and remembering an address replaces it.
  await page.evaluate(() => localStorage.setItem("folio:servers", "{damaged"));
  await page.reload();
  assert.equal(await page.locator("#recent").isVisible(), false);
  await open();
  await address.fill(host + ":10000");
  await page.getByRole("checkbox").check();
  await address.press("Enter");
  await page.waitForURL(alternate);
  await page.goto(site);
  assert.equal(await saved(), JSON.stringify([host + ":10000"]));

  // A failed save stays on the page. Without Remember the address still opens.
  await page.evaluate(() => {
    Storage.prototype.setItem = () => {
      throw Error("full");
    };
  });
  await address.fill(host + ":8443");
  await page.getByRole("checkbox").check();
  await address.press("Enter");
  await page.getByRole("alert").getByText("storage is unavailable").waitFor();
  assert.equal(page.url(), site);
  await page.getByRole("checkbox").uncheck();
  await address.press("Enter");
  await page.waitForURL(destination);

  await page.addInitScript(() => {
    Storage.prototype.getItem = () => {
      throw Error("blocked");
    };
  });
  await page.goto(site);
  await open();
  assert.equal(await page.getByRole("checkbox").isDisabled(), true);
  await address.fill(host + ":8443");
  await address.press("Enter");
  await page.waitForURL(destination);
  assert.deepEqual(
    requests.filter((r) => !r.startsWith("GET " + site) || r.includes(host)),
    [
      destination,
      alternate,
      alternate,
      destination,
      destination,
      alternate,
      alternate,
      destination,
      alternate,
      destination,
      destination,
    ].map((url) => "GET " + url)
  );
  console.log(
    "Private navigation, validation, opt-in address storage, recovery and removal passed"
  );
} finally {
  await browser.close();
}
