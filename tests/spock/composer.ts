// Composer observations for composer.spock. See docs/spock.md.
import assert from "node:assert/strict";

import { HtmlLocator, HtmlPlay } from "@effect/ui/html/testing";
import { Locator, TestHost } from "@effect/ui/testing";
import { Effect } from "effect";

import {
  Composer,
  type ComposerEvents,
  type ComposerMessage,
  type ComposerProps,
} from "../../src/client/web/forms/index.ts";
import { Spock } from "./verify.ts";

const ask: ComposerProps = {
  mode: "ask",
  target: "a",
  picked: [],
  provider: "codex",
  model: "gpt",
  write: false,
};
const combine: ComposerProps = {
  ...ask,
  mode: "combine",
  picked: [
    { id: "a", label: "First" },
    { id: "b", label: "Second" },
  ],
};

const input = Locator.tag("textarea");
const send = Locator.className("send");
const options = Locator.className("options-toggle");
const details = Locator.tag("details");
const cancel = HtmlLocator.role("button", { name: "Cancel" });

type Play = HtmlPlay.HtmlPlay<
  unknown,
  ComposerMessage,
  ComposerEvents,
  ComposerProps
>;
type Command = (play: Play) => Effect.Effect<unknown, unknown>;

// Everything here is read from the rendered tree or the emitted events.
function observe({ root }: Play) {
  // `get` throws when a control every composer renders is missing.
  const element = (locator: Locator.Locator) => {
    const node = root.query(locator);
    return node?._tag === "Element" ? node : undefined;
  };
  const count = (tag: ComposerEvents["_tag"]) =>
    root.emitted.filter((event) => event._tag === tag).length;
  const draft = root.get(input).props?.value;
  assert.ok(typeof draft === "string");
  const picked = element(Locator.className("picked"));
  return {
    draft: draft === "" ? "Empty" : draft.trim() ? "Text" : "Blank",
    sourced: !picked || picked.children.length > 0,
    sendable: root.get(send).attrs?.disabled === undefined,
    options: root.get(options).attrs?.["aria-expanded"] === "true",
    preview: element(details)?.props.open === true,
    announced:
      root.emitted.findLast((event) => event._tag === "ToggledPreview")?.open ??
      false,
    submits: count("RequestedSubmit"),
    cancels: count("RequestedCancel"),
  };
}

const type = (value: string) => (play: Play) => play.type(input, value);
const key =
  (name: string, composing = false) =>
  (play: Play) =>
    composing
      ? Effect.andThen(
          play.keydown(input, name, { composing }),
          play.expectIgnored()
        )
      : play.keydown(input, name);
const click = (locator: Locator.Locator) => (play: Play) => play.click(locator);
const toggle = (open: boolean) => (play: Play) =>
  play.fire(details, "toggle", { open });

const commands = {
  submit: key("Enter"),
  composing_key: key("Enter", true),
  type_blank: type("   "),
  type_text: type("  Why?  "),
  cancel: key("Escape"),
  toggle_options: click(options),
  open_preview: toggle(true),
  close_preview: toggle(false),
  lose_sources: (play: Play) =>
    Effect.sync(() => play.root.setProps({ ...combine, picked: [] })),
} satisfies Record<string, Command>;
type Action = keyof typeof commands;
type Step = Action | readonly [Action, Command];

function replay(name: string, props: ComposerProps, steps: readonly Step[]) {
  return Effect.gen(function* () {
    const play = yield* HtmlPlay.make(Composer, props);
    const events: { action?: string; state: ReturnType<typeof observe> }[] = [
      { state: observe(play) },
    ];
    for (const step of steps) {
      const [action, run] =
        typeof step === "string" ? [step, commands[step]] : step;
      const before = play.root.emitted.length;
      const draft = play.root.get(input).props?.value;
      yield* run(play);
      yield* play.expect(input).toHaveCount(1);
      for (const event of play.root.emitted.slice(before)) {
        if (event._tag === "RequestedSubmit")
          assert.equal(event.draft, draft, name);
      }
      events.push({ action, state: observe(play) });
    }
    return { name, events };
  }).pipe(Effect.scoped, Effect.provide(TestHost.layer()));
}

export const composer = Effect.gen(function* () {
  const spock = yield* Spock;
  const generated = yield* spock.generate(
    "tests/spock/composer.spock",
    Object.keys(commands) as Action[]
  );
  const samples = [
    yield* replay("blank and composing input cannot submit", ask, [
      "submit",
      "type_blank",
      "submit",
      "type_text",
      "composing_key",
      ["composing_key", key("Escape", true)],
      "submit",
      ["submit", click(send)],
    ]),
    yield* replay("cancelling keeps the draft and options", ask, [
      "type_text",
      "toggle_options",
      "cancel",
      ["cancel", click(cancel)],
      ["submit", click(send)],
    ]),
    yield* replay("closing options releases the preview", ask, [
      "toggle_options",
      "open_preview",
      "toggle_options",
      "toggle_options",
      "open_preview",
      "close_preview",
      "cancel",
    ]),
    yield* replay("combine cannot submit after losing its sources", combine, [
      "type_text",
      "submit",
      "lose_sources",
      "submit",
      "type_blank",
      ["type_text", type("Again")],
      "submit",
    ]),
    yield* replay("editing a submitted draft changes the next request", ask, [
      "type_text",
      "submit",
      ["type_text", type("Second draft")],
      ["submit", click(send)],
    ]),
  ];
  for (const [name, steps] of generated) {
    samples.push(yield* replay("generated " + name, combine, steps));
  }
  return samples;
});
