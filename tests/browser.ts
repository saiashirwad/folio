import { chromium } from "playwright";

export function launchBrowser(args: string[] = []) {
  const executablePath = process.env.CHROME;
  return chromium.launch({ args, ...(executablePath && { executablePath }) });
}
