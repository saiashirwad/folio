import React from "react";
import { Check, ChevronRight, ListPlus, Pencil, Plus, X } from "lucide-react";
import type { ViewProps } from "../react.ts";
import { Composer } from "./Composer.tsx";
import { Editor } from "./Editor.tsx";
import { control, line } from "./helpers.ts";
import { Prose } from "./Prose.tsx";
import { Status } from "./Status.tsx";

function Row({ id, v }: { id: string; v: ViewProps }) {
  const b = v.blocks[id];
  if (!b) return null;
  const { actions } = v;
  const composing = v.composer?.mode === "ask" && v.composer.target === id;
  const has = b.children.length > 0;
  const open = !b.collapsed || composing;
  const running = b.state === "running";
  const selected = v.selected.includes(id);
  const cls = [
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
        {has ? (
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
        <button
          className="dot"
          data-kind={b.kind}
          aria-label={"Zoom into " + line(b, 40)}
          title="Zoom in (⌘↵)"
          onClick={() => actions.zoom(id)}
        >
          <i />
        </button>
        <div className="body">
          {b.quote && <blockquote className="quote">{b.quote}</blockquote>}
          {v.editing === id ? (
            <Editor id={id} v={v} />
          ) : (
            <div className="text">
              {b.text ? (
                <Prose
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
          {b.kind === "answer" && (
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
        <Kids id={id} v={v} composing={composing} />
      )}
    </li>
  );
}

export function Kids({
  id,
  v,
  composing,
  top,
}: {
  id: string;
  v: ViewProps;
  composing: boolean;
  top?: boolean;
}) {
  const b = v.blocks[id];
  return (
    <div className={top ? "kids top" : "kids"}>
      <ul>
        {composing && (
          <li className="asking">
            <Composer v={v} />
          </li>
        )}
        {b.children.map((c) => (
          <Row key={c} id={c} v={v} />
        ))}
        {b.state === "running" && !b.children.length && (
          <li className="pending" aria-label="Working">
            <i />
            <i />
            <i />
          </li>
        )}
      </ul>
      {!top && b.kind !== "answer" && (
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
