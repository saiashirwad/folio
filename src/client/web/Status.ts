import type { Html } from "@effect/ui/html";

import type { Block } from "../../domain/tree.ts";
import { Intent } from "../state/intent.ts";
import { icon } from "./icons.ts";

export const RunDetails = <M>(
  h: Html.H<M>,
  s: NonNullable<Block["settings"]>
) =>
  h.span(
    [s.provider, s.model, s.write ? "write" : "read-only"]
      .filter(Boolean)
      .join(" · ")
  );

export type Source = { readonly id: string; readonly label: string };

// Run state, settings and worktree live on the question (or a root made from a prompt).
// `on` turns what a button asks for into the caller's message.
export function Status<M>(
  h: Html.H<M>,
  b: Block,
  sources: ReadonlyArray<Source>,
  on: (intent: Intent) => M
) {
  const s = b.kind === "root" ? undefined : b.settings;
  if (
    !b.previous &&
    !b.branchUndo &&
    !b.summary &&
    !b.state &&
    !b.worktree &&
    !s &&
    !sources.length
  )
    return null;
  const act = (intent: Intent) => h.button.class("act").on("click", on(intent));
  return h.div.class("status").children(
    b.state === "running" &&
      h.span
        .class("working")
        .children(
          h.i,
          b.rewrite?.mode === "summarize"
            ? "summarizing"
            : b.rewrite
              ? "rewriting"
              : "working"
        ),
    !b.state &&
      (b.previous || b.branchUndo || b.summary) &&
      act(Intent.Restore({ id: b.id })).children(
        b.summary ? "Remove summary" : "Undo rewrite"
      ),
    b.state === "error" &&
      b.rewrite &&
      act(Intent.Restore({ id: b.id })).children("Dismiss"),
    b.playground &&
      h.span(
        (b.playground.mode === "revise" ? "Revision" : "Playground") +
          (b.playground.values.length
            ? " · " + b.playground.values.length + " values"
            : "")
      ),
    s && RunDetails(h, s),
    b.worktree &&
      h.span
        .class("worktree")
        .attr("title", b.worktree)
        .children(icon(h, "git-branch"), h.bdi(b.worktree)),
    sources.map(({ id, label }) =>
      h.button
        .key(id)
        .class("source")
        .attr("title", "Zoom to source")
        .on("click", on(Intent.Zoom({ id })))
        .children(icon(h, "corner-down-right"), label)
    ),
    b.state === "running" &&
      act(Intent.Stop({ id: b.id })).children(icon(h, "square"), "Stop"),
    b.state === "error" && h.span.class("bad").children(b.error || "Failed"),
    b.state === "error" &&
      (!b.rewrite || b.rewrite.source === b.text) &&
      act(Intent.Retry({ id: b.id })).children(icon(h, "rotate-cw"), "Retry")
  );
}
