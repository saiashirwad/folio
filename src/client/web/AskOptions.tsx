import {
  ChevronDown,
  Lightbulb,
  MessageCircleQuestion,
  SlidersHorizontal,
} from "lucide-react";
import React, { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { activities } from "../../domain/prompt.ts";
import { useStore } from "../react.ts";

const choices = [
  ["playground", SlidersHorizontal, "Change an input and see what happens"],
  ["quiz", MessageCircleQuestion, "Predict an outcome and explain why"],
  ["brainstorm", Lightbulb, "Consider a trade-off or assumption"],
] as const;

export function AskOptions({ id, quote }: { id: string; quote?: string }) {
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
    const close = () => el.hidePopover();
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
          </div>,
          document.body
        )}
    </>
  );
}
