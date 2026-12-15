// Editor observations for editor.spock. See docs/spock.md.
import { HtmlPlay, TestAnimationFrames } from "@effect/ui/html/testing";
import { Locator, TestHost } from "@effect/ui/testing";
import { Effect, Layer } from "effect";

import {
  Editor,
  type EditorEvents,
  type EditorMessage,
  type EditorProps,
} from "../../src/client/web/forms/index.ts";
import { AttachTextField } from "../../src/client/web/forms/textField.ts";
import { Spock } from "./verify.ts";

const input = Locator.tag("textarea");
const fence = "```\nx";

type Play = HtmlPlay.HtmlPlay<
  { readonly settled: boolean },
  EditorMessage,
  EditorEvents,
  EditorProps
>;
type Step = readonly [
  action: string,
  run: (play: Play) => Effect.Effect<unknown, unknown, Services>,
];
type Services = TestHost.TestHost | TestAnimationFrames.TestAnimationFrames;

const next = { sibling: "Sibling", in: "In", out: "Out" } as const;
const last = {
  RequestedCommit: "Commit",
  RequestedCancel: "Cancel",
  RequestedRemove: "Remove",
} as const;

// Read from the rendered field and the emitted events. Only `armed` comes
// from the model, since no control shows a hand-off in flight.
function observe({ root }: Play) {
  const field = root.get(input);
  const draft = String(field.props?.value);
  const { emitted } = root;
  const reports = emitted.filter((event) => event._tag !== "UpdatedDraft");
  const report = reports.at(-1);
  const commit = emitted.findLast((event) => event._tag === "RequestedCommit");
  const edit = emitted.findLast((event) => event._tag === "UpdatedDraft");
  if (edit && edit.draft !== draft)
    throw new Error("The last UpdatedDraft does not carry the shown draft");
  return {
    title: field.attrs?.["aria-label"] === "Edit title",
    draft:
      draft === ""
        ? "Empty"
        : !draft.trim()
          ? "Blank"
          : draft.trimStart().startsWith("```")
            ? "Code"
            : "Text",
    armed: root.model()?.settled === false,
    saved:
      commit !== undefined &&
      commit.text === draft &&
      (!edit || emitted.lastIndexOf(commit) > emitted.lastIndexOf(edit)),
    reports: reports.length,
    last: report ? last[report._tag] : "Nothing",
    next:
      report?._tag === "RequestedCommit" && report.next
        ? next[report.next]
        : "Stay",
  };
}

const type = (value: string) => (play: Play) => play.type(input, value);
type Keys = Parameters<Play["keydown"]>[2];
const key = (name: string, details?: Keys) => (play: Play) =>
  play.keydown(input, name, details);
// The handler returns no message, so the browser keeps its default.
const unhandled = (name: string, details?: Keys) => (play: Play) =>
  Effect.andThen(play.keydown(input, name, details), play.expectIgnored());
const blur = (retained: boolean) => (play: Play) =>
  play.mounted(AttachTextField, { retained });
// waitForPaint spans two frames.
const frame = () => Effect.andThen(TestAnimationFrames.fire(), TestHost.settle);
const paint = () => Effect.andThen(frame(), frame());

const block: EditorProps = { id: "a", initialText: "Hello" };
const empty: EditorProps = { id: "a", initialText: "" };
type Case = readonly [string, EditorProps, readonly Step[]];

const cases: readonly Case[] = [
  [
    "a previous paint cannot rearm a newer commit",
    block,
    [
      ["enter", key("Enter")],
      ["before_paint", frame],
      ["type_text", type("Second")],
      ["enter", key("Enter")],
      ["before_paint", frame],
      ["blur_away", blur(false)],
      ["paint", paint],
    ],
  ],
  [
    "an indent during a hand-off is still committed on blur",
    block,
    [
      ["type_code", type(fence)],
      ["mod_enter", key("Enter", { ctrl: true })],
      ["tab", key("Tab", { selectionStart: 0, selectionEnd: 0 })],
      ["blur_away", blur(false)],
    ],
  ],
  [
    "a commit swallows the blur and keys it causes until the parent paints",
    block,
    [
      ["mod_enter", unhandled("Enter", { ctrl: true })],
      ["type_text", type("Edited")],
      ["composing_key", unhandled("Enter", { composing: true })],
      ["enter", key("Enter")],
      ["blur_away", blur(false)],
      ["escape", key("Escape")],
      ["enter", key("Enter")],
      ["paint", paint],
      ["blur_away", blur(false)],
      ["paint", paint],
      ["escape", key("Escape")],
    ],
  ],
  [
    "a cancel swallows its blur, and typing makes the draft committable again",
    block,
    [
      ["type_text", type("Edited")],
      ["escape", key("Escape")],
      ["blur_away", blur(false)],
      ["blur_window", blur(true)],
      ["type_text", type("Again")],
      ["blur_window", blur(true)],
      ["type_blank", type("  ")],
      ["blur_window", blur(true)],
      ["blur_away", blur(false)],
    ],
  ],
  [
    "only an empty block asks for removal",
    empty,
    [
      ["blur_window", blur(true)],
      ["composing_key", unhandled("Backspace", { composing: true })],
      ["backspace", key("Backspace")],
      ["backspace", key("Backspace")],
      ["paint", paint],
      ["type_blank", type(" ")],
      ["backspace", unhandled("Backspace")],
      ["type_empty", type("")],
      ["tab", key("Tab")],
      ["paint", paint],
      ["shift_tab", key("Tab", { shift: true })],
    ],
  ],
  [
    "structured text keeps Enter and Tab for editing",
    block,
    [
      ["type_code", type(fence)],
      ["enter", unhandled("Enter")],
      ["tab", key("Tab", { selectionStart: 0, selectionEnd: 0 })],
      ["blur_window", blur(true)],
      ["paint", paint],
      ["tab", key("Tab", { selectionStart: 0, selectionEnd: 0 })],
      ["mod_enter", key("Enter", { meta: true })],
      ["paint", paint],
      ["shift_tab", key("Tab", { shift: true })],
    ],
  ],
  [
    "a title commits in place and is never removed",
    { ...empty, title: true },
    [
      ["backspace", unhandled("Backspace")],
      ["enter", key("Enter")],
      ["paint", paint],
      ["type_code", type(fence)],
      ["tab", key("Tab")],
      ["shift_tab", key("Tab", { shift: true })],
      ["paint", paint],
      ["type_text", type("Named")],
      ["tab", key("Tab")],
    ],
  ],
];

const trace = ([name, props, steps]: Case) =>
  Effect.gen(function* () {
    const play: Play = yield* HtmlPlay.make(Editor, props);
    const events: { action?: string; state: ReturnType<typeof observe> }[] = [
      { state: observe(play) },
    ];
    for (const [action, run] of steps) {
      yield* run(play);
      // An expectation on a present element settles the tree first.
      yield* play.expect(input).toHaveCount(1);
      events.push({ action, state: observe(play) });
    }
    return { name, events };
  }).pipe(
    Effect.scoped,
    Effect.provide(Layer.merge(TestHost.layer(), TestAnimationFrames.layer))
  );

// Replay only the generated inputs. In particular the component decides
// whether each key is handled and what the next draft and report contain.
const gestures = {
  type_empty: type(""),
  type_text: type("Another paragraph"),
  type_code: type(fence),
  type_blank: type("   "),
  enter: (play) =>
    (observe(play).draft === "Code" ? unhandled : key)("Enter")(play),
  mod_enter: (play) =>
    (observe(play).draft === "Code" ? key : unhandled)("Enter", { meta: true })(
      play
    ),
  tab: key("Tab", { selectionStart: 0, selectionEnd: 0 }),
  shift_tab: key("Tab", { shift: true }),
  escape: key("Escape"),
  backspace: (play) =>
    (observe(play).draft === "Empty" ? key : unhandled)("Backspace")(play),
  composing_key: unhandled("Enter", { composing: true }),
  blur_away: blur(false),
  blur_window: blur(true),
  before_paint: frame,
  paint,
} satisfies Record<string, Step[1]>;

export const editor = Effect.gen(function* () {
  const spock = yield* Spock;
  const schedules = yield* spock.generate(
    "tests/spock/editor.spock",
    Object.keys(gestures) as (keyof typeof gestures)[]
  );
  const samples = yield* Effect.forEach(cases, trace);
  for (const [name, actions] of schedules) {
    // The shortest witnesses begin with a blank, untitled block.
    samples.push(
      yield* trace([
        "generated " + name,
        empty,
        actions.map((action) => [action, gestures[action]]),
      ])
    );
  }
  return samples;
});
