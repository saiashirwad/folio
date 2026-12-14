import { ListTree } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type RefObject } from "react";

import { visible } from "../../domain/tree.ts";
import type { ViewProps } from "../react.ts";
import { line } from "./helpers.ts";

import "./reading-map.css";

function isProse(text: string) {
  return !/^\s*(?:```|~~~|\||\$\$|\\\[|!\[)/.test(text);
}

function landmarks({
  blocks,
  roots,
  focus,
  layout,
}: Pick<ViewProps, "blocks" | "roots" | "focus" | "layout">) {
  const marks: { id: string; title: string; detail: string; minor: boolean }[] =
    [];
  const ids = visible({ blocks, roots }, focus, false, layout === "Focus");
  const sparse =
    ids.filter((id) => blocks[id].heading || blocks[id].kind === "question")
      .length < 3;
  let gap = 0;
  for (const [index, id] of ids.entries()) {
    const b = blocks[id];
    const prose = isProse(b.text);
    if (
      id !== focus &&
      !b.heading &&
      b.kind !== "question" &&
      !(sparse && ++gap >= 12 && prose)
    )
      continue;
    const child = blocks[b.children[0]];
    const anchor = blocks[ids[index - 1]];
    const excerpt =
      child && isProse(child.text)
        ? child
        : b.kind === "question" && anchor && isProse(anchor.text)
          ? anchor
          : undefined;
    marks.push({
      id,
      title: prose ? line(b, 140) : "Top",
      detail:
        (b.collapsed && b.summary) ||
        b.quote ||
        (excerpt ? line(excerpt, 220) : ""),
      minor: id !== focus && (!b.heading || b.heading > 2),
    });
    gap = 0;
  }
  return marks;
}

export function ReadingMap({
  v,
  main,
}: {
  v: ViewProps;
  main: RefObject<HTMLElement | null>;
}) {
  const { blocks, roots, focus, layout } = v;
  const marks = useMemo(
    () => landmarks({ blocks, roots, focus, layout }),
    [blocks, roots, focus, layout]
  );
  const rail = useRef<HTMLElement>(null);
  const [open, setOpen] = useState(false);
  const [current, setCurrent] = useState(0);
  const [peek, setPeek] = useState<{ index: number; top: number }>();

  useEffect(() => {
    const pane = main.current;
    if (!pane || marks.length < 2) return;
    const rows = new Map(
      Array.from(
        pane.querySelectorAll<HTMLElement>(".row[data-block]"),
        (el) => [el.dataset.block, el]
      )
    );
    const nodes = marks.map((m) => rows.get(m.id));
    function track() {
      let lo = 0,
        hi = nodes.length;
      const limit =
        pane!.scrollTop === 0
          ? 0
          : pane!.scrollTop + pane!.clientHeight >= pane!.scrollHeight - 1
            ? Infinity
            : 60;
      while (lo + 1 < hi) {
        const mid = (lo + hi) >> 1;
        if ((nodes[mid]?.getBoundingClientRect().top ?? Infinity) <= limit)
          lo = mid;
        else hi = mid;
      }
      setCurrent(lo);
    }
    const observer = new ResizeObserver(track);
    observer.observe(pane.querySelector(".page")!);
    observer.observe(pane);
    pane.addEventListener("scroll", track);
    track();
    return () => {
      observer.disconnect();
      pane.removeEventListener("scroll", track);
    };
  }, [main, marks]);
  useEffect(() => {
    const nav = rail.current;
    const tick = nav?.children[current] as HTMLElement | undefined;
    if (nav && tick && !nav.matches(":hover,:focus-within")) {
      if (
        tick.offsetTop < nav.scrollTop ||
        tick.offsetTop + tick.offsetHeight > nav.scrollTop + nav.clientHeight
      )
        nav.scrollTop = tick.offsetTop - nav.clientHeight / 2;
    }
  }, [current, marks]);
  if (marks.length < 2) return null;
  const jump = (id: string) => {
    setPeek(undefined);
    if (id === focus) main.current?.scrollTo(0, 0);
    else
      main.current
        ?.querySelector(`[data-block="${CSS.escape(id)}"]`)
        ?.scrollIntoView({ block: "start" });
  };
  const preview = peek && marks[peek.index];
  return (
    <div className="reading-map">
      <button aria-label="Page outline" popoverTarget="page-outline">
        <ListTree />
      </button>
      <nav
        id="page-outline"
        aria-label="Page sections"
        popover="auto"
        onBeforeToggle={(e) => setOpen(e.newState === "open")}
        onToggle={(e) => {
          if (e.currentTarget.matches(":popover-open"))
            e.currentTarget
              .querySelector("[aria-current]")
              ?.scrollIntoView({ block: "nearest" });
        }}
      >
        {open &&
          marks.map(({ id, title }, i) => (
            <button
              key={id}
              aria-current={current === i ? "location" : undefined}
              onClick={(e) => {
                e.currentTarget.parentElement?.hidePopover();
                jump(id);
              }}
            >
              {title}
            </button>
          ))}
      </nav>
      <nav
        ref={rail}
        className="ticks"
        style={{
          fontSize: `clamp(8px, (100dvh - 88px) / ${marks.length}, 15px)`,
        }}
        aria-label="Page sections"
        onMouseLeave={() => setPeek(undefined)}
        onBlur={() => setPeek(undefined)}
        onScroll={() => setPeek(undefined)}
      >
        {marks.map(({ id, title, minor }, i) => {
          const show = (el: HTMLElement) =>
            setPeek({
              index: i,
              top: el.getBoundingClientRect().top + el.offsetHeight / 2,
            });
          return (
            <button
              key={id}
              aria-label={title}
              className={minor ? "minor" : ""}
              aria-current={current === i ? "location" : undefined}
              tabIndex={i === current ? 0 : -1}
              onMouseEnter={(e) => show(e.currentTarget)}
              onFocus={(e) => show(e.currentTarget)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.currentTarget.blur();
                  return;
                }
                if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                  e.preventDefault();
                  const next =
                    e.key === "ArrowDown"
                      ? e.currentTarget.nextElementSibling
                      : e.currentTarget.previousElementSibling;
                  if (next instanceof HTMLElement) next.focus();
                }
              }}
              onClick={() => jump(id)}
            />
          );
        })}
      </nav>
      {peek && preview && (
        <div
          className="map-preview"
          style={{ top: Math.min(peek.top, innerHeight - 90) }}
        >
          <strong>{preview.title}</strong>
          {preview.detail && <span>{preview.detail}</span>}
        </div>
      )}
    </div>
  );
}
