import { Mount, UiSchema } from "@effect/ui";
import { Html, HtmlCommand } from "@effect/ui/html";
import { Schema } from "effect";

import { isStructured } from "../../../domain/markdown.ts";
import type { Block } from "../../../domain/tree.ts";
import { AttachTextField } from "./textField.ts";

export const editorText = (block: Block) =>
  block.title ??
  (block.heading ? "#".repeat(block.heading) + " " : "") + block.text;

export const EditorProps = Schema.Struct({
  id: Schema.String,
  // Read once. Key the Editor by block id.
  initialText: Schema.String,
  title: Schema.optional(Schema.Boolean),
});
export type EditorProps = typeof EditorProps.Type;

const Next = Schema.Literals(["sibling", "in", "out"]);

export const EditorEvents = UiSchema.TaggedEnum({
  // actions.edit(id, text), then actions.add(id, false) for "sibling" or
  // actions.move(id, next).
  RequestedCommit: {
    id: Schema.String,
    text: Schema.String,
    next: Schema.optional(Next),
  },
  RequestedCancel: {},
  RequestedRemove: { id: Schema.String },
  UpdatedDraft: { id: Schema.String, draft: Schema.String },
});
export type EditorEvents = typeof EditorEvents.Type;

export const EditorMessage = UiSchema.TaggedEnum({
  UpdatedDraft: { value: Schema.String },
  PressedCommitKey: { next: Schema.optional(Next) },
  PressedIndent: { start: Schema.Int, end: Schema.Int },
  PressedEscape: {},
  PressedBackspace: {},
  BlurredField: { retained: Schema.Boolean },
  CompletedHandOff: { seq: Schema.Int },
});
export type EditorMessage = typeof EditorMessage.Type;

const Definition = Html.component({
  name: "Editor",
  props: EditorProps,
  model: Schema.Struct({
    draft: Schema.String,
    // Set while a commit, cancel or removal is in flight, so the blur and key
    // repeats it causes do not settle the draft twice.
    settled: Schema.Boolean,
    handOffSeq: Schema.Int,
    caret: Schema.NullOr(Schema.Struct({ at: Schema.Int, seq: Schema.Int })),
  }),
  message: EditorMessage,
  events: EditorEvents,
});

// The parent may keep the Editor, as when the reader declines a removal. It
// takes input again once the render that answered the event has painted.
const rearm = (seq: number) =>
  HtmlCommand.waitForPaint(() => EditorMessage.CompletedHandOff({ seq }));

export const Editor = Definition.make({
  init: ($) => ({
    draft: $.props.initialText,
    settled: false,
    handOffSeq: 0,
    caret: null,
  }),
  update: ($, message) => {
    const { id } = $.props;
    const { draft, settled, caret } = $.model;
    // Every way of ending the edit reports once.
    const handOff = (event: EditorEvents) => {
      if (settled) return $.model;
      // A new draft can be committed before the previous paint finishes.
      const seq = $.model.handOffSeq + 1;
      return $.evolve({ settled: true, handOffSeq: seq })
        .emit(event)
        .run(rearm(seq));
    };
    return EditorMessage.match(message, {
      UpdatedDraft: ({ value }) =>
        $.evolve({ draft: value, settled: false }).emit(
          EditorEvents.UpdatedDraft({ id, draft: value })
        ),
      PressedIndent: ({ start, end }) => {
        const next = draft.slice(0, start) + "  " + draft.slice(end);
        return $.evolve({
          draft: next,
          settled: false,
          caret: { at: start + 2, seq: (caret?.seq ?? 0) + 1 },
        }).emit(EditorEvents.UpdatedDraft({ id, draft: next }));
      },
      PressedCommitKey: ({ next }) =>
        handOff(EditorEvents.RequestedCommit({ id, text: draft, next })),
      PressedEscape: () => handOff(EditorEvents.RequestedCancel()),
      PressedBackspace: () => handOff(EditorEvents.RequestedRemove({ id })),
      // A blank field keeps focus when only the window blurs, as for the
      // browser's Back button. Leaving it open lets navigation drop the block.
      BlurredField: ({ retained }) =>
        retained && !draft.trim()
          ? $.model
          : handOff(EditorEvents.RequestedCommit({ id, text: draft })),
      CompletedHandOff: ({ seq }) =>
        seq === $.model.handOffSeq ? $.evolve({ settled: false }) : $.model,
    });
  },
  view: (h, model) => {
    const { title } = h.props;
    return h.textarea
      .class("edit")
      .attrs({
        rows: "1",
        "aria-label": title ? "Edit title" : "Edit block",
        placeholder: title ? "Untitled" : "",
      })
      .value(model.draft)
      .onMount(
        AttachTextField({
          value: model.draft,
          focusKey: h.props.id,
          caret: model.caret,
        }).pipe(Mount.map((blur) => EditorMessage.BlurredField(blur)))
      )
      .on("input", ({ value }) => EditorMessage.UpdatedDraft({ value }))
      .on(
        "keydown",
        (e) => {
          if (e.composing) return;
          const structured = isStructured(model.draft);
          if (structured && e.key === "Enter")
            return e.ctrl || e.meta
              ? EditorMessage.PressedCommitKey({})
              : undefined;
          if (structured && e.key === "Tab" && !e.shift)
            return EditorMessage.PressedIndent({
              start: e.selectionStart ?? model.draft.length,
              end: e.selectionEnd ?? model.draft.length,
            });
          if (e.key === "Escape") return EditorMessage.PressedEscape();
          if (e.key === "Enter" && !e.shift && !e.meta && !e.ctrl)
            return EditorMessage.PressedCommitKey({
              next: title ? undefined : "sibling",
            });
          if (e.key === "Tab") {
            const next = e.shift ? "out" : "in";
            return EditorMessage.PressedCommitKey({
              next: title ? undefined : next,
            });
          }
          if (e.key === "Backspace" && !model.draft && !title)
            return EditorMessage.PressedBackspace();
        },
        { preventDefault: true }
      );
  },
});
