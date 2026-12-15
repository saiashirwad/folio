// Opt in with node tests/selection-bench.ts after building dist/.
// Drags a real pointer across a long rendered answer in a disposable Folio and
// reports how the page kept up and how soon the passage menu appeared.
// RUNS sets the repeats per scenario, BLOCKS the answer length, CPU a slowdown
// factor for a slower computer, OUT a JSON path and HEADED=1 shows the window.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";

import type { CDPSession, Page } from "playwright";

import { insert, type Tree } from "../src/domain/tree.ts";
import { launchBrowser } from "./browser.ts";
import { disposableFolio } from "./disposable.ts";

const runs = Number(process.env.RUNS ?? 10);
const blocks = Number(process.env.BLOCKS ?? 600);
const cpu = Number(process.env.CPU ?? 1);

const sentence = [
  "A queue drains when the workers finish jobs faster than producers add them, so the **drain time** is the backlog divided by the spare capacity.",
  "Call `estimate(backlog, rate)` before scaling, because a [second worker](https://example.com/workers) only helps while the database has headroom.",
  "Retries count as *new arrivals*: a job that fails twice costs three slots, and the estimate has to charge for every one of them.",
  "When the arrival rate $\\lambda$ approaches the service rate $\\mu$, the wait grows without bound and small bursts take minutes to clear.",
];
const paragraph = (n: number) =>
  Array.from({ length: 4 }, (_, i) => sentence[(n + i) % sentence.length]).join(
    " "
  ) +
  " Paragraph " +
  n +
  ".";

// One long answer the way an agent writes it: a block per paragraph, with
// headings, lists, a table, code and replies under some passages.
function fixture() {
  const tree: Tree = { roots: [], blocks: {} };
  insert(tree, "root", "When will the queue drain?", undefined, "root");
  for (let n = 0; n < blocks; n++) {
    const id = "b" + n;
    if (n % 40 === 0)
      Object.assign(insert(tree, "answer", "Section " + n, "root", id), {
        heading: 2,
      });
    else if (n % 40 === 17)
      insert(
        tree,
        "answer",
        "| Workers | Rate | Drain |\n|---|---|---|\n| 2 | 40/s | 12 min |\n| 4 | 80/s | 5 min |\n| 8 | 150/s | 2 min |",
        "root",
        id
      );
    else if (n % 40 === 23)
      insert(
        tree,
        "answer",
        "~~~ts\nconst drain = (backlog: number, spare: number) =>\n  spare > 0 ? backlog / spare : Infinity;\n~~~",
        "root",
        id
      );
    else if (n % 40 > 30 && n % 40 < 35)
      Object.assign(
        insert(tree, "answer", sentence[n % sentence.length], "root", id),
        { marker: "-" }
      );
    else insert(tree, "answer", paragraph(n), "root", id);
    if (n % 40 === 5) {
      insert(tree, "question", "Why does that follow?", id, "q" + n);
      insert(tree, "answer", paragraph(n + 1), "q" + n, "r" + n);
    }
  }
  return tree;
}

type Probe = {
  moves: number;
  selectionChanges: number;
  // Time each mousemove waited between the browser receiving it and the page handling it.
  inputDelay: number[];
  frames: number[];
  longTasks: number[];
  menu?: number;
  painted?: number;
};

// Recorded in the page, from this press to the menu's first frame.
async function arm(page: Page) {
  await page.evaluate(() => {
    const probe: Probe = {
      moves: 0,
      selectionChanges: 0,
      inputDelay: [],
      frames: [],
      longTasks: [],
    };
    const state = window as unknown as { probe: Probe; stop?: () => void };
    state.stop?.();
    state.probe = probe;
    let dragging = false;
    let last = 0;
    let frame = 0;
    const tick = (now: number) => {
      if (last) probe.frames.push(now - last);
      last = now;
      if (dragging) frame = requestAnimationFrame(tick);
    };
    const tasks = new PerformanceObserver((list) => {
      if (dragging)
        for (const entry of list.getEntries())
          probe.longTasks.push(entry.duration);
    });
    tasks.observe({ entryTypes: ["longtask"] });
    const down = () => {
      dragging = true;
      frame = requestAnimationFrame(tick);
    };
    const move = (e: MouseEvent) => {
      if (!dragging) return;
      probe.moves++;
      probe.inputDelay.push(performance.now() - e.timeStamp);
    };
    const change = () => {
      if (dragging) probe.selectionChanges++;
    };
    const up = (e: MouseEvent) => {
      dragging = false;
      cancelAnimationFrame(frame);
      const released = e.timeStamp;
      const seen = () => {
        if (probe.menu !== undefined || !document.querySelector(".pick"))
          return;
        probe.menu = performance.now() - released;
        menu.disconnect();
        // The frame after the one that holds the menu starts once it is drawn.
        requestAnimationFrame(() =>
          requestAnimationFrame((now) => {
            probe.painted = now - released;
          })
        );
      };
      const menu = new MutationObserver(seen);
      menu.observe(document.body, { childList: true, subtree: true });
      seen();
    };
    addEventListener("mousedown", down, true);
    addEventListener("mousemove", move, true);
    addEventListener("mouseup", up, true);
    document.addEventListener("selectionchange", change);
    state.stop = () => {
      tasks.disconnect();
      removeEventListener("mousedown", down, true);
      removeEventListener("mousemove", move, true);
      removeEventListener("mouseup", up, true);
      document.removeEventListener("selectionchange", change);
    };
  });
}

const read = (page: Page) =>
  page.evaluate(() => (window as unknown as { probe: Probe }).probe);

async function metrics(cdp: CDPSession) {
  const { metrics: list } = await cdp.send("Performance.getMetrics");
  return Object.fromEntries(list.map((m) => [m.name, m.value]));
}

type Point = { x: number; y: number };
type Sample = {
  // Round trip of each move: Chrome answers once the page has handled it.
  move: number[];
  probe: Probe;
  // Main thread time spent during the drag, in ms.
  script: number;
  style: number;
  layout: number;
  task: number;
  quote: number;
};

// A hand moves in small steps at about the display rate, wrapping line by line.
async function drag(page: Page, cdp: CDPSession, from: Point, to: Point) {
  await page.mouse.move(from.x, from.y);
  await sleep(120);
  await arm(page);
  const before = await metrics(cdp);
  await page.mouse.down();
  const steps = 60;
  const move: number[] = [];
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const started = performance.now();
    await page.mouse.move(
      from.x + (to.x - from.x) * t,
      from.y + (to.y - from.y) * t
    );
    move.push(performance.now() - started);
    await sleep(8);
  }
  const after = await metrics(cdp);
  await page.mouse.up();
  await page.locator(".pick").waitFor();
  await page.waitForFunction(
    () => (window as unknown as { probe: Probe }).probe.painted !== undefined
  );
  const probe = await read(page);
  const ms = (name: string) => (after[name] - before[name]) * 1000;
  const sample: Sample = {
    move,
    probe,
    script: ms("ScriptDuration"),
    style: ms("RecalcStyleDuration"),
    layout: ms("LayoutDuration"),
    task: ms("TaskDuration"),
    quote: await page.evaluate(() => getSelection()!.toString().length),
  };
  await page.keyboard.press("Escape");
  await page.locator(".pick").waitFor({ state: "detached" });
  return sample;
}

const sorted = (values: number[]) => [...values].sort((a, b) => a - b);
const at = (values: number[], q: number) => {
  const s = sorted(values);
  return s.length ? s[Math.min(s.length - 1, Math.floor(q * s.length))] : 0;
};
const mean = (values: number[]) =>
  values.reduce((sum, v) => sum + v, 0) / (values.length || 1);
const round = (value: number) => Math.round(value * 10) / 10;

function summarize(samples: Sample[]) {
  const moves = samples.flatMap((s) => s.move);
  const delays = samples.flatMap((s) => s.probe.inputDelay);
  const frames = samples.flatMap((s) => s.probe.frames);
  const menu = samples.map((s) => s.probe.menu!);
  const painted = samples.map((s) => s.probe.painted!);
  return {
    quoteChars: round(mean(samples.map((s) => s.quote))),
    moveP50: round(at(moves, 0.5)),
    moveP95: round(at(moves, 0.95)),
    moveMax: round(Math.max(...moves)),
    inputDelayP95: round(at(delays, 0.95)),
    frameP95: round(at(frames, 0.95)),
    frameMax: round(Math.max(...frames)),
    // Share of 60 Hz frames the drag did not get.
    droppedPct: round(
      100 *
        (1 - (frames.length * (1000 / 60)) / frames.reduce((a, b) => a + b, 0))
    ),
    longTasks: round(mean(samples.map((s) => s.probe.longTasks.length))),
    scriptMs: round(mean(samples.map((s) => s.script))),
    styleMs: round(mean(samples.map((s) => s.style))),
    layoutMs: round(mean(samples.map((s) => s.layout))),
    taskMs: round(mean(samples.map((s) => s.task))),
    menuP50: round(at(menu, 0.5)),
    menuP95: round(at(menu, 0.95)),
    menuMax: round(Math.max(...menu)),
    paintedP50: round(at(painted, 0.5)),
    paintedP95: round(at(painted, 0.95)),
  };
}

const browser = await launchBrowser(
  process.env.HEADED ? ["--headless=false"] : []
);
try {
  const folio = await disposableFolio();
  try {
    folio.store.save({ tree: fixture(), revision: 0 });
    const page = await browser.newPage({
      viewport: { width: 1280, height: 900 },
      serviceWorkers: "block",
    });
    page.setDefaultTimeout(15_000);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(folio.origin);
    await page.locator('[data-block="b' + (blocks - 1) + '"]').waitFor();
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Performance.enable");
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: cpu });

    // Puts a block at the top of the reader and returns its text box.
    async function show(id: string, top = 80) {
      await page.evaluate(
        ([block, offset]) => {
          const main = document.querySelector("main")!;
          const row = document.getElementById("folio-row-" + block)!;
          main.scrollTop +=
            row.getBoundingClientRect().top -
            main.getBoundingClientRect().top -
            Number(offset);
        },
        [id, top] as const
      );
      await sleep(150);
      const box = await page
        .locator('[data-block="' + id + '"] > .body > .text')
        .boundingBox();
      assert.ok(box);
      return box;
    }
    const middle = Math.floor(blocks / 2 / 40) * 40;
    const scenarios: Record<string, () => Promise<[Point, Point]>> = {
      // Within one wrapped paragraph, first line to last.
      "one paragraph": async () => {
        const box = await show("b" + (middle + 2));
        return [
          { x: box.x + 4, y: box.y + 12 },
          { x: box.x + box.width * 0.6, y: box.y + box.height - 10 },
        ];
      },
      // Down across paragraphs, a reply, list items and a table.
      "across rows": async () => {
        const box = await show("b" + (middle + 2));
        return [
          { x: box.x + 60, y: box.y + 12 },
          { x: box.x + box.width * 0.7, y: 840 },
        ];
      },
      "across rows upward": async () => {
        const box = await show("b" + (middle + 2));
        return [
          { x: box.x + box.width * 0.7, y: 840 },
          { x: box.x + 60, y: box.y + 12 },
        ];
      },
      // The first screen of the answer, with the heading and the page head above.
      "from the top": async () => {
        const box = await show("b1", 300);
        return [
          { x: box.x + 30, y: box.y + 12 },
          { x: box.x + box.width * 0.5, y: 850 },
        ];
      },
    };

    // Warm fonts, caches and the first selection before measuring.
    for (const points of Object.values(scenarios))
      await drag(page, cdp, ...(await points()));

    const results: Record<string, ReturnType<typeof summarize>> = {};
    for (const [name, points] of Object.entries(scenarios)) {
      const samples: Sample[] = [];
      for (let i = 0; i < runs; i++)
        samples.push(await drag(page, cdp, ...(await points())));
      for (const sample of samples) assert.ok(sample.quote > 0, name);
      results[name] = summarize(samples);
    }
    assert.deepEqual(errors, []);
    console.log(
      blocks +
        " blocks, " +
        runs +
        " drags per scenario, CPU slowed " +
        cpu +
        "x, times in ms"
    );
    console.table(results);
    if (process.env.OUT)
      writeFileSync(
        process.env.OUT,
        JSON.stringify({ blocks, runs, cpu, results }, null, 2)
      );
  } finally {
    await folio.close();
  }
} finally {
  await browser.close();
}
