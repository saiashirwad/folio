import { Subscription, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Context, Schema } from "effect";

import { Preferences } from "../../domain/preferences.ts";
import { isPlayground } from "../../domain/tree.ts";
import { Intent } from "../state/intent.ts";
import { line } from "./chrome/index.ts";
import { Folio } from "./folio.ts";
import { flag } from "./helpers.ts";
import { icon } from "./icons.ts";
import { PlaygroundLinks, Theme } from "./rich/contract.ts";
import { AskOptions, BlockRef, Editor, Prose } from "./slots.ts";
import { Status } from "./Status.ts";

// Everything one row shows. The reader derives the flags, so a row is drawn
// again only when its own block or one of them changes.
export const RowProps = Schema.Struct({
  block: BlockRef,
  depth: Schema.Finite,
  layout: Preferences.fields.layout,
  selected: Schema.Boolean,
  editing: Schema.Boolean,
  composing: Schema.Boolean,
  // Its first child is an answer, so the prompt can fold into a bubble.
  answered: Schema.Boolean,
  sources: Schema.Array(
    Schema.Struct({ id: Schema.String, label: Schema.String })
  ),
  theme: Theme,
  links: Schema.optional(PlaygroundLinks),
});
export type RowProps = typeof RowProps.Type;

const RowMessage = UiSchema.TaggedEnum({
  Requested: { intent: Intent },
  Cursor: { active: Schema.Boolean, keyboard: Schema.Boolean },
  ClickedBubble: { select: Schema.Boolean },
});

// A Focus-layout question shows as a link into its branch.
const isLink = (p: RowProps) =>
  p.layout === "Focus" &&
  p.block.kind === "question" &&
  !p.block.summary &&
  !p.block.rewrite &&
  !p.composing &&
  !p.editing;
export const isOpen = (p: RowProps) =>
  (!p.block.collapsed || p.composing) && !isLink(p);
const canHide = (p: RowProps) =>
  p.block.kind === "question" &&
  isOpen(p) &&
  !p.block.summary &&
  !p.block.state &&
  !p.block.worktree &&
  !p.composing &&
  !p.editing &&
  p.answered;
const isCompact = (
  p: RowProps,
  model: { revealed: boolean; keyboard: boolean }
) => canHide(p) && !model.revealed && !p.selected && !model.keyboard;

// One block's row. The list item and the branch around it belong to the reader.
export const Row = Html.component({
  name: "Row",
  props: RowProps,
  // The reader opened this row's compact prompt.
  model: Schema.Struct({
    revealed: Schema.Boolean,
    active: Schema.Boolean,
    keyboard: Schema.Boolean,
  }),
  message: RowMessage,
  events: Intent,
}).make({
  init: () => ({ revealed: false, active: false, keyboard: false }),
  subscriptions: ({ props }) => [
    Subscription.direct<null, typeof RowMessage.Type, Folio>(
      "cursor",
      props.block.id,
      null,
      (context, controls) => {
        const store = Context.get(context, Folio);
        const id = props.block.id;
        const send = () => {
          const view = store.view();
          const active = view.active === id;
          controls.emit(
            RowMessage.Cursor({ active, keyboard: active && view.keyboard })
          );
        };
        return {
          close: store.subscribeCursor(id, send),
          start: () => {
            if (store.view().active === id) send();
          },
        };
      }
    ),
  ],
  update: {
    Cursor: ($, { active, keyboard }) => $.evolve({ active, keyboard }),
    Requested: ($, { intent }) => $.emit(intent),
    ClickedBubble: ($, { select }) => {
      const { id } = $.props.block;
      return select
        ? $.emit(Intent.Select({ id }))
        : $.evolve({ revealed: isCompact($.props, $.model) }).emit(
            Intent.Activate({ id })
          );
    },
  },
  view: (h, model) => {
    const p = h.props;
    const b = p.block;
    const { id } = b;
    const ask = (intent: Intent) => RowMessage.Requested({ intent });
    const has = b.children.length > 0;
    const link = isLink(p);
    const open = isOpen(p);
    const hide = canHide(p);
    const compact = isCompact(p, model);
    // The summary and the text are separate instances: neither keeps the
    // other's opened code or loaded images.
    const prose = (name: string, text: string) =>
      Prose(h, ask, name, {
        id,
        text,
        class: name,
        theme: p.theme,
        links: p.links,
      });
    return h.div
      .class(
        compact && "compact-prompt",
        "row",
        model.active && "active",
        p.selected && "selected",
        b.collapsed && has && "folded",
        b.state === "running" && "running"
      )
      .attrs({
        id: `folio-row-${id}`,
        "data-marker": b.marker,
        "data-block": id,
        "data-kind": b.kind,
      })
      .children(
        has && !link
          ? h.button
              .class("fold")
              .attrs({
                "aria-expanded": flag(open),
                "aria-label": open ? "Fold" : "Unfold",
                title: open ? "Fold (space)" : "Unfold (space)",
              })
              .on("click", ask(Intent.Toggle({ id })))
              .children(icon(h, "chevron-right"))
          : h.span.class("fold"),
        hide && !p.selected
          ? h.button
              .class("prompt-bubble")
              .attrs({
                type: "button",
                "aria-expanded": flag(!compact),
                "aria-label":
                  (compact ? "Show prompt: " : "Hide prompt: ") + line(b, 80),
                title: compact ? line(b, 140) : "Hide prompt",
              })
              .on("click", ({ meta, ctrl, shift }) =>
                RowMessage.ClickedBubble({ select: meta || ctrl || shift })
              )
              .children(icon(h, "message-circle"))
          : h.button
              .class("dot")
              .attrs({
                "data-kind": b.kind,
                "aria-label": "Zoom into " + line(b, 40),
                title: "Zoom in (⌘↵)",
              })
              .on("click", ask(Intent.Zoom({ id })))
              .children(h.i),
        h.div.class("body").children(
          b.kind === "question" &&
            !link &&
            h.button
              .class("depth")
              .attrs({
                "aria-label": "Focus level " + p.depth,
                title: "Focus this question",
              })
              .on("click", ask(Intent.Zoom({ id })))
              .children("↳ " + p.depth),
          b.quote && h.blockquote.class("quote").children(b.quote),
          b.summary && !open && !p.editing
            ? prose("branch-summary", b.summary)
            : link
              ? h.button
                  .class("enter-branch")
                  .on("click", ask(Intent.Zoom({ id })))
                  .children(b.text, icon(h, "chevron-right"))
              : p.editing
                ? Editor(h, ask, b, false)
                : b.text
                  ? prose(
                      "text",
                      b.heading
                        ? "#".repeat(Math.max(2, b.heading)) + " " + b.text
                        : b.text
                    )
                  : h.div
                      .class("text")
                      .children(h.p.class("blank").children("Empty")),
          Status(h, b, p.sources, ask)
        ),
        b.collapsed &&
          has &&
          h.span
            .class("count")
            .attr("title", b.children.length + " hidden")
            .children(String(b.children.length)),
        h.div.class("tools").children(
          h.button
            .class("word")
            .attrs({ "data-action": "ask", title: "Ask a follow-up (A)" })
            .on("click", ask(Intent.Ask({ id })))
            .children("Ask"),
          !p.editing && AskOptions(h, ask, "row", { block: b }),
          b.kind === "answer" &&
            !isPlayground(b) &&
            h.button
              .attrs({ title: "Edit (E)", "aria-label": "Edit paragraph" })
              .on("click", ask(Intent.Edit({ id })))
              .children(icon(h, "pencil")),
          h.button
            .attrs({ "aria-label": "Add child", title: "Add child (⌘⇧↵)" })
            .on("click", ask(Intent.Add({ id, child: true })))
            .children(icon(h, "list-plus")),
          h.button
            .attrs({ "aria-label": "Add sibling", title: "Add sibling (↵)" })
            .on("click", ask(Intent.Add({ id, child: false })))
            .children(icon(h, "plus")),
          h.button
            .class("check")
            .attrs({
              "aria-label": "Select for combine",
              "aria-pressed": flag(p.selected),
              title: "Select (⌘-click)",
            })
            .on("click", ask(Intent.Select({ id })))
            .children(icon(h, "check")),
          h.button
            .attrs({ "aria-label": "Delete block", title: "Delete" })
            .on("click", ask(Intent.Remove({ id })))
            .children(icon(h, "x"))
        )
      );
  },
});
