import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { chromium } from "playwright";

const browser = await chromium.launch({ executablePath: process.env.CHROME });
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
    ].map((url) => "GET " + url)
  );
  console.log(
    "Private navigation, validation, opt-in address storage and removal passed"
  );
} finally {
  await browser.close();
}
