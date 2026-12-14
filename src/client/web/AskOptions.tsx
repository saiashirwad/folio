import {
  ChevronDown,
  Lightbulb,
  PenLine,
  AlignLeft,
  MessageCircleQuestion,
  SlidersHorizontal,
} from "lucide-react";
import React, { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { activities } from "../../domain/prompt.ts";
import type { Block } from "../../domain/tree.ts";
import { useStore } from "../react.ts";

const choices = [
  ["playground", SlidersHorizontal, "Change an input and see what happens"],
  ["quiz", MessageCircleQuestion, "Predict an outcome and explain why"],
  ["brainstorm", Lightbulb, "Consider a trade-off or assumption"],
] as const;

export function AskOptions({
  block,
  quote,
  offset,
}: {
  block: Block;
  quote?: string;
  offset?: number | undefined;
}) {
  const { id } = block;
  const editable = block.kind === "answer" || block.kind === "note";
  const branch = !quote && block.children.length > 0;
  function edit(mode: "rewrite" | "summarize") {
    menu.current?.hidePopover();
    actions.rewrite(id, mode, quote, offset);
    if (quote) getSelection()?.removeAllRanges();
  }
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const menu = useRef<HTMLDivElement>(null);
  const { actions } = useStore();
  useLayoutEffect(() => {
    const el = menu.current;
    if (!el || !anchor) return;
    const rect = anchor.getBoundingClientRect();
    el.showPopover();
    el.style.left =
      Math.max(8, Math.min(rect.left - 8, innerWidth - el.offsetWidth - 8)) +
      "px";
    el.style.top =
      Math.max(
        8,
        rect.bottom + el.offsetHeight + 12 < innerHeight
          ? rect.bottom + 4
          : rect.top - el.offsetHeight - 4
      ) + "px";
    el.querySelector("button")?.focus({ preventScroll: true });
    // Scrolling the menu itself must not dismiss it.
    const close = (e: Event) => e.target === el || el.hidePopover();
    window.addEventListener("resize", close);
    window.addEventListener("scroll", close, true);
    return () => {
      window.removeEventListener("resize", close);
      window.removeEventListener("scroll", close, true);
    };
  }, [anchor]);
  return (
    <>
      <button
        className="ask-options"
        aria-label="Ask options"
        title="Ask options"
        aria-expanded={!!anchor}
        onClick={(e) => setAnchor(anchor ? null : e.currentTarget)}
      >
        <ChevronDown size={14} />
      </button>
      {anchor &&
        createPortal(
          <div
            ref={menu}
            popover="auto"
            className="ask-menu"
            role="group"
            aria-label="Explore this passage"
            onToggle={(e) => {
              if (e.newState === "closed") setAnchor(null);
            }}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                menu.current?.hidePopover();
                anchor.focus({ preventScroll: true });
              }
              if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault();
                const items = Array.from(
                  e.currentTarget.querySelectorAll("button")
                );
                const i = items.findIndex(
                  (item) => item === document.activeElement
                );
                items[
                  (i + (e.key === "ArrowDown" ? 1 : -1) + items.length) %
                    items.length
                ].focus();
              }
            }}
          >
            {choices.map(([key, Icon, description]) => (
              <button
                key={key}
                onClick={() => {
                  menu.current?.hidePopover();
                  if (quote) getSelection()?.removeAllRanges();
                  actions.explore(id, key, quote);
                }}
              >
                <Icon />
                <span>
                  {activities[key].title}
                  <small>{description}</small>
                </span>
              </button>
            ))}
            {!block.state &&
              block.text &&
              !(block.summary && block.collapsed) && (
                <>
                  {editable && (
                    <button onClick={() => edit("rewrite")}>
                      <PenLine />
                      <span>
                        Rewrite…
                        <small>
                          {quote
                            ? "Edit the selection in place"
                            : "Describe how to change this block"}
                        </small>
                      </span>
                    </button>
                  )}
                  {(editable || branch) && (
                    <button onClick={() => edit("summarize")}>
                      <AlignLeft />
                      <span>
                        Summarize
                        <small>
                          {branch
                            ? "Condense this branch and fold its children"
                            : quote
                              ? "Shorten the selection"
                              : "Shorten this block"}
                        </small>
                      </span>
                    </button>
                  )}
                </>
              )}
          </div>,
          document.body
        )}
    </>
  );
}
