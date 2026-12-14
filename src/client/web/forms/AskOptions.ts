import { Mount, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Schema } from "effect";

import { activities } from "../../../domain/prompt.ts";
import { BlockSchema, Rewrite } from "../../../domain/workspace.ts";
import { icon } from "../icons.ts";
import { AttachMenu } from "./menuMount.ts";

const choices = [
  ["playground", "sliders-horizontal", "Change an input and see what happens"],
  [
    "quiz",
    "message-circle-question-mark",
    "Predict an outcome and explain why",
  ],
  ["brainstorm", "lightbulb", "Consider a trade-off or assumption"],
] as const;

export const AskOptionsProps = Schema.Struct({
  block: BlockSchema,
  multiple: Schema.optional(Schema.Boolean),
  quote: Schema.optional(Schema.String),
  offset: Schema.optional(Schema.Int),
});
export type AskOptionsProps = typeof AskOptionsProps.Type;

const Activity = Schema.Literals(["playground", "quiz", "brainstorm"]);

export const AskOptionsEvents = UiSchema.TaggedEnum({
  RequestedExplore: {
    id: Schema.String,
    activity: Activity,
    quote: Schema.optional(Schema.String),
  },
  RequestedRewrite: {
    id: Schema.String,
    mode: Rewrite.fields.mode,
    quote: Schema.optional(Schema.String),
    offset: Schema.optional(Schema.Int),
  },
});
export type AskOptionsEvents = typeof AskOptionsEvents.Type;

export const AskOptionsMessage = UiSchema.TaggedEnum({
  ClickedTrigger: {},
  ClosedMenu: {},
  ClickedActivity: { activity: Activity },
  ClickedEdit: { mode: Rewrite.fields.mode },
});
export type AskOptionsMessage = typeof AskOptionsMessage.Type;

export const AskOptions = Html.component({
  name: "AskOptions",
  props: AskOptionsProps,
  model: Schema.Struct({ open: Schema.Boolean }),
  message: AskOptionsMessage,
  events: AskOptionsEvents,
}).make({
  init: () => ({ open: false }),
  update: {
    ClickedTrigger: ($) => $.evolve({ open: !$.model.open }),
    ClosedMenu: ($) => $.evolve({ open: false }),
    ClickedActivity: ($, { activity }) =>
      $.evolve({ open: false }).emit(
        AskOptionsEvents.RequestedExplore({
          id: $.props.block.id,
          activity,
          quote: $.props.quote,
        })
      ),
    ClickedEdit: ($, { mode }) =>
      $.evolve({ open: false }).emit(
        AskOptionsEvents.RequestedRewrite({
          id: $.props.block.id,
          mode,
          quote: $.props.quote,
          offset: $.props.offset,
        })
      ),
  },
  view: (h, model) => {
    const { block, quote } = h.props;
    const editable = block.kind === "answer" || block.kind === "note";
    const branch = !quote && block.children.length > 0;
    const changeable =
      !h.props.multiple &&
      !block.state &&
      block.text &&
      !(block.summary && block.collapsed);
    const item = (
      name: Parameters<typeof icon>[1],
      title: string,
      description: string,
      message: AskOptionsMessage
    ) =>
      h.button
        .attr("type", "button")
        .on("click", message)
        .children(
          icon(h, name),
          h.span.children(title, h.small.children(description))
        );
    return h.span.class("ask-root").children(
      h.button
        .class("ask-options")
        .attrs({
          type: "button",
          "aria-label": "Ask options",
          title: "Ask options",
          "aria-expanded": `${model.open}`,
        })
        .on("click", AskOptionsMessage.ClickedTrigger())
        .children(icon(h, "chevron-down")),
      model.open &&
        h.div
          .class("ask-menu")
          .attrs({ role: "group", "aria-label": "Explore this passage" })
          .popover("auto", true)
          .onMount(
            AttachMenu({ clearSelection: !!quote }).pipe(
              Mount.map(() => AskOptionsMessage.ClosedMenu())
            )
          )
          .on("toggle", ({ open }) =>
            open ? undefined : AskOptionsMessage.ClosedMenu()
          )
          .children(
            ...choices.map(([activity, name, description]) =>
              item(
                name,
                activities[activity].title,
                description,
                AskOptionsMessage.ClickedActivity({ activity })
              )
            ),
            changeable &&
              editable &&
              item(
                "pen-line",
                "Rewrite…",
                quote
                  ? "Edit the selection in place"
                  : "Describe how to change this block",
                AskOptionsMessage.ClickedEdit({ mode: "rewrite" })
              ),
            changeable &&
              (editable || branch) &&
              item(
                "text-align-start",
                "Summarize",
                branch
                  ? "Condense this branch and fold its children"
                  : quote
                    ? "Shorten the selection"
                    : "Shorten this block",
                AskOptionsMessage.ClickedEdit({ mode: "summarize" })
              )
          )
    );
  },
});
