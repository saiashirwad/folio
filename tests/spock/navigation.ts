// Records what a real browser shows as Folio zooms and walks its history, for
// navigation.spock. Needs a built app in dist/.
import { setTimeout as sleep } from "node:timers/promises";

import { Effect } from "effect";
import type { Page } from "playwright";

import { blockPath, routeBlock } from "../../src/domain/routes.ts";
import { insert, type Tree } from "../../src/domain/tree.ts";
import { launchBrowser } from "../browser.ts";
import { disposableFolio } from "../disposable.ts";

// One chain, so the model can name a block by its depth.
const chain = ["session", "branch", "leaf"];

const steps = {
  // The shown block's only child is the first row.
  zoom_in: (page: Page) => page.locator(".row .zoom-block").first().click(),
  zoom_out: (page: Page) => page.keyboard.press("Escape"),
  back: (page: Page) => page.goBack(),
  forward: (page: Page) => page.goForward(),
};
type Action = keyof typeof steps;

const runs: Record<string, Action[]> = {
  "history returns through each zoom": [
    "zoom_in",
    "zoom_in",
    "back",
    "back",
    "forward",
    "forward",
  ],
  "a zoom drops the entries ahead": [
    "zoom_in",
    "zoom_in",
    "back",
    "zoom_out",
    "back",
    "forward",
  ],
};

function depth(id: string | undefined) {
  const at = chain.indexOf(id ?? "");
  if (at < 0) throw Error("Not a block of the chain: " + id);
  return at;
}

// Everything comes from the page: its address, its heading and its history entries.
async function observe(page: Page) {
  const seen = await page.evaluate(() => {
    // Chrome's Navigation API, which TypeScript's DOM types may lack.
    const { navigation: history } = window as unknown as {
      navigation: {
        currentEntry: { index: number };
        entries(): { url: string }[];
      };
    };
    return {
      route: location.pathname,
      focus:
        document.querySelector<HTMLElement>(".head[data-focus]")?.dataset.focus,
      index: history.currentEntry.index,
      entries: history.entries().map((entry) => new URL(entry.url).pathname),
    };
  });
  const entries = seen.entries.map((path) => depth(routeBlock(path)));
  return {
    route: depth(routeBlock(seen.route)),
    focus: depth(seen.focus),
    back: entries.slice(0, seen.index).toReversed(),
    forward: entries.slice(seen.index + 1),
  };
}

// The state once it has left `before` and stopped changing, whatever it became.
async function settled(page: Page, before: string) {
  let last = before;
  let failure: unknown;
  for (let tries = 0; tries < 200; tries++) {
    await sleep(25);
    const state = await observe(page).catch((error: unknown) => {
      failure = error;
      return null;
    });
    const now = JSON.stringify(state);
    if (state && now === last && now !== before) return state;
    last = now;
  }
  throw Error("The page never settled after " + before, { cause: failure });
}

export const navigation = Effect.gen(function* () {
  const tree: Tree = { roots: [], blocks: {} };
  insert(tree, "root", "Session", undefined, chain[0]);
  insert(tree, "note", "Branch", chain[0], chain[1]);
  insert(tree, "note", "Leaf", chain[1], chain[2]);

  const browser = yield* Effect.acquireRelease(
    Effect.promise(() => launchBrowser()),
    (resource) => Effect.promise(() => resource.close())
  );
  const folio = yield* Effect.acquireRelease(
    Effect.promise(() => disposableFolio()),
    (resource) => Effect.promise(() => resource.close())
  );
  return yield* Effect.promise(async () => {
    folio.store.save({ tree, revision: 0 });
    const traces = [];
    for (const [name, actions] of Object.entries(runs)) {
      const context = await browser.newContext();
      const page = await context.newPage();
      await page.goto(folio.origin + blockPath(chain[0]!));
      let state = await settled(page, "");
      const events: { action?: Action; state: typeof state }[] = [{ state }];
      for (const action of actions) {
        await steps[action](page);
        state = await settled(page, JSON.stringify(state));
        events.push({ action, state });
      }
      traces.push({ name, events });
      await context.close();
    }
    return traces;
  });
}).pipe(Effect.scoped);
