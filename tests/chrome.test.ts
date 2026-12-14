// The Effect UI chrome: its projections, and its components mounted on Effect
// UI's test host. Element mounts and real DOM behavior are in chrome-smoke.ts.
import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";

import { Component } from "@effect/ui";
import { Html } from "@effect/ui/html";
import {
  HtmlLocator,
  HtmlPlay,
  TestMediaQueries,
} from "@effect/ui/html/testing";
import { Locator, TestHost } from "@effect/ui/testing";
import { Effect, Layer, Queue, Schema, Stream, type Scope } from "effect";
import { TestClock } from "effect/testing";

import {
  Bar,
  CopyLink,
  FindReadingAnchor,
} from "../src/client/web/chrome/bar.ts";
import { Breadcrumbs } from "../src/client/web/chrome/breadcrumbs.ts";
import {
  ApplyAppearance,
  backLevel,
  ChromeEvents,
  ChromeNoDeps,
  ChromeProps,
  dark,
  JumpToSection,
  projectBar,
  projectSidebar,
  Settings,
  SettingsEvents,
  Sidebar,
  SidebarEvents,
  StoredPreferences,
  wide,
} from "../src/client/web/chrome/index.ts";
import { indexTree } from "../src/domain/indexed.ts";
import { defaults, type Preferences } from "../src/domain/preferences.ts";
import { insert, type Tree } from "../src/domain/tree.ts";

// A slotted component cannot be a root. This stands in for the app.
const Host = Html.component({
  name: "Host",
  props: ChromeProps,
  model: Schema.Struct({}),
  message: ChromeEvents,
  events: ChromeEvents,
}).make({
  init: () => ({}),
  update: ($, event) => $.emit(event),
  view: (h) =>
    ChromeNoDeps(h, {
      props: h.props,
      slots: { page: h.div.class("page").children("The page") },
      onEmit: {
        RequestedZoom: (e) => ChromeEvents.RequestedZoom(e),
        RequestedNewTopic: () => ChromeEvents.RequestedNewTopic(),
        RequestedArchive: (e) => ChromeEvents.RequestedArchive(e),
        RequestedExample: (e) => ChromeEvents.RequestedExample(e),
        RequestedLayout: (e) => ChromeEvents.RequestedLayout(e),
        RequestedProvider: (e) => ChromeEvents.RequestedProvider(e),
        RequestedModel: (e) => ChromeEvents.RequestedModel(e),
        ChangedAppearance: (e) => ChromeEvents.ChangedAppearance(e),
      },
    }),
});

function fixture() {
  const tree: Tree = { roots: [], blocks: {} };
  // insert() puts new sessions first.
  insert(tree, "root", "Archived notes", undefined, "old").archived = true;
  insert(tree, "root", "Second session\nwith a hidden needle", undefined, "b");
  insert(tree, "root", "First session", undefined, "a");
  insert(tree, "note", "Intro", "a", "intro").heading = 2;
  insert(tree, "note", "Loose paragraph", "a", "loose");
  insert(tree, "note", "Details", "a", "details").heading = 2;
  insert(tree, "question", "Why?", "details", "why").state = "running";
  insert(tree, "answer", "Because.", "why", "because");
  return tree;
}
const index = () => indexTree(fixture());
const sidebar = (focus = "a") =>
  projectSidebar(index(), {
    focus,
    examples: ["Queues", "Services"],
    project: "/work/folio",
  });
const bar = (focus = "details", locked = false) =>
  projectBar(index(), { focus, layout: "Steps", locked });

const button = (name: string | RegExp) => HtmlLocator.role("button", { name });

const run = <A, E>(
  program: Effect.Effect<A, E, TestHost.TestHost | Scope.Scope>,
  layer: Layer.Layer<TestHost.TestHost> = TestHost.layer()
) => Effect.runPromise(program.pipe(Effect.scoped, Effect.provide(layer)));

test("sidebar projection carries search text, run state and unopened examples", () => {
  const tree = fixture();
  tree.blocks.b.example = "Queues";
  const data = projectSidebar(indexTree(tree), {
    focus: "why",
    examples: ["Queues", "Services"],
    project: "/work/folio",
  });
  assert.deepEqual(
    data.sessions.map((s) => [s.id, s.busy, s.archived]),
    [
      ["a", true, false],
      ["b", false, false],
      ["old", false, true],
    ]
  );
  assert.equal(data.current, "a");
  assert.match(data.sessions[1].search, /hidden needle/);
  assert.equal(data.sessions[1].label, "Second session");
  assert.deepEqual(data.examples, ["Services"]);
});

test("a supplied running index is used in place of a scan", () => {
  const data = projectSidebar(
    { ...index(), runningIds: new Set() },
    { focus: "a", examples: [], project: "/p" }
  );
  assert.ok(data.sessions.every((s) => !s.busy));
});

test("reading map drops fallback paragraphs when a third landmark appears", () => {
  const tree: Tree = { roots: [], blocks: {} };
  insert(tree, "root", "Session", undefined, "root");
  for (let i = 1; i <= 15; i++)
    insert(tree, "answer", "Paragraph", "root", String(i));
  const marks = () =>
    projectBar(indexTree(tree), {
      focus: "root",
      layout: "Steps",
      locked: false,
    }).marks.map(({ id }) => id);
  tree.blocks["13"].heading = 2;
  tree.blocks["14"].heading = 2;
  assert.deepEqual(marks(), ["root", "12", "13", "14"]);
  tree.blocks["15"].heading = 2;
  assert.deepEqual(marks(), ["root", "13", "14", "15"]);
});

test("bar projection keeps the session and two levels, with filtered peers", () => {
  const data = bar("why");
  assert.deepEqual(data.trail, ["a", "details", "why"]);
  const deep = bar("because");
  assert.deepEqual(
    deep.crumbs.map((c) => c.id),
    ["a", "why", "because"]
  );
  // Sessions list their own archive half; headings skip loose paragraphs.
  assert.deepEqual(
    data.crumbs[0].peers.map((p) => p.id),
    ["a", "b"]
  );
  assert.deepEqual(
    data.crumbs[1].peers.map((p) => p.id),
    ["intro", "details"]
  );
  const details = bar("details");
  assert.equal(details.section?.previous?.id, "intro");
  assert.equal(details.section?.next, undefined);
  assert.equal(details.section?.parent.id, "a");
  assert.equal(bar("a").section, undefined);
  assert.deepEqual(
    bar("a").marks.map((m) => m.id),
    ["a", "intro", "details", "why"]
  );
  assert.deepEqual(bar("missing").trail, []);
  assert.deepEqual(bar("missing").marks, []);
  assert.deepEqual(backLevel(index(), ["a", "why", "because"]), {
    id: "why",
    label: "Why?",
  });
  assert.equal(backLevel(index(), ["a"]), undefined);
});

test("sidebar search, archive and restore", () =>
  run(
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(Sidebar, sidebar());
      const search = HtmlLocator.role("textbox", { name: "Find a session" });
      // A busy row is also named by its "Working" dot, so match the title.
      const session = (label: string) =>
        Locator.and(Locator.tag("button"), Locator.attr("title", label));
      yield* play.expect(session("Archived notes")).toBeAbsent();

      yield* play.type(search, "needle");
      yield* play.expect(session("Second session")).toExist();
      yield* play.expect(session("First session")).toBeAbsent();
      yield* play.expect(Locator.text("No archived sessions")).toExist();
      yield* play.keydown(search, "Escape");
      yield* play.expect(session("First session")).toExist();

      yield* play.type(search, "nothing at all");
      yield* play.expect(Locator.text("No active matches")).toExist();
      yield* play.click(button("Clear search"));

      // Opening an archived result leaves the archive showing.
      yield* play.type(search, "archived");
      yield* play.click(session("Archived notes"));
      yield* play.expect(search).toHaveValue("");
      yield* play
        .expect(button(/^Back to active/))
        .toHaveAttribute("aria-pressed", "true");

      // Restoring the only archived session returns to the active list.
      yield* play.click(button("Restore Archived notes"));
      yield* play.expect(button(/^Archive 1/)).toExist();
      yield* play.click(button("Archive Second session"));

      yield* play.click(button("New topic"));
      yield* play.click(button("Queues"));
      yield* play.click(button("Settings"));
      assert.deepEqual(play.root.emitted, [
        SidebarEvents.RequestedZoom({ id: "old" }),
        SidebarEvents.RequestedArchive({ id: "old" }),
        SidebarEvents.RequestedArchive({ id: "b" }),
        SidebarEvents.RequestedNewTopic(),
        SidebarEvents.RequestedExample({ title: "Queues" }),
        SidebarEvents.RequestedSettings(),
      ]);
    })
  ));

const settingsProps = {
  open: true,
  preferences: defaults,
  scheme: "dark" as const,
  provider: "codex" as const,
  model: "  ",
};

test("settings reports each choice and keeps its section", () =>
  run(
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(Settings, settingsProps);
      const last = () => play.root.emitted.at(-1);
      const preferences = (changes: Partial<Preferences>) =>
        SettingsEvents.RequestedPreferences({
          preferences: { ...defaults, ...changes },
        });
      yield* play.click(button("Ocean"));
      assert.deepEqual(last(), preferences({ dark: "Ocean" }));
      yield* play.click(button("Light"));
      assert.deepEqual(last(), preferences({ mode: "light" }));

      yield* play.click(button("Reading"));
      yield* play.change(
        HtmlLocator.role("combobox", { name: /^Text size/ }),
        "20"
      );
      assert.deepEqual(last(), preferences({ size: 20 }));
      yield* play.change(
        HtmlLocator.role("combobox", { name: /^Page width/ }),
        "980"
      );
      assert.deepEqual(last(), preferences({ width: 980 }));
      yield* play.change(
        HtmlLocator.role("combobox", { name: /^Layout on startup/ }),
        "Focus"
      );
      assert.deepEqual(last(), preferences({ layout: "Focus" }));
      yield* play.click(
        HtmlLocator.role("checkbox", { name: "Wrap code lines" })
      );
      assert.deepEqual(last(), preferences({ wrap: true }));

      yield* play.click(button("Agents"));
      yield* play.change(
        HtmlLocator.role("combobox", { name: /^Provider/ }),
        "go"
      );
      assert.deepEqual(
        last(),
        SettingsEvents.RequestedProvider({ provider: "go" })
      );
      // A blank model falls back to the provider's default on blur.
      yield* play.focus(HtmlLocator.role("textbox", { name: "Model" }));
      yield* play.blur(HtmlLocator.role("textbox", { name: "Model" }));
      assert.deepEqual(
        last(),
        SettingsEvents.RequestedModel({ model: "gpt-6.3-astra" })
      );
      yield* play.click(button("Close settings"));
      assert.deepEqual(last(), SettingsEvents.RequestedClose());
      // The section survives closing.
      play.root.setProps({ ...settingsProps, open: false });
      play.root.setProps(settingsProps);
      yield* play
        .expect(HtmlLocator.role("textbox", { name: "Model" }))
        .toExist();
    })
  ));

test("a breadcrumb menu renders its peers only while open", () =>
  run(
    Effect.gen(function* () {
      const { crumbs } = bar("details");
      const play = yield* HtmlPlay.make(Breadcrumbs, {
        crumbs,
        focus: "details",
        locked: false,
      });
      yield* play.expect(button("Intro")).toBeAbsent();
      yield* play.click(HtmlLocator.role("button", { name: "Details" }));
      yield* play.expect(button("Intro")).toExist();
      yield* play.expect(Locator.text("Second session")).toBeAbsent();
      yield* play.expect(Locator.attr("popovertargetaction")).toExist();
      yield* play.click(button("Intro"));
      yield* play.expect(button("Intro")).toBeAbsent();
      assert.equal(play.root.emitted.length, 1);

      // The focused block is listed, and picking it goes nowhere.
      yield* play.click(button("Details"));
      yield* play.click(
        Locator.inside(
          Locator.tag("nav"),
          Locator.and(Locator.tag("button"), Locator.attr("aria-current"))
        )
      );
      assert.equal(play.root.emitted.length, 1);

      play.root.setProps({ crumbs, focus: "details", locked: true });
      yield* play.expect(button("Details")).toBeDisabled();
    })
  ));

const barLayer = (copied: string[]) =>
  Layer.mergeAll(
    CopyLink.toLayer(({ id }) =>
      Effect.sync(() => {
        copied.push(id);
        return { _tag: "CopiedLink" as const, id };
      })
    ),
    FindReadingAnchor.toLayer(() =>
      Effect.succeed({
        _tag: "FoundReadingAnchor" as const,
        anchor: "loose",
      })
    ),
    JumpToSection.toLayer(() =>
      Effect.succeed({ _tag: "CompletedJump" as const })
    )
  );

test("bar navigation, the Focus round trip and the copied-link notice", () => {
  const copied: string[] = [];
  return run(
    Effect.gen(function* () {
      const props = { ...bar("details"), side: false };
      const play = yield* HtmlPlay.make(
        Bar.pipe(Component.provide(barLayer(copied))),
        props
      );
      yield* play.expect(button("Next sibling")).toBeDisabled();
      yield* play.click(button("Previous sibling"));
      yield* play.click(button("Parent"));
      yield* play.click(button("Toggle outlines"));

      const layout = HtmlLocator.role("combobox", { name: "Reply layout" });
      yield* play.change(layout, "Focus");
      play.root.setProps({
        ...props,
        ...projectBar(index(), {
          focus: "why",
          layout: "Focus",
          locked: false,
        }),
      });
      yield* play.change(layout, "Flat");

      yield* play.click(button("Copy link"));
      yield* play.expect(button("Link copied")).toExist();
      assert.deepEqual(copied, ["why"]);
      yield* TestClock.adjust("1800 millis");
      yield* play.expect(button("Copy link")).toExist();

      assert.deepEqual(
        play.root.emitted.map((event) => ({ ...event })),
        [
          { _tag: "RequestedZoom", id: "intro" },
          { _tag: "RequestedZoom", id: "a" },
          { _tag: "ToggledSidebar" },
          { _tag: "RequestedLayout", layout: "Focus", anchor: "loose" },
          {
            _tag: "RequestedLayout",
            layout: "Flat",
            restore: { zoom: "details", cursor: "why" },
          },
        ]
      );
      play.root.setProps({ ...props, locked: true });
      yield* play.expect(layout).toBeDisabled();
      yield* play.expect(button("Previous sibling")).toBeDisabled();
    }),
    TestHost.layer().pipe(Layer.provideMerge(TestClock.layer()))
  );
});

test("the frame closes its mobile overlay, hosts settings and applies themes", () => {
  const applied: [string, string][] = [];
  return Effect.gen(function* () {
    const stored = yield* Queue.unbounded<Preferences>();
    yield* Effect.gen(function* () {
      yield* TestMediaQueries.set(dark, true);
      const host = Host.pipe(
        Component.provide(
          Layer.mergeAll(
            barLayer([]),
            ApplyAppearance.toLayer(({ preferences, scheme }) =>
              Effect.sync(() => {
                applied.push([preferences.dark, scheme]);
              })
            )
          )
        )
      );
      const play = yield* HtmlPlay.make(host, {
        sidebar: sidebar(),
        bar: bar("details"),
        provider: "codex",
        model: "gpt-6.3-astra",
        initialPreferences: defaults,
        initialDark: false,
        initialWide: false,
      });
      const toggle = button("Toggle outlines");
      const open = () =>
        play.expect(toggle).toHaveAttribute("aria-expanded", "true");
      const closed = () =>
        play.expect(toggle).toHaveAttribute("aria-expanded", "false");
      assert.deepEqual(applied, [["T3 Code", "dark"]]);
      yield* closed();

      // Narrow: going somewhere from the overlay puts it away.
      for (const name of ["Second session", "New topic", "Queues"]) {
        yield* play.click(toggle);
        yield* open();
        yield* play.click(
          Locator.inside(Locator.className("side"), button(name))
        );
        yield* closed();
      }
      yield* play.click(toggle);
      yield* play.click(button("Close outlines"));
      yield* closed();

      // Wide: it starts open and stays open.
      yield* TestMediaQueries.set(wide, true);
      yield* open();
      yield* play.click(button("Second session"));
      yield* play.expect(Locator.className("side-open")).toExist();

      yield* play.click(button("Settings"));
      yield* play.expect(Locator.tag("dialog")).toExist();
      yield* play.click(button("Ocean"));
      assert.deepEqual(applied.at(-1), ["Ocean", "dark"]);
      yield* play.click(button("Close settings"));

      Queue.offerUnsafe(stored, { ...defaults, mode: "light" });
      yield* TestHost.settle;
      // The stream resumes a macrotask after the offer.
      yield* Effect.promise(() => sleep(0));
      yield* TestHost.settle;
      assert.deepEqual(applied.at(-1), ["T3 Code", "light"]);
      assert.deepEqual(
        play.root.emitted.filter((e) => e._tag === "ChangedAppearance").at(-1),
        ChromeEvents.ChangedAppearance({
          preferences: { ...defaults, mode: "light" },
          scheme: "light",
        })
      );
      assert.deepEqual(
        play.root.emitted
          .filter((e) => e._tag !== "ChangedAppearance")
          .map((e) => e._tag),
        [
          "RequestedZoom",
          "RequestedNewTopic",
          "RequestedExample",
          "RequestedZoom",
        ]
      );
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.mergeAll(
          TestHost.layer(),
          TestMediaQueries.layer,
          Layer.succeed(StoredPreferences, Stream.fromQueue(stored))
        )
      )
    );
  }).pipe(Effect.runPromise);
});
