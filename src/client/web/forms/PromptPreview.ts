// @effect-diagnostics experimentalApiUsage:off -- @effect/ui is experimental.
import { UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Schema } from "effect";

export const PromptPreviewProps = Schema.Struct({
  open: Schema.Boolean,
  // Build this only while the preview is open.
  prompt: Schema.optional(Schema.String),
});
export type PromptPreviewProps = typeof PromptPreviewProps.Type;

export const PromptPreviewEvents = UiSchema.TaggedEnum({
  ToggledPreview: { open: Schema.Boolean },
});
export type PromptPreviewEvents = typeof PromptPreviewEvents.Type;

export const PromptPreviewMessage = UiSchema.TaggedEnum({
  ToggledDetails: { open: Schema.Boolean },
});
export type PromptPreviewMessage = typeof PromptPreviewMessage.Type;

export const PromptPreview = Html.component({
  name: "PromptPreview",
  props: PromptPreviewProps,
  model: Schema.Struct({}),
  message: PromptPreviewMessage,
  events: PromptPreviewEvents,
}).make({
  init: () => ({}),
  update: {
    ToggledDetails: ($, { open }) =>
      open === $.props.open
        ? $.model
        : $.emit(PromptPreviewEvents.ToggledPreview({ open })),
  },
  view: (h) =>
    h.details
      .style({ fontSize: "12px", marginBlock: "6px" })
      .open(h.props.open)
      .on("toggle", ({ open }) => PromptPreviewMessage.ToggledDetails({ open }))
      .children(
        h.summary
          .style({ cursor: "pointer", opacity: "0.8" })
          .children("Preview prompt"),
        h.props.open &&
          h.pre
            .style({
              fontSize: "12px",
              whiteSpace: "pre-wrap",
              overflowWrap: "anywhere",
              lineHeight: "1.55",
              maxHeight: "240px",
              overflow: "auto",
              padding: "12px",
              background: "color-mix(in srgb,currentColor 5%,transparent)",
              borderRadius: "6px",
            })
            .children(h.props.prompt ?? "")
      ),
});
