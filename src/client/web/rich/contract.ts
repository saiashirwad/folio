// Effect UI marks its whole API experimental.
// @effect-diagnostics experimentalApiUsage:off
import { UiSchema } from "@effect/ui";
import { Schema } from "effect";

import { Playground } from "../../../domain/workspace.ts";

export const Palette = Schema.Struct({
  bg: Schema.String,
  side: Schema.String,
  ink: Schema.String,
  dim: Schema.String,
  line: Schema.String,
  accent: Schema.String,
  onAccent: Schema.String,
  agent: Schema.String,
  you: Schema.String,
  bad: Schema.String,
  surface: Schema.String,
  code: Schema.String,
});
export type Palette = typeof Palette.Type;

export const Theme = Schema.Struct({
  palette: Palette,
  scheme: Schema.Literals(["light", "dark"]),
});
export type Theme = typeof Theme.Type;

// One block's entry in `playgroundLinks`.
export const PlaygroundLinks = Schema.Struct({
  parent: Schema.optional(Schema.String),
  children: Schema.Array(
    Schema.Struct({ key: Schema.String, title: Schema.String })
  ),
});
export type PlaygroundLinks = typeof PlaygroundLinks.Type;

export const RichProps = Schema.Struct({
  // The block that owns the Markdown. It scopes footnote anchors.
  id: Schema.String,
  text: Schema.String,
  // Rich renders the element around the Markdown, such as "text".
  class: Schema.String,
  // Makes that element a heading of this level.
  level: Schema.optional(Schema.Int),
  theme: Theme,
  links: Schema.optional(PlaygroundLinks),
});
export type RichProps = typeof RichProps.Type;

export const RichEvents = UiSchema.TaggedEnum({
  // Ask about, or revise, this block's playground with its captured controls.
  RequestedAsk: { id: Schema.String, playground: Playground },
  // Go to another playground revision. When `visible`, its row is on screen and
  // already scrolled to, so it only needs the cursor. Otherwise zoom to it.
  RequestedJump: { target: Schema.String, visible: Schema.Boolean },
});
export type RichEvents = typeof RichEvents.Type;
