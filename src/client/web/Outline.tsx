import React, { useEffect, useRef, useState } from "react";
import { ArrowUp, Combine, ListPlus, PanelLeft, Plus } from "lucide-react";
import { path, type Block } from "../../domain/tree.ts";
import { useView } from "../react.ts";
import { Composer } from "./Composer.tsx";
import { Editor } from "./Editor.tsx";
import { control, line } from "./helpers.ts";
import { Kids } from "./Row.tsx";
import { Prose } from "./Prose.tsx";
import { Status } from "./Status.tsx";
import { usePick } from "./usePick.ts";

export default function Outline() {
  const v = useView();
  const { blocks, roots, focus, actions, composer } = v;
  const f = blocks[focus] as Block | undefined;
  const trail = f ? path({ blocks, roots }, focus) : [];
  const [side, setSide] = useState(
    () => matchMedia("(min-width: 760px)").matches,
  );
  useEffect(() => {
    const mq = matchMedia("(min-width: 760px)");
    const sync = () => setSide(mq.matches);
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, []);
  const main = useRef<HTMLElement>(null);
  const pick = usePick();
  useEffect(() => {
    main.current
      ?.querySelector(`[data-block="${CSS.escape(v.active)}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [v.active]);
  const go = (id: string) => {
    actions.zoom(id);
    if (!matchMedia("(min-width: 760px)").matches) setSide(false);
  };
  const standalone = composer && composer.mode !== "ask";
  const asking = composer?.mode === "ask" && composer.target === focus;
  return (
    <div className={side ? "app side-open" : "app"}>
      <nav className="side" aria-label="Outlines">
        <div className="brand">
          <span>Folio</span>
          <button
            aria-label="New topic"
            title="New topic"
            onClick={() => {
              if (innerWidth < 760) setSide(false);
              actions.newRoot();
            }}
          >
            <Plus />
          </button>
        </div>
        <ul className="roots">
          {roots.map((id) => (
            <li key={id}>
              <button
                className={trail[0] === id ? "current" : undefined}
                aria-current={trail[0] === id ? "page" : undefined}
                onClick={() => go(id)}
              >
                <i className={blocks[id]?.state || undefined} />
                <span>{line(blocks[id])}</span>
              </button>
            </li>
          ))}
        </ul>
        <dl className="keys">
          <dt>↵</dt>
          <dd>sibling</dd>
          <dt>⇥</dt>
          <dd>indent</dd>
          <dt>␣</dt>
          <dd>fold</dd>
          <dt>A</dt>
          <dd>ask</dd>
          <dt>E</dt>
          <dd>edit</dd>
          <dt>⌘↵</dt>
          <dd>zoom</dd>
        </dl>
        <div className="project" title={v.project}>
          <bdi>{v.project}</bdi>
        </div>
      </nav>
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
          <ol className="crumbs" aria-label="Path">
            {trail.map((id, i) => (
              <li key={id}>
                {i < trail.length - 1 ? (
                  <button onClick={() => actions.zoom(id)}>
                    {line(blocks[id], 40)}
                  </button>
                ) : (
                  <span aria-current="location">{line(blocks[id], 40)}</span>
                )}
              </li>
            ))}
          </ol>
          <button
            aria-label="New topic"
            className="new"
            onClick={() => {
              if (innerWidth < 760) setSide(false);
              actions.newRoot();
            }}
          >
            <Plus />
            <span>New topic</span>
          </button>
        </div>
        <div className="page">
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
                      (f.text.length > 120 || f.text.includes("\n")
                        ? " long"
                        : "")
                    }
                  >
                    {f.text ? (
                      <Prose text={f.text} />
                    ) : (
                      <p className="blank">Untitled</p>
                    )}
                  </div>
                )}
                <Status b={f} v={v} />
                <div className="headtools">
                  <button
                    data-action="ask"
                    className="word"
                    title="Ask about this outline (A)"
                    onClick={() => actions.ask(focus)}
                  >
                    Ask
                  </button>
                  <button
                    aria-label="Add block"
                    title="Add block"
                    onClick={() => actions.add(focus, true)}
                  >
                    <ListPlus />
                  </button>
                </div>
              </header>
              <Kids id={focus} v={v} composing={asking} top />
              <button className="more" onClick={() => actions.add(focus, true)}>
                <Plus />
                {f.children.length ? "New block" : "Empty. Add the first block"}
              </button>
            </>
          ) : (
            !standalone && (
              <div className="none">
                <p>No outline here yet.</p>
                <button
                  className="send"
                  onClick={() => {
                    if (innerWidth < 760) setSide(false);
                    actions.newRoot();
                  }}
                >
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
