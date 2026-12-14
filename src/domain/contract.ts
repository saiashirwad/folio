import { Result, Schema } from "effect";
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
type Provider = RequestData["provider"];
// Everything that differs between providers, apart from how their CLI is run.
export const providers: Record<
  Provider,
  {
    label: string;
    /** Used when the reader leaves the model blank. */
    model: string;
    /** Optional qualifier a reader may type before the model id. */
    prefix: string;
    pattern: RegExp;
    invalid: string;
    write: boolean;
    tools: (write: boolean) => string;
  }
> = {
  codex: {
    label: "Codex",
    model: "gpt-6.3-astra",
    prefix: "",
    pattern: /^(?!-)[\w./:-]+$/,
    invalid: "is not a Codex model",
    write: true,
    tools: (write) =>
      "Codex tools: web_search and shell commands " +
      (write ? "in a detached, writable worktree." : "in a read-only sandbox."),
  },
  go: {
    label: "OpenCode Go",
    model: "muse-ember-1.1-free",
    prefix: "opencode-go/",
    // No slash, so another OpenCode provider cannot be selected. # names a variant.
    pattern: /^(?!-)[\w.:#-]+$/,
    invalid: "is not an OpenCode Go model",
    write: false,
    tools: () =>
      "OpenCode tools: read project files and use websearch when available. No shell or edits.",
  },
};
export const defaultModels = {
  codex: providers.codex.model,
  go: providers.go.model,
};
/** Checks a request's provider, access and model. Succeeds with the model to run. */
export function resolveModel({
  provider,
  model,
  write,
}: Omit<RequestData, "prompt">): Result.Result<string, string> {
  if (!Object.hasOwn(providers, provider))
    return Result.fail("unknown provider: " + provider);
  const info = providers[provider];
  if (write && !info.write)
    return Result.fail("writes are only allowed with the codex provider");
  let id = model.trim();
  if (id.startsWith(info.prefix)) id = id.slice(info.prefix.length);
  id ||= info.model;
  return info.pattern.test(id)
    ? Result.succeed(id)
    : Result.fail(model + " " + info.invalid);
}
export const RunId = Schema.String.check(Schema.isUUID(4));
export const Start = Schema.Struct({ ...Ask.input.fields, runId: RunId });
export const RunRef = Schema.Struct({ runId: RunId });
