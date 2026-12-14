import { CornerDownRight, GitBranch, RotateCw, Square } from "lucide-react";
import React from "react";

import type { Block } from "../../domain/tree.ts";
import type { ViewProps } from "../react.ts";
import { line } from "./helpers.ts";

export function RunDetails({
  settings: s,
}: {
  settings: NonNullable<Block["settings"]>;
}) {
  return (
    <span>
      {[s.provider, s.model, s.write ? "write" : "read-only"]
        .filter(Boolean)
        .join(" · ")}
    </span>
  );
}

// Run state, settings and worktree live on the question (or a root made from a prompt).
export function Status({ b, v }: { b: Block; v: ViewProps }) {
  const s = b.kind === "root" ? undefined : b.settings;
  if (
    !b.previous &&
    !b.summary &&
    !b.state &&
    !b.worktree &&
    !s &&
    !b.sources?.length
  )
    return null;
  return (
    <div className="status">
      {b.state === "running" && (
        <span className="working">
          <i />
          {b.rewrite?.mode === "summarize"
            ? "summarizing"
            : b.rewrite
              ? "rewriting"
              : "working"}
        </span>
      )}
      {!b.state && (b.previous || b.summary) && (
        <button className="act" onClick={() => v.actions.restore(b.id)}>
          {b.summary ? "Remove summary" : "Undo rewrite"}
        </button>
      )}
      {b.state === "error" && b.rewrite && (
        <button className="act" onClick={() => v.actions.restore(b.id)}>
          Dismiss
        </button>
      )}
      {b.playground && (
        <span>
          {b.playground.mode === "revise" ? "Revision" : "Playground"}
          {b.playground.values.length
            ? " · " + b.playground.values.length + " values"
            : ""}
        </span>
      )}
      {s && <RunDetails settings={s} />}
      {b.worktree && (
        <span className="worktree" title={b.worktree}>
          <GitBranch />
          <bdi>{b.worktree}</bdi>
        </span>
      )}
      {b.sources?.map((id) => (
        <button
          key={id}
          className="source"
          title="Zoom to source"
          onClick={() => v.actions.zoom(id)}
        >
          <CornerDownRight />
          {line(v.blocks[id], 36)}
        </button>
      ))}
      {b.state === "running" && (
        <button className="act" onClick={() => v.actions.stop(b.id)}>
          <Square />
          Stop
        </button>
      )}
      {b.state === "error" && (
        <>
          <span className="bad">{b.error || "Failed"}</span>
          {(!b.rewrite || b.rewrite.source === b.text) && (
            <button className="act" onClick={() => v.actions.retry(b.id)}>
              <RotateCw />
              Retry
            </button>
          )}
        </>
      )}
    </div>
  );
}
