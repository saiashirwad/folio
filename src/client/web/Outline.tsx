import {
  ArrowUp,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Link,
  Check,
  Combine,
  ListPlus,
  PanelLeft,
  Plus,
} from "lucide-react";
import React, { useEffect, useRef, useState } from "react";

import { path, adjacentBlocks, type Block } from "../../domain/tree.ts";
import { useView } from "../react.ts";
import { AskOptions } from "./AskOptions.tsx";
import { Composer } from "./Composer.tsx";
import { Editor } from "./Editor.tsx";
import { control, line } from "./helpers.ts";
import { Prose } from "./Prose.tsx";
import { ReadingMap } from "./ReadingMap.tsx";
import { Kids } from "./Row.tsx";
import { Sidebar } from "./Sidebar.tsx";
import { RunDetails, Status } from "./Status.tsx";
import { usePick } from "./usePick.ts";

// Matches the sidebar breakpoint in style.css. Below it the sidebar overlays the page.
const wide = "(min-width: 760px)";

export default function Outline() {
  const v = useView();
  const { blocks, roots, focus, actions, composer } = v;
  const f = blocks[focus] as Block | undefined;
  const session = f?.kind === "root" && (f.settings || f.title);
  const trail = f ? path({ blocks, roots }, focus) : [];
  const parent = trail.at(-2);
  const neighbors = parent && adjacentBlocks(v, parent, focus);
  const [side, setSide] = useState(() => matchMedia(wide).matches);
  useEffect(() => {
    const mq = matchMedia(wide);
    const sync = () => setSide(mq.matches);
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, []);
  const [copiedId, setCopied] = useState<string>();
  const copied = copiedId === focus;
  useEffect(() => {
    document.title = f ? line(f, 60) + " · Folio" : "Folio";
  }, [f]);
  useEffect(() => {
    if (!copied) return;
    const id = setTimeout(() => setCopied(undefined), 1800);
    return () => clearTimeout(id);
  }, [copied]);
  async function copyLink() {
    try {
      await navigator.clipboard.writeText(location.href);
      setCopied(focus);
    } catch {
      window.prompt("Copy this link", location.href);
    }
  }
  const main = useRef<HTMLElement>(null);
  const pick = usePick();
  useEffect(() => {
    main.current
      ?.querySelector(`[data-block="${CSS.escape(v.active)}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [v.active]);
  const layoutOrigin = useRef<string | null>(null);
  const switchLayout = (next: typeof v.layout) => {
    if (next === "Focus") {
      const rows = [
        ...main.current!.querySelectorAll<HTMLElement>(".row[data-block]"),
      ];
      const anchor =
        rows.find(
          (row) =>
            row.classList.contains("active") &&
            row.getBoundingClientRect().top >= 44 &&
            row.getBoundingClientRect().top < innerHeight
        ) ??
        rows.find(
          (row) => row.getBoundingClientRect().bottom > innerHeight * 0.35
        );
      if (anchor) actions.activate(anchor.dataset.block!);
      layoutOrigin.current = focus;
    }
    actions.setLayout(next);
    if (
      v.layout === "Focus" &&
      layoutOrigin.current &&
      trail.includes(layoutOrigin.current)
    ) {
      actions.zoom(layoutOrigin.current);
      actions.cursor(focus);
      layoutOrigin.current = null;
    }
  };
  const closeOverlay = () => {
    if (!matchMedia(wide).matches) setSide(false);
  };
  const go = (id: string) => {
    actions.zoom(id);
    closeOverlay();
  };
  const newTopic = () => {
    closeOverlay();
    actions.newRoot();
  };
  const standalone = composer && composer.mode !== "ask";
  const asking = composer?.mode === "ask" && composer.target === focus;
  return (
    <div className={side ? "app side-open" : "app"}>
      <Sidebar
        v={v}
        current={trail[0]}
        go={go}
        newTopic={newTopic}
        close={closeOverlay}
      />
      <button
        className="scrim"
        aria-label="Close outlines"
        tabIndex={-1}
        onClick={() => setSide(false)}
      />
      <main ref={main}>
        <div className="bar">
          <button
            aria-label="Toggle outlines"
            aria-expanded={side}
            title="Outlines"
            onClick={() => setSide(!side)}
          >
            <PanelLeft />
          </button>
          {parent && neighbors && (
            <nav className="section-nav" aria-label="Section navigation">
              {(
                [
                  ["Previous sibling", neighbors.previous, ChevronLeft],
                  ["Parent", parent, ChevronUp],
                  ["Next sibling", neighbors.next, ChevronRight],
                ] as const
              ).map(([label, id, Icon]) => (
                <button
                  key={label}
                  aria-label={label}
                  title={id ? label + " · " + line(blocks[id], 80) : label}
                  disabled={!id || !!composer || !!v.editing}
                  onClick={() => actions.zoom(id)}
                >
                  <Icon />
                </button>
              ))}
            </nav>
          )}
          <ol className="crumbs" aria-label="Path">
            {trail
              .filter((_, i) => i === 0 || i >= trail.length - 2)
              .map((id) => (
                <li key={id}>
                  {id !== focus ? (
                    <button onClick={() => actions.zoom(id)}>
                      {line(blocks[id], 40)}
                    </button>
                  ) : (
                    <span aria-current="location">{line(blocks[id], 40)}</span>
                  )}
                </li>
              ))}
          </ol>
          {f && <ReadingMap key={focus} v={v} main={main} />}
          {f && (
            <button
              aria-label={copied ? "Link copied" : "Copy link"}
              title="Copy link to this view"
              onClick={() => void copyLink()}
            >
              {copied ? <Check /> : <Link />}
            </button>
          )}
          <select
            className="layout"
            aria-label="Reply layout"
            title="Reply layout"
            disabled={!!composer || !!v.editing}
            value={v.layout}
            onChange={(e) => switchLayout(e.target.value as typeof v.layout)}
          >
            <option>Steps</option>
            <option>Flat</option>
            <option>Focus</option>
          </select>
          <button aria-label="New topic" className="new" onClick={newTopic}>
            <Plus />
            <span>New topic</span>
          </button>
        </div>
        <div className="page" data-layout={v.layout}>
          {v.layout === "Focus" && trail.length > 1 && (
            <button
              className="back-level"
              onClick={() =>
                actions.zoom(
                  trail
                    .slice(0, -1)
                    .reverse()
                    .find((k) => blocks[k].kind === "question") ?? trail[0]
                )
              }
            >
              ← {line(blocks[trail.at(-2)!], 85)}
            </button>
          )}
          {standalone && <Composer v={v} />}
          {f ? (
            <>
              <header
                className={"head" + (v.active === focus ? " active" : "")}
                data-focus={focus}
                data-kind={f.kind}
                onDoubleClick={(e) => control(e) || actions.edit(focus)}
              >
                {f.quote && (
                  <blockquote className="quote">{f.quote}</blockquote>
                )}
                {v.editing === focus ? (
                  <Editor id={focus} v={v} title />
                ) : (
                  <div
                    role="heading"
                    aria-level={1}
                    className={
                      "text" +
                      (!session &&
                      (f.text.length > 120 || f.text.includes("\n"))
                        ? " long"
                        : "")
                    }
                  >
                    {session ? (
                      f.title || line(f, 64)
                    ) : f.text ? (
                      <Prose id={focus} text={f.text} />
                    ) : (
                      <p className="blank">Untitled</p>
                    )}
                  </div>
                )}
                {session && (
                  <details key={focus} className="opening">
                    <summary>Original prompt</summary>
                    <div>{f.text}</div>
                    {f.settings && <RunDetails settings={f.settings} />}
                  </details>
                )}
                <Status b={f} v={v} />
                <div className="headtools">
                  {f.kind !== "root" && (
                    <>
                      <button
                        data-action="ask"
                        className="word"
                        title="Ask about this block (A)"
                        onClick={() => actions.ask(focus)}
                      >
                        Ask
                      </button>
                      {v.editing !== focus && <AskOptions block={f} />}
                    </>
                  )}
                  <button
                    aria-label="Add block"
                    title="Add block"
                    onClick={() => actions.add(focus, true)}
                  >
                    <ListPlus />
                  </button>
                </div>
              </header>
              {f.summary && f.collapsed && !asking ? (
                <div className="branch-summary">
                  <Prose id={focus} text={f.summary} />
                  <button
                    className="word"
                    onClick={() => actions.toggle(focus)}
                  >
                    Show full branch
                  </button>
                </div>
              ) : (
                <Kids id={focus} v={v} composing={asking} top />
              )}
              <button className="more" onClick={() => actions.add(focus, true)}>
                <Plus />
                {f.children.length ? "New block" : "Empty. Add the first block"}
              </button>
            </>
          ) : (
            !standalone && (
              <div className="none">
                <p>No outline here yet.</p>
                <button className="send" onClick={newTopic}>
                  <Plus />
                  New outline
                </button>
              </div>
            )
          )}
          {v.selected.length > 0 && (
            <div className="selection" role="status">
              <span>{v.selected.length} selected</span>
              <button
                className="send"
                disabled={v.selected.length < 2}
                title={
                  v.selected.length < 2
                    ? "Select at least two blocks"
                    : "Combine selected blocks"
                }
                onClick={() => actions.combine()}
              >
                <Combine />
                Combine
              </button>
            </div>
          )}
        </div>
      </main>
      {pick && (
        <div
          className="pick"
          style={{ left: pick.x, top: pick.y }}
          onMouseDown={(e) => e.preventDefault()}
        >
          <button
            data-action="ask-quote"
            onClick={() => {
              actions.ask(pick.id, pick.quote);
              getSelection()?.removeAllRanges();
            }}
          >
            <ArrowUp />
            Ask
          </button>
          {blocks[pick.id] && (
            <AskOptions
              block={blocks[pick.id]}
              quote={pick.quote}
              offset={
                blocks[pick.id].text.slice(
                  pick.offset,
                  (pick.offset ?? 0) + pick.quote.length
                ) === pick.quote
                  ? pick.offset
                  : undefined
              }
            />
          )}
          <button
            data-action="outline-quote"
            onClick={() => {
              actions.add(pick.id, true, pick.quote);
              getSelection()?.removeAllRanges();
            }}
          >
            <ListPlus />
            Start outline
          </button>
        </div>
      )}
    </div>
  );
}
