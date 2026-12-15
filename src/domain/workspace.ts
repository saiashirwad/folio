import { Schema } from "effect";

import { Ask, RunId } from "./contract.ts";

const field = Schema.String.check(Schema.isMaxLength(160));
export const Playground = Schema.Struct({
  mode: Schema.Literals(["explain", "revise"]),
  values: Schema.Array(Schema.Tuple([field, field])).check(
    Schema.isMaxLength(32)
  ),
});
export type Playground = typeof Playground.Type;

export const Rewrite = Schema.Struct({
  mode: Schema.Literals(["rewrite", "summarize"]),
  source: Schema.String,
  instruction: Schema.String,
  start: Schema.Int,
  end: Schema.Int,
  passage: Schema.Boolean,
  branch: Schema.optional(Schema.Boolean),
  selection: Schema.optional(
    Schema.Array(
      Schema.Struct({
        id: Schema.String,
        text: Schema.String,
        heading: Schema.optional(Schema.Int),
      })
    )
  ),
  provider: Ask.input.fields.provider,
  model: Schema.String,
});
export type Rewrite = typeof Rewrite.Type;
const Author = Schema.Literals(["human", "agent"]);
const Generation = Schema.Struct({
  runId: RunId,
  provider: Ask.input.fields.provider,
  model: Schema.String,
});
const heading = Schema.optional(
  Schema.Number.check(
    Schema.isInt(),
    Schema.isBetween({ minimum: 1, maximum: 6 })
  )
);
const Revision = Schema.Struct({
  text: Schema.String,
  heading,
  title: Schema.optional(Schema.String),
  author: Author,
  generation: Schema.optional(Generation),
});
export type Revision = typeof Revision.Type;
export const historyLimit = 20;
export const BlockSchema = Schema.Struct({
  origin: Schema.optional(Author),
  author: Schema.optional(Author),
  generation: Schema.optional(Generation),
  history: Schema.optional(
    Schema.Array(Revision).check(Schema.isMaxLength(historyLimit))
  ),
  id: Schema.String,
  text: Schema.String,
  rewrite: Schema.optional(Rewrite),
  branchUndo: Schema.optional(RunId),
  undoRows: Schema.optional(Schema.Array(Schema.String)),
  previous: Schema.optional(
    Schema.Struct({ text: Schema.String, heading: Schema.optional(Schema.Int) })
  ),
  summary: Schema.optional(Schema.String),
  title: Schema.optional(Schema.String),
  kind: Schema.Literals(["root", "note", "question", "answer"]),
  children: Schema.mutable(Schema.Array(Schema.String)),
  heading,
  marker: Schema.optional(Schema.String),
  indented: Schema.optional(Schema.Boolean),
  archived: Schema.optional(Schema.Boolean),
  example: Schema.optional(Schema.String),
  collapsed: Schema.optional(Schema.Boolean),
  runId: Schema.optional(RunId),
  // The summarize run whose branch changed after it was requested.
  staleRun: Schema.optional(RunId),
  state: Schema.optional(Schema.Literals(["running", "error"])),
  error: Schema.optional(Schema.String),
  worktree: Schema.optional(Schema.String),
  activity: Schema.optional(
    Schema.Literals(["playground", "quiz", "brainstorm"])
  ),
  playground: Schema.optional(Playground),
  quote: Schema.optional(Schema.String),
  sources: Schema.optional(Schema.mutable(Schema.Array(Schema.String))),
  settings: Schema.optional(
    Schema.Struct({
      provider: Ask.input.fields.provider,
      model: Schema.String,
      write: Schema.Boolean,
    })
  ),
});
export const TreeSchema = Schema.Struct({
  roots: Schema.mutable(Schema.Array(Schema.String)),
  blocks: Schema.Record(Schema.String, BlockSchema),
});
// Sent as X-Folio-Protocol with every request that changes the workspace.
// Older clients and servers cannot preserve branch rewrite scope and undo.
export const protocol = "5";
export const ReceiptSchema = Schema.Struct({
  epoch: Schema.String,
  revision: Schema.Int,
});
export const DeltaSchema = Schema.Struct({
  revision: Schema.Int,
  put: Schema.mutable(Schema.Array(BlockSchema)),
  del: Schema.mutable(Schema.Array(Schema.String)),
  roots: Schema.optional(Schema.mutable(Schema.Array(Schema.String))),
});
export const Workspace = {
  save: Schema.Struct({ revision: Schema.Int, tree: TreeSchema }),
  // The epoch names one unbroken history. Revisions compare only within it.
  read: Schema.Struct({
    epoch: Schema.String,
    revision: Schema.Int,
    tree: Schema.NullOr(TreeSchema),
  }),
  saved: ReceiptSchema,
  // Every revision after the reader's, in order and through `head`.
  page: Schema.Struct({
    epoch: Schema.String,
    head: Schema.Int,
    deltas: Schema.mutable(Schema.Array(DeltaSchema)),
  }),
};
