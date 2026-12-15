import { Mount, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Schema } from "effect";

import { editorText } from "../../../domain/markdown.ts";
import { activities } from "../../../domain/prompt.ts";
import { authorOf, type Block } from "../../../domain/tree.ts";
import { BlockSchema } from "../../../domain/workspace.ts";
import { Intent } from "../../state/intent.ts";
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
  focused: Schema.optional(Schema.Boolean),
  selected: Schema.optional(Schema.Boolean),
  rows: Schema.optional(Schema.Array(Schema.String)),
  quote: Schema.optional(Schema.String),
  offset: Schema.optional(Schema.Int),
});
export type AskOptionsProps = typeof AskOptionsProps.Type;

const Menu = UiSchema.TaggedEnum({
  ClickedTrigger: {},
  ClosedMenu: {},
  OpenedHistory: {},
  ClosedHistory: {},
  Chose: { intent: Intent },
});

function credit(author: "agent" | "human", generation: Block["generation"]) {
  return author === "agent"
    ? ["Agent", generation?.provider, generation?.model]
        .filter(Boolean)
        .join(" · ")
    : "Human";
}

function provenance(block: Block) {
  const author = authorOf(block);
  return block.origin && block.origin !== author
    ? author === "human"
      ? "Human edit of an agent response"
      : "Agent edit of human writing"
    : credit(author, block.generation);
}

const choose = (intent: Intent) => Menu.Chose({ intent });

function historyDialog(h: Html.H<typeof Menu.Type>, block: Block) {
  const versions = block.history ?? [];
  const close = Menu.ClosedHistory();
  return h.dialog
    .class("history")
    .attr("aria-label", "Version history")
    .modal(true)
    .on("cancel", close)
    .on("close", close)
    .children(
      h.header(
        h.strong("Version history"),
        h.button
          .attr("aria-label", "Close history")
          .on("click", close)
          .children(icon(h, "x"))
      ),
      h.section(
        h.small("Current · " + provenance(block)),
        h.pre(editorText(block))
      ),
      versions.map((version, index) =>
        h.section.key(String(versions.length - index)).children(
          h.small(
            (index === 0 ? "Previous" : `${index + 1} edits ago`) +
              " · " +
              credit(version.author, version.generation)
          ),
          h.pre(editorText(version)),
          h.button
            .disabled(!!block.state)
            .on(
              "click",
              choose(Intent.RestoreRevision({ id: block.id, index }))
            )
            .children(icon(h, "history"), "Restore version")
        )
      )
    );
}

export const AskOptions = Html.component({
  name: "AskOptions",
  props: AskOptionsProps,
  model: Schema.Struct({ open: Schema.Boolean, history: Schema.Boolean }),
  message: Menu,
  events: Intent,
}).make({
  init: () => ({ open: false, history: false }),
  update: {
    ClickedTrigger: ($) => $.evolve({ open: !$.model.open }),
    ClosedMenu: ($) => $.evolve({ open: false }),
    OpenedHistory: ($) => $.evolve({ open: false, history: true }),
    ClosedHistory: ($) => $.evolve({ history: false }),
    Chose: ($, { intent }) =>
      $.evolve({ open: false, history: false }).emit(intent),
  },
  view: (h, model) => {
    const { block, quote, offset, selected, focused } = h.props;
    const { id } = block;
    const { rows } = h.props;
    const editable = block.kind === "answer" || block.kind === "note";
    const branch = !quote && block.children.length > 0;
    const changeable =
      (!rows || rows.length > 1) &&
      !block.state &&
      block.text &&
      !(block.summary && block.collapsed);
    const item = (
      name: Parameters<typeof icon>[1],
      title: string,
      message: typeof Menu.Type,
      description?: string
    ) =>
      h.button
        .attr("type", "button")
        .on("click", message)
        .children(
          icon(h, name),
          h.span.children(title, description && h.small.children(description))
        );
    const label = quote ? "Ask options" : "Block actions";
    return h.span.class("ask-root").children(
      h.button
        .class("ask-options")
        .attrs({
          type: "button",
          "aria-label": label,
          title: quote ? label : label + " · " + provenance(block),
          "aria-expanded": `${model.open}`,
        })
        .on("click", Menu.ClickedTrigger())
        .children(icon(h, quote ? "chevron-down" : "ellipsis")),
      model.open &&
        h.div
          .class("ask-menu")
          .attrs({ role: "group", "aria-label": label })
          .popover("auto", true)
          .onMount(
            AttachMenu({ clearSelection: !!quote }).pipe(
              Mount.map(() => Menu.ClosedMenu())
            )
          )
          .on("toggle", ({ open }) => (open ? undefined : Menu.ClosedMenu()))
          .children(
            !quote &&
              h.button
                .attr("data-action", "ask")
                .on("click", choose(Intent.Ask({ id })))
                .children(icon(h, "arrow-up"), "Ask"),
            ...choices.map(([activity, name, description]) =>
              item(
                name,
                activities[activity].title,
                choose(Intent.Explore({ id, activity, quote })),
                quote ? description : undefined
              )
            ),
            changeable &&
              editable &&
              item(
                "pen-line",
                "Rewrite…",
                choose(
                  Intent.Rewrite({
                    id,
                    mode: "rewrite",
                    quote,
                    offset,
                    ...(rows && { rows }),
                  })
                ),
                rows
                  ? "Rewrite only the selected blocks"
                  : quote
                    ? "Rewrite the highlighted text"
                    : branch
                      ? "Rewrite this block and its descendants"
                      : undefined
              ),
            changeable &&
              (editable || branch) &&
              item(
                "text-align-start",
                "Summarize",
                choose(
                  Intent.Rewrite({
                    id,
                    mode: "summarize",
                    quote,
                    offset,
                    ...(rows && { rows }),
                  })
                ),
                rows
                  ? "Add a summary without changing the selection"
                  : branch
                    ? "Condense this branch and fold its children"
                    : quote
                      ? "Shorten the selection"
                      : undefined
              ),
            !quote && [
              h.div.class("credit").children(provenance(block)),
              !!block.history?.length &&
                item("history", "Version history", Menu.OpenedHistory()),
              !focused &&
                item(
                  "check",
                  selected ? "Deselect" : "Select for combine",
                  choose(Intent.Select({ id }))
                ),
              !focused &&
                item("trash", "Delete block", choose(Intent.Remove({ id }))),
            ]
          ),
      model.history && historyDialog(h, block)
    );
  },
});
