import {
  Check,
  ChevronRight,
  MessageCircle,
  ListPlus,
  Pencil,
  Plus,
  X,
} from "lucide-react";
import React, { useState } from "react";

import { isPlayground } from "../../domain/tree.ts";
import type { ViewProps } from "../react.ts";
import { AskOptions } from "./AskOptions.tsx";
import { Composer } from "./Composer.tsx";
import { Editor } from "./Editor.tsx";
import { control, line } from "./helpers.ts";
import { Prose } from "./Prose.tsx";
import { Status } from "./Status.tsx";

function Row({ id, v, depth }: { id: string; v: ViewProps; depth: number }) {
  const [revealed, reveal] = useState(false);
  const b = v.blocks[id];
  if (!b) return null;
  const { actions } = v;
  const composing = v.composer?.mode === "ask" && v.composer.target === id;
  const has = b.children.length > 0;
  const link =
    v.layout === "Focus" &&
    b.kind === "question" &&
    !b.summary &&
    !b.rewrite &&
    !composing &&
    v.editing !== id;
  const open = (!b.collapsed || composing) && !link;
  const running = b.state === "running";
  const selected = v.selected.includes(id);
  const canHide =
    b.kind === "question" &&
    open &&
    !b.summary &&
    !b.state &&
    !b.worktree &&
    !composing &&
    v.editing !== id &&
    v.blocks[b.children[0]]?.kind === "answer";
  const compact =
    canHide && !revealed && !selected && !(v.keyboard && v.active === id);
  const cls = [
    compact && "compact-prompt",
    "row",
    v.active === id && "active",
    selected && "selected",
    b.collapsed && has && "folded",
    running && "running",
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <li
      data-kind={b.kind}
      data-heading={b.heading}
      data-level={depth}
      data-limit={depth > 3 || v.layout !== "Steps" ? true : undefined}
      data-list={b.marker}
      data-indented={b.indented || undefined}
      className={running ? "running" : undefined}
    >
      <div
        className={cls}
        data-marker={b.marker}
        data-block={id}
        data-kind={b.kind}
        onMouseDown={(e) => {
          // Keep modifier clicks for block selection instead of text selection.
          if ((e.metaKey || e.ctrlKey || e.shiftKey) && !control(e))
            e.preventDefault();
        }}
        onClick={(e) => {
          if (control(e)) return;
          if (e.metaKey || e.ctrlKey || e.shiftKey) actions.select(id);
          else if (v.active !== id) actions.activate(id);
        }}
        onDoubleClick={(e) =>
          b.kind === "answer" || control(e) || actions.edit(id)
        }
      >
        {has && !link ? (
          <button
            className="fold"
            aria-expanded={open}
            aria-label={open ? "Fold" : "Unfold"}
            title={open ? "Fold (space)" : "Unfold (space)"}
            onClick={() => actions.toggle(id)}
          >
            <ChevronRight />
          </button>
        ) : (
          <span className="fold" />
        )}
        {canHide && !selected ? (
          <button
            className="prompt-bubble"
            type="button"
            aria-expanded={!compact}
            aria-label={
              (compact ? "Show prompt: " : "Hide prompt: ") + line(b, 80)
            }
            title={compact ? line(b, 140) : "Hide prompt"}
            onClick={(e) => {
              if (e.metaKey || e.ctrlKey || e.shiftKey) {
                actions.select(id);
                return;
              }
              actions.activate(id);
              reveal(compact);
            }}
          >
            <MessageCircle />
          </button>
        ) : (
          <button
            className="dot"
            data-kind={b.kind}
            aria-label={"Zoom into " + line(b, 40)}
            title="Zoom in (⌘↵)"
            onClick={() => actions.zoom(id)}
          >
            <i />
          </button>
        )}
        <div className="body">
          {b.kind === "question" && !link && (
            <button
              className="depth"
              aria-label={"Focus level " + depth}
              title="Focus this question"
              onClick={() => actions.zoom(id)}
            >
              ↳ {depth}
            </button>
          )}
          {b.quote && <blockquote className="quote">{b.quote}</blockquote>}
          {b.summary && !open && v.editing !== id ? (
            <div className="branch-summary">
              <Prose id={id} text={b.summary} />
            </div>
          ) : link ? (
            <button className="enter-branch" onClick={() => actions.zoom(id)}>
              {b.text}
              <ChevronRight />
            </button>
          ) : v.editing === id ? (
            <Editor id={id} v={v} />
          ) : (
            <div className="text">
              {b.text ? (
                <Prose
                  id={id}
                  text={
                    b.heading
                      ? "#".repeat(Math.max(2, b.heading)) + " " + b.text
                      : b.text
                  }
                />
              ) : (
                <p className="blank">Empty</p>
              )}
            </div>
          )}
          <Status b={b} v={v} />
        </div>
        {b.collapsed && has && (
          <span className="count" title={b.children.length + " hidden"}>
            {b.children.length}
          </span>
        )}
        <div className="tools">
          <button
            data-action="ask"
            className="word"
            title="Ask a follow-up (A)"
            onClick={() => actions.ask(id)}
          >
            Ask
          </button>
          {v.editing !== id && <AskOptions block={b} />}
          {b.kind === "answer" && !isPlayground(b) && (
            <button
              title="Edit (E)"
              aria-label="Edit paragraph"
              onClick={() => actions.edit(id)}
            >
              <Pencil />
            </button>
          )}
          <button
            aria-label="Add child"
            title="Add child (⌘⇧↵)"
            onClick={() => actions.add(id, true)}
          >
            <ListPlus />
          </button>
          <button
            aria-label="Add sibling"
            title="Add sibling (↵)"
            onClick={() => actions.add(id, false)}
          >
            <Plus />
          </button>
          <button
            className="check"
            aria-label="Select for combine"
            aria-pressed={selected}
            title="Select (⌘-click)"
            onClick={() => actions.select(id)}
          >
            <Check />
          </button>
          <button
            aria-label="Delete block"
            title="Delete"
            onClick={() => actions.remove(id)}
          >
            <X />
          </button>
        </div>
      </div>
      {open && (has || composing || running) && (
        <Kids id={id} v={v} composing={composing} depth={depth} />
      )}
    </li>
  );
}

export function Kids({
  id,
  v,
  composing,
  top,
  depth = 0,
}: {
  depth?: number;
  id: string;
  v: ViewProps;
  composing: boolean;
  top?: boolean;
}) {
  const b = v.blocks[id];
  const last = v.blocks[b.children.at(-1) ?? ""];
  const reply = b.activity === "quiz" || b.activity === "brainstorm";
  return (
    <div className={top ? "kids top" : "kids"}>
      <ul>
        {composing && (
          <li className="asking">
            <Composer v={v} />
          </li>
        )}
        {b.children.map((c) => {
          const child = v.blocks[c];
          if (!child) return null;
          const deeper =
            child.kind === "question" ||
            child.kind === "note" ||
            child.indented ||
            (b.marker && child.marker);
          return <Row key={c} id={c} v={v} depth={depth + (deeper ? 1 : 0)} />;
        })}
        {reply &&
          !b.state &&
          last?.kind === "answer" &&
          !last.children.length &&
          v.composer?.target !== last.id && (
            <li className="respond">
              <button className="word" onClick={() => v.actions.ask(last.id)}>
                {b.activity === "quiz" ? "Answer" : "Respond"}
              </button>
            </li>
          )}
        {b.state === "running" && !b.children.length && (
          <li className="pending" aria-label="Working">
            <i />
            <i />
            <i />
          </li>
        )}
      </ul>
      {!top && b.kind !== "answer" && depth < 3 && v.layout === "Steps" && (
        <button
          className="guide"
          tabIndex={-1}
          aria-label="Fold branch"
          title="Fold branch"
          onClick={() => v.actions.toggle(id)}
        />
      )}
    </div>
  );
}
