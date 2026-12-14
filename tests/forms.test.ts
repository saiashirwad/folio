import assert from "node:assert/strict";
import test from "node:test";

import {
  HtmlLocator,
  HtmlPlay,
  TestAnimationFrames,
} from "@effect/ui/html/testing";
import { Locator, TestHost } from "@effect/ui/testing";
import { Effect, Layer, type Scope } from "effect";

import {
  AskOptions,
  Composer,
  Editor,
  type ComposerProps,
} from "../src/client/web/forms/index.ts";
import { AttachTextField } from "../src/client/web/forms/textField.ts";
import type { Block } from "../src/domain/tree.ts";

const run = <E>(
  program: Effect.Effect<
    void,
    E,
    TestHost.TestHost | TestAnimationFrames.TestAnimationFrames | Scope.Scope
  >
) =>
  program.pipe(
    Effect.scoped,
    Effect.provide(Layer.merge(TestHost.layer(), TestAnimationFrames.layer)),
    Effect.runPromise
  );
const button = (name: string | RegExp) => HtmlLocator.role("button", { name });
const field = (name: string) => HtmlLocator.role("textbox", { name });

const editor = { id: "a", initialText: "Hello" };
const composer: ComposerProps = {
  mode: "ask",
  target: "a",
  picked: [],
  provider: "codex",
  model: "gpt",
  write: false,
};
const block: Block = {
  id: "a",
  kind: "answer",
  text: "Select this passage",
  children: [],
};

for (const [key, shift, next] of [
  ["Enter", false, "sibling"],
  ["Tab", false, "in"],
  ["Tab", true, "out"],
] as const) {
  test(`Editor ${shift ? "Shift+" : ""}${key} commits the current draft and requests ${next}`, () =>
    run(
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(Editor, editor);
        const input = field("Edit block");
        yield* play.type(input, "Edited");
        yield* play.keydown(input, key, { shift });
        // The blur caused by the hand-off must not send a second commit.
        yield* play.mounted(AttachTextField, { retained: false });
        assert.deepEqual(play.root.emitted, [
          { _tag: "UpdatedDraft", id: "a", draft: "Edited" },
          { _tag: "RequestedCommit", id: "a", text: "Edited", next },
        ]);
      })
    ));
}

test("Editor cancels on Escape and accepts input again after declined removal", () =>
  run(
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(Editor, { ...editor, initialText: "" });
      const input = field("Edit block");
      yield* play.keydown(input, "Backspace");
      yield* play.keydown(input, "Backspace");
      // Ignore a repeat during hand-off. If the parent leaves the editor mounted,
      // it should accept the next key once the paint completes.
      assert.deepEqual(play.root.emitted, [
        { _tag: "RequestedRemove", id: "a" },
      ]);
      yield* TestAnimationFrames.fire();
      yield* TestHost.settle;
      yield* TestAnimationFrames.fire();
      yield* play.keydown(input, "Escape");
      assert.deepEqual(play.root.emitted, [
        { _tag: "RequestedRemove", id: "a" },
        { _tag: "RequestedCancel" },
      ]);
    })
  ));

test("A window blur retains an empty editor but commits text", () =>
  run(
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(Editor, { ...editor, initialText: "" });
      yield* play.mounted(AttachTextField, { retained: true });
      assert.deepEqual(play.root.emitted, []);
      yield* play.type(field("Edit block"), "Words");
      yield* play.mounted(AttachTextField, { retained: true });
      assert.deepEqual(play.root.emitted.at(-1), {
        _tag: "RequestedCommit",
        id: "a",
        text: "Words",
      });
    })
  ));

test("A title commits without moving or removing a block", () =>
  run(
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(Editor, {
        ...editor,
        initialText: "",
        title: true,
      });
      const title = field("Edit title");
      yield* play.expect(title).toHaveAttribute("placeholder", "Untitled");
      yield* play.keydown(title, "Backspace");
      yield* play.expectIgnored();
      yield* play.keydown(title, "Tab");
      assert.equal(play.root.emitted.length, 1);
      const commit = play.root.emitted[0];
      assert.equal(commit._tag, "RequestedCommit");
      assert.equal(commit.next, undefined);
    })
  ));

test("Composer submits on Enter or click, ignoring blank and composing input", () =>
  run(
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(Composer, composer);
      const input = field("Ask about this branch");
      const send = button("Ask");
      yield* play.type(input, "   ");
      yield* play.expect(send).toBeDisabled();
      yield* play.keydown(input, "Enter");
      yield* play.type(input, "Why?");
      for (const key of ["Enter", "Escape"]) {
        yield* play.keydown(input, key, { composing: true });
        yield* play.expectIgnored();
      }
      yield* play.keydown(input, "Enter");
      assert.deepEqual(play.root.emitted, [
        { _tag: "UpdatedDraft", draft: "   " },
        { _tag: "UpdatedDraft", draft: "Why?" },
        { _tag: "RequestedSubmit", draft: "Why?" },
      ]);
      const seeded = yield* HtmlPlay.make(Composer, {
        ...composer,
        initialDraft: "Seeded",
      });
      yield* seeded.click(send);
      assert.deepEqual(seeded.root.emitted, [
        { _tag: "RequestedSubmit", draft: "Seeded" },
      ]);
    })
  ));

test("Escape from any composer control requests cancellation", () =>
  run(
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(Composer, composer);
      const options = button("Request options");
      yield* play.click(options);
      for (const target of [
        field("Ask about this branch"),
        options,
        field("Model"),
        button("Cancel"),
      ]) {
        yield* play.keydown(target, "Escape");
      }
      assert.deepEqual(
        play.root.emitted,
        Array(4).fill({ _tag: "RequestedCancel" })
      );
    })
  ));

test("Composer reports model, write and provider changes and follows updated props", () =>
  run(
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(Composer, composer);
      const model = field("Model");
      const write = HtmlLocator.role("checkbox");
      const go = HtmlLocator.role("radio", { name: "OpenCode Go" });
      yield* play.expect(model).toBeAbsent();
      yield* play.click(button("Request options"));
      yield* play.type(model, "another");
      yield* play.click(write);
      play.root.setProps({ ...composer, write: true, model: "another" });
      yield* play
        .expect(button("Request options, new worktree"))
        .toHaveText(/New worktree/);
      yield* play.expect(model).toHaveValue("another");
      yield* play.click(go);
      assert.deepEqual(play.root.emitted, [
        { _tag: "RequestedModel", model: "another" },
        { _tag: "RequestedWrite", write: true },
        { _tag: "RequestedProvider", provider: "go" },
      ]);
      play.root.setProps({ ...composer, provider: "go" });
      yield* play.expect(write).toBeDisabled();
      yield* play.expect(write).toBeChecked(false);
      yield* play.expect(go).toHaveAttribute("aria-checked", "true");
      yield* play
        .expect(model)
        .toHaveAttribute("placeholder", "muse-ember-1.1-free");
    })
  ));

test("Closing composer options releases the preview until explicitly reopened", () =>
  run(
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(Composer, composer);
      const toggle = button("Request options");
      const preview = Locator.tag("pre");
      yield* play.click(toggle);
      yield* play.expect(preview).toBeAbsent();
      yield* play.fire(Locator.tag("details"), "toggle", { open: true });
      play.root.setProps({ ...composer, prompt: "Preview" });
      yield* play.expect(preview).toHaveText("Preview");
      yield* play.click(toggle);
      yield* play.click(toggle);
      yield* play.expect(preview).toBeAbsent();
      assert.deepEqual(play.root.emitted, [
        { _tag: "ToggledPreview", open: true },
        { _tag: "ToggledPreview", open: false },
      ]);
    })
  ));

test("Combine cannot submit after losing its sources", () =>
  run(
    Effect.gen(function* () {
      const props = {
        ...composer,
        mode: "combine",
        picked: [
          { id: "a", label: "First" },
          { id: "b", label: "Second" },
        ],
        initialDraft: "Together",
      } as const;
      const play = yield* HtmlPlay.make(Composer, props);
      yield* play
        .expect(Locator.className("picked"))
        .toHaveText(/First.*Second/s);
      yield* play.expect(field("Combine 2 blocks")).toHaveValue("Together");
      play.root.setProps({ ...props, picked: [] });
      yield* play.expect(button("Combine")).toBeDisabled();
      yield* play.keydown(field("Combine 0 blocks"), "Enter");
      assert.deepEqual(play.root.emitted, []);
    })
  ));

test("Composer quotes the passage and requests removal of captured state", () =>
  run(
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(Composer, {
        ...composer,
        quote: "quoted",
        playground: { mode: "explain", values: [["weight", "6"]] },
      });
      yield* play.expect(Locator.tag("blockquote")).toHaveText("quoted");
      yield* play.expect(Locator.tag("dl")).toHaveText(/weight\s*6/);
      yield* play.click(button("Remove state"));
      assert.deepEqual(play.root.emitted, [{ _tag: "RequestedOmitSnapshot" }]);
    })
  ));

test("Ask options forward the selected activity and close", () =>
  run(
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(AskOptions, {
        block,
        quote: "this passage",
      });
      yield* play.click(button("Ask options"));
      yield* play.click(button(/Brainstorm/));
      yield* play.expect(Locator.className("ask-menu")).toBeAbsent();
      assert.deepEqual(play.root.emitted, [
        {
          _tag: "RequestedExplore",
          id: "a",
          quote: "this passage",
          activity: "brainstorm",
        },
      ]);
    })
  ));

test("Ask options preserve the exact passage and its offset for a rewrite", () =>
  run(
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(AskOptions, {
        block,
        quote: "this passage",
        offset: 7,
      });
      yield* play.click(button("Ask options"));
      yield* play.click(button(/^Rewrite/));
      assert.deepEqual(play.root.emitted, [
        {
          _tag: "RequestedRewrite",
          id: "a",
          mode: "rewrite",
          quote: "this passage",
          offset: 7,
        },
      ]);
    })
  ));

test("Ask options offer only edits valid for the selected block or passage", () =>
  run(
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(AskOptions, { block });
      yield* play.click(button("Ask options"));
      const check = (rewrite: boolean, summarize: boolean) =>
        Effect.gen(function* () {
          yield* play.expect(button(/^Rewrite/)).toHaveCount(Number(rewrite));
          yield* play
            .expect(button(/^Summarize/))
            .toHaveCount(Number(summarize));
        });
      yield* check(true, true);
      for (const change of [
        { state: "running" },
        { text: "" },
        { summary: "s", collapsed: true },
        { kind: "question" },
      ] as const) {
        play.root.setProps({ block: { ...block, ...change } });
        yield* check(false, false);
      }
      play.root.setProps({
        block: { ...block, kind: "question", children: ["b"] },
      });
      yield* check(false, true);
      play.root.setProps({ block, quote: "across blocks", multiple: true });
      yield* check(false, false);
    })
  ));
