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
