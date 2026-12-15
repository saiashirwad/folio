import { Component, Mount, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Schema } from "effect";

import { Ask, providers } from "../../../domain/contract.ts";
import { Playground, Rewrite } from "../../../domain/workspace.ts";
import { icon } from "../icons.ts";
import { PromptPreview } from "./PromptPreview.ts";
import { AttachTextField } from "./textField.ts";

const provider = Ask.input.fields.provider;

export const ComposerProps = Schema.Struct({
  mode: Schema.Literals(["ask", "new", "combine"]),
  target: Schema.String,
  recovered: Schema.optional(Schema.Boolean),
  quote: Schema.optional(Schema.String),
  rewrite: Schema.optional(Rewrite),
  playground: Schema.optional(Playground),
  // Read once. Key the Composer by composer session to reseed it.
  initialDraft: Schema.optional(Schema.String),
  // Labels of the selected blocks, in selection order, for "combine".
  picked: Schema.Array(
    Schema.Struct({ id: Schema.String, label: Schema.String })
  ),
  provider,
  model: Schema.String,
  write: Schema.Boolean,
  // Needed only after ToggledPreview({ open: true }).
  prompt: Schema.optional(Schema.String),
});
export type ComposerProps = typeof ComposerProps.Type;

export const ComposerEvents = UiSchema.TaggedEnum({
  UpdatedDraft: { draft: Schema.String },
  RequestedSubmit: { draft: Schema.String },
  RequestedCancel: {},
  RequestedOmitSnapshot: {},
  RequestedProvider: { provider },
  RequestedModel: { model: Schema.String },
  RequestedWrite: { write: Schema.Boolean },
  ToggledPreview: { open: Schema.Boolean },
});
export type ComposerEvents = typeof ComposerEvents.Type;

export const ComposerMessage = UiSchema.TaggedEnum({
  UpdatedDraft: { value: Schema.String },
  SubmittedForm: {},
  // From Escape or the Cancel button.
  RequestedCancel: {},
  ClickedOmitSnapshot: {},
  ClickedOptions: {},
  ClickedProvider: { provider },
  UpdatedModel: { model: Schema.String },
  ToggledWrite: { write: Schema.Boolean },
  ToggledPreview: { open: Schema.Boolean },
});
export type ComposerMessage = typeof ComposerMessage.Type;

const ready = (props: ComposerProps, draft: string) =>
  !!draft.trim() && !(props.mode === "combine" && !props.picked.length);

export const Composer = Html.component({
  name: "Composer",
  props: ComposerProps,
  model: Schema.Struct({
    draft: Schema.String,
    options: Schema.Boolean,
    preview: Schema.Boolean,
  }),
  message: ComposerMessage,
  events: ComposerEvents,
}).make({
  init: ($) => ({
    draft: $.props.initialDraft ?? "",
    options: false,
    preview: false,
  }),
  update: {
    UpdatedDraft: ($, { value }) =>
      $.evolve({ draft: value }).emit(
        ComposerEvents.UpdatedDraft({ draft: value })
      ),
    SubmittedForm: ($) =>
      ready($.props, $.model.draft)
        ? $.emit(ComposerEvents.RequestedSubmit({ draft: $.model.draft }))
        : $.model,
    RequestedCancel: ($) => $.emit(ComposerEvents.RequestedCancel()),
    ClickedOmitSnapshot: ($) => $.emit(ComposerEvents.RequestedOmitSnapshot()),
    ClickedOptions: ($) => {
      const next = $.evolve({ options: !$.model.options, preview: false });
      // Closing the options removes the preview without a toggle from it.
      return $.model.preview
        ? next.emit(ComposerEvents.ToggledPreview({ open: false }))
        : next;
    },
    ClickedProvider: ($, message) =>
      $.emit(ComposerEvents.RequestedProvider({ provider: message.provider })),
    UpdatedModel: ($, { model }) =>
      $.emit(ComposerEvents.RequestedModel({ model })),
    ToggledWrite: ($, { write }) =>
      $.emit(ComposerEvents.RequestedWrite({ write })),
    ToggledPreview: ($, { open }) =>
      $.evolve({ preview: open }).emit(ComposerEvents.ToggledPreview({ open })),
  },
  view: (h, model) => {
    const props = h.props;
    const { mode, playground, write } = props;
    const revise = playground?.mode === "revise";
    const label = props.rewrite
      ? props.rewrite.selection
        ? "Rewrite selected blocks"
        : props.quote
          ? "Rewrite selection"
          : props.rewrite.branch
            ? "Rewrite branch"
            : "Rewrite block"
      : playground
        ? revise
          ? "Revise playground"
          : "Ask about this state"
        : mode === "ask"
          ? "Ask about this branch"
          : mode === "new"
            ? "New topic"
            : `Combine ${props.picked.length} blocks`;
    const placeholder = props.rewrite?.branch
      ? "What should change across this branch?"
      : props.rewrite || revise
        ? "What should change?"
        : playground
          ? "Ask about these values…"
          : mode === "ask"
            ? "Ask a follow-up…"
            : mode === "new"
              ? "What do you want to explore?"
              : "How should these fit together?";
    const escape = (e: { key: string; composing: boolean }) =>
      e.key === "Escape" && !e.composing
        ? ComposerMessage.RequestedCancel()
        : undefined;
    const agent = providers[props.provider];
    return h.form
      .class("composer", mode)
      .on("submit", ComposerMessage.SubmittedForm())
      .on("keydown", escape, { preventDefault: true })
      .children(
        props.recovered &&
          h.small
            .attr("role", "status")
            .children(
              "The original block was removed. Your draft is here as a new topic."
            ),
        playground &&
          (playground.values.length
            ? h.details
                .class("snapshot")
                .children(
                  h.summary.children(
                    `Captured state · ${playground.values.length} ${playground.values.length === 1 ? "value" : "values"}`
                  ),
                  h.dl.children(
                    playground.values.map(([key, value]) =>
                      h.div.children(h.dt.children(key), h.dd.children(value))
                    )
                  ),
                  h.button
                    .attr("type", "button")
                    .on("click", ComposerMessage.ClickedOmitSnapshot())
                    .children("Remove state")
                )
            : h.small
                .class("source-only")
                .children("Source only · no state attached")),
        !!props.quote && h.blockquote.class("quote").children(props.quote),
        mode === "combine" &&
          h.ul
            .class("picked")
            .children(
              props.picked.map(({ id, label: text }) =>
                h.li.key(id).children(text)
              )
            ),
        h.textarea
          .attrs({ rows: "1", "aria-label": label, placeholder })
          .value(model.draft)
          .onMount(
            AttachTextField({
              value: model.draft,
              focusKey: mode + ":" + props.target,
              caret: null,
            }).pipe(Mount.map(() => Component.noop))
          )
          .on("input", ({ value }) => ComposerMessage.UpdatedDraft({ value }))
          // Only the innermost handler hears a key, so Escape is repeated here.
          .on(
            "keydown",
            (e) =>
              e.key === "Enter" && !e.shift && !e.composing
                ? ComposerMessage.SubmittedForm()
                : escape(e),
            { preventDefault: true }
          ),
        h.div.class("composer-actions").children(
          h.button
            .class("options-toggle", write && "writable")
            .attrs({
              type: "button",
              "aria-label": write
                ? "Request options, new worktree"
                : "Request options",
              title: "Model, access and prompt preview",
              "aria-expanded": `${model.options}`,
            })
            .on("click", ComposerMessage.ClickedOptions())
            .children(
              icon(h, "sliders-horizontal"),
              write ? "New worktree" : "Options"
            ),
          h.button
            .class("quiet")
            .attr("type", "button")
            .on("click", ComposerMessage.RequestedCancel())
            .children("Cancel"),
          h.button
            .class("send")
            .attr("type", "submit")
            .disabled(!ready(props, model.draft))
            .children(
              props.rewrite
                ? "Rewrite"
                : revise
                  ? "Revise"
                  : mode === "combine"
                    ? "Combine"
                    : mode === "new"
                      ? "Create"
                      : "Ask"
            )
        ),
        model.options &&
          h.div.class("request-options").children(
            h.div.class("opts").children(
              h.div
                .class("seg")
                .attrs({ role: "radiogroup", "aria-label": "Agent" })
                .children(
                  provider.literals.map((option) =>
                    h.button
                      .key(option)
                      .attrs({
                        type: "button",
                        role: "radio",
                        "aria-checked": `${props.provider === option}`,
                      })
                      .on(
                        "click",
                        ComposerMessage.ClickedProvider({ provider: option })
                      )
                      .children(providers[option].label)
                  )
                ),
              h.input
                .class("model")
                .attrs({
                  "aria-label": "Model",
                  placeholder: agent.model,
                  spellcheck: "false",
                })
                .value(props.model)
                .on("input", ({ value }) =>
                  ComposerMessage.UpdatedModel({ model: value })
                ),
              !props.rewrite &&
                h.label
                  .class("write")
                  .attr(
                    "title",
                    agent.write
                      ? "Writes happen in an isolated worktree from HEAD"
                      : agent.label + " is read-only"
                  )
                  .children(
                    h.input
                      .attr("type", "checkbox")
                      .disabled(!agent.write)
                      .checked(write)
                      .on("change", ({ checked }) =>
                        ComposerMessage.ToggledWrite({ write: checked })
                      ),
                    write ? "new worktree" : "read-only"
                  )
            ),
            PromptPreview(h, {
              props: { open: model.preview, prompt: props.prompt },
              onEmit: {
                ToggledPreview: ({ open }) =>
                  ComposerMessage.ToggledPreview({ open }),
              },
            })
          )
      );
  },
});
