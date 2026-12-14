import { Schema } from "effect";
export const Ask = {
  input: Schema.Struct({
    provider: Schema.Literals(["codex", "go"]),
    model: Schema.String,
    prompt: Schema.String,
    write: Schema.Boolean,
  }),
  output: Schema.Struct({
    text: Schema.String,
    worktree: Schema.optional(Schema.String),
  }),
  failure: Schema.Struct({ error: Schema.String }),
};
export type RequestData = typeof Ask.input.Type;

export type Answer = typeof Ask.output.Type;
export const defaultModels = {
  codex: "gpt-6.3-astra",
  go: "muse-ember-1.1-free",
};
export const RunId = Schema.String.check(Schema.isUUID(4));
export const Start = Schema.Struct({ ...Ask.input.fields, runId: RunId });
export const RunRef = Schema.Struct({ runId: RunId });
