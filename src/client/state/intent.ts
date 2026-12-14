import { UiSchema } from "@effect/ui";
import { Schema } from "effect";

import { Ask } from "../../domain/contract.ts";
import type { Example } from "../../domain/example.ts";
import { Preferences } from "../../domain/preferences.ts";
import { Playground } from "../../domain/workspace.ts";
import type { Actions } from "./store.ts";

const id = Schema.String;
const quote = Schema.optional(Schema.String);
const Activity = Schema.Literals(["playground", "quiz", "brainstorm"]);

// What a component asks the store to do: one case per action, as data, so it
// can cross a component boundary as an event and show up in the message log.
export const Intent = UiSchema.TaggedEnum({
  Zoom: { id },
  Archive: { id },
  OpenExample: { example: Schema.declare((u): u is Example => !!u) },
  // `anchor` is the row being read when Focus is entered. `restore` returns
  // to where Focus was entered, with the cursor kept.
  SwitchLayout: {
    layout: Preferences.fields.layout,
    anchor: Schema.optionalKey(id),
    restore: Schema.optionalKey(Schema.Struct({ zoom: id, cursor: id })),
  },
  Toggle: { id },
  Activate: { id },
  Cursor: { id },
  Select: { id },
  ClearSelection: {},
  Edit: { id },
  // Commits an edit, then optionally adds a sibling or moves the block.
  Commit: {
    id,
    text: Schema.String,
    next: Schema.optional(Schema.Literals(["sibling", "in", "out"])),
  },
  Add: { id, child: Schema.Boolean, quote },
  Move: { id, dir: Schema.Literals(["up", "down", "in", "out"]) },
  Remove: { id },
  Ask: { id, quote, playground: Schema.optional(Playground) },
  Rewrite: {
    id,
    mode: Schema.Literals(["rewrite", "summarize"]),
    quote,
    offset: Schema.optional(Schema.Finite),
  },
  Restore: { id },
  OmitSnapshot: {},
  Explore: { id, activity: Activity, quote },
  // `draft` is the composer's own text, set before it is sent.
  Submit: {
    activity: Schema.optional(Activity),
    draft: Schema.optional(Schema.String),
  },
  Cancel: {},
  Stop: { id },
  Retry: { id },
  NewRoot: {},
  Combine: {},
  SetProvider: { provider: Ask.input.fields.provider },
  SetModel: { model: Schema.String },
  SetWrite: { write: Schema.Boolean },
  SetDraft: { text: Schema.String },
});
export type Intent = typeof Intent.Type;

export const perform = (actions: Actions, intent: Intent) =>
  Intent.match(intent, {
    Zoom: ({ id: k }) => actions.zoom(k),
    Archive: ({ id: k }) => actions.archive(k),
    OpenExample: ({ example }) => actions.openExample(example),
    SwitchLayout: ({ layout, anchor, restore }) => {
      if (anchor) actions.activate(anchor);
      actions.setLayout(layout);
      if (!restore) return;
      actions.zoom(restore.zoom);
      actions.cursor(restore.cursor);
    },
    Toggle: ({ id: k }) => actions.toggle(k),
    Activate: ({ id: k }) => actions.activate(k),
    Cursor: ({ id: k }) => actions.cursor(k),
    Select: ({ id: k }) => actions.select(k),
    ClearSelection: () => actions.clearSelection(),
    Edit: ({ id: k }) => actions.edit(k),
    Commit: ({ id: k, text, next }) => {
      actions.edit(k, text);
      if (next === "sibling") actions.add(k, false);
      else if (next) actions.move(k, next);
    },
    Add: (a) => actions.add(a.id, a.child, a.quote),
    Move: (a) => actions.move(a.id, a.dir),
    Remove: ({ id: k }) => actions.remove(k),
    Ask: (a) => actions.ask(a.id, a.quote, a.playground),
    Rewrite: (a) => actions.rewrite(a.id, a.mode, a.quote, a.offset),
    Restore: ({ id: k }) => actions.restore(k),
    OmitSnapshot: () => actions.omitSnapshot(),
    Explore: (a) => actions.explore(a.id, a.activity, a.quote),
    Submit: ({ activity, draft }) => {
      if (draft !== undefined) actions.setDraft(draft);
      actions.submit(activity);
    },
    Cancel: () => actions.cancel(),
    Stop: ({ id: k }) => actions.stop(k),
    Retry: ({ id: k }) => actions.retry(k),
    NewRoot: () => actions.newRoot(),
    Combine: () => actions.combine(),
    SetProvider: ({ provider }) => actions.setProvider(provider),
    SetModel: ({ model }) => actions.setModel(model),
    SetWrite: ({ write }) => actions.setWrite(write),
    SetDraft: ({ text }) => actions.setDraft(text),
  });
