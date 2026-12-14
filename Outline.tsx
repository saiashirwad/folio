import RichCode from "./RichCode.tsx";
import PromptPreview from "./PromptPreview.tsx";
import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import Markdown from "react-markdown";
import gfm from "remark-gfm";
import {
  ArrowUp,
  Check,
  ChevronRight,
  Combine,
  CornerDownRight,
  GitBranch,
  ListPlus,
  PanelLeft,
  Pencil,
  Plus,
  RotateCw,
  Square,
  X,
} from "lucide-react";
import { path, type ViewProps, type Block } from "./tree.ts";

const Prose = React.memo(({ text }: { text: string }) => (
  <Markdown
    remarkPlugins={[gfm]}
    components={{
      pre: ({ node, children }) => {
        const code = node?.children[0];
        if (code?.type !== "element" || code.tagName !== "code")
          return <pre>{children}</pre>;
        const source = code.children
          .map((child) => (child.type === "text" ? child.value : ""))
          .join("")
          .replace(/\n$/, "");
        const language =
          String(code.properties.className || "")
            .match(/language-([^ ,]+)/)?.[1]
            ?.toLowerCase() || "";
        return <RichCode language={language} source={source} />;
      },
      img: ({ alt }) => <em>{alt}</em>,
      a: ({ href, children }) => (
        <a href={href} target="_blank" rel="noreferrer">
          {children}
        </a>
      ),
    }}
  >
    {text}
  </Markdown>
));

const line = (b: Block | undefined, max = 64) => {
  const t = (b?.text || "").split("\n")[0].trim() || "Untitled";
  return t.length > max ? t.slice(0, max - 1) + "…" : t;
};
const control = (e: React.MouseEvent) =>
  (e.target as HTMLElement).closest("button,a,textarea,input,select,label");

function useGrow(value: string) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "0";
    el.style.height = el.scrollHeight + "px";
  }, [value]);
  return ref;
}

// Passage selection inside one block's text offers "Ask about selection".
function usePick() {
  const [pick, setPick] = useState<null | {
    id: string;
    quote: string;
    x: number;
    y: number;
  }>(null);
  useEffect(() => {
    const owner = (n: Node | null) =>
      (n instanceof Element ? n : n?.parentElement)
        ?.closest(".text")
        ?.closest<HTMLElement>("[data-block],[data-focus]");
    const read = () => {
      const s = getSelection();
      if (!s || s.isCollapsed || !s.rangeCount) return setPick(null);
      const a = owner(s.anchorNode);
      const quote = s.toString().trim();
      if (!a || a !== owner(s.focusNode) || !quote) return setPick(null);
      const r = s.getRangeAt(0).getBoundingClientRect();
      setPick({
        id: (a.dataset.block || a.dataset.focus)!,
        quote,
        x: Math.min(Math.max(r.left + r.width / 2, 108), innerWidth - 108),
        y: r.top < 48 ? r.bottom + 42 : r.top,
      });
    };
    const clear = () => setPick(null);
    document.addEventListener("selectionchange", read);
    addEventListener("scroll", clear, true);
    return () => {
      document.removeEventListener("selectionchange", read);
      removeEventListener("scroll", clear, true);
    };
  }, []);
  return pick;
}

function Editor({
  id,
  v,
  title,
}: {
  id: string;
  v: ViewProps;
  title?: boolean;
}) {
  const [value, setValue] = useState(
    (v.blocks[id].heading ? "#".repeat(v.blocks[id].heading!) + " " : "") +
      v.blocks[id].text,
  );
  const ref = useGrow(value);
  // Enter, Tab and Escape hand off themselves; the blur they cause must not commit again.
  const handled = useRef(false);
  useEffect(() => {
    const el = ref.current!;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, []);
  const hand = (then: () => void) => {
    handled.current = true;
    setTimeout(() => (handled.current = false));
    then();
  };
  const { actions } = v;
  return (
    <textarea
      ref={ref}
      className="edit"
      rows={1}
      value={value}
      aria-label={title ? "Edit title" : "Edit block"}
      placeholder={title ? "Untitled" : ""}
      onChange={(e) => setValue(e.target.value)}
      onBlur={() => handled.current || actions.edit(id, value)}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return;
        const structured = /^\s*(```|~~~|\|)|\n\s*\|? *:?-+ *\|/.test(value);
        if (structured && e.key === "Enter") {
          if (e.ctrlKey || e.metaKey) {
            e.preventDefault();
            hand(() => actions.edit(id, value));
          }
          return;
        }
        if (structured && e.key === "Tab" && !e.shiftKey) {
          e.preventDefault();
          const el = e.currentTarget;
          el.setRangeText("  ", el.selectionStart, el.selectionEnd, "end");
          setValue(el.value);
          return;
        }
        if (e.key === "Escape") {
          e.preventDefault();
          hand(() => actions.cancel());
        } else if (
          e.key === "Enter" &&
          !e.shiftKey &&
          !e.metaKey &&
          !e.ctrlKey
        ) {
          e.preventDefault();
          hand(() => {
            actions.edit(id, value);
            if (!title) actions.add(id, false);
          });
        } else if (e.key === "Tab") {
          e.preventDefault();
          hand(() => {
            actions.edit(id, value);
            if (!title) actions.move(id, e.shiftKey ? "out" : "in");
          });
        } else if (e.key === "Backspace" && !value && !title) {
          e.preventDefault();
          hand(() => actions.remove(id));
        }
      }}
    />
  );
}

// Run state, settings and worktree live on the question (or a root made from a prompt).
function Status({ b, v }: { b: Block; v: ViewProps }) {
  const s = b.settings;
  if (!b.state && !b.worktree && !s && !b.sources?.length) return null;
  return (
    <div className="status">
      {b.state === "running" && (
        <span className="working">
          <i />
          working
        </span>
      )}
      {s && (
        <span>
          {[s.provider, s.model, s.write ? "write" : "read-only"]
            .filter(Boolean)
            .join(" · ")}
        </span>
      )}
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
          <button className="act" onClick={() => v.actions.retry(b.id)}>
            <RotateCw />
            Retry
          </button>
        </>
      )}
    </div>
  );
}

function Composer({ v }: { v: ViewProps }) {
  const c = v.composer!;
  const { actions } = v;
  const ref = useGrow(v.draft);
  useEffect(() => ref.current?.focus(), [c.mode, c.target]);
  const label =
    c.mode === "ask"
      ? "Ask about this branch"
      : c.mode === "new"
        ? "New topic"
        : `Combine ${v.selected.length} blocks`;
  return (
    <form
      className={"composer " + c.mode}
      onSubmit={(e) => {
        e.preventDefault();
        actions.submit();
      }}
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        e.preventDefault();
        e.stopPropagation();
        actions.cancel();
      }}
    >
      <span className="dot" data-kind="question">
        <i />
      </span>
      <div className="body">
        {c.mode !== "ask" && <div className="label">{label}</div>}
        {c.quote && <blockquote className="quote">{c.quote}</blockquote>}
        {c.mode === "combine" && (
          <ul className="picked">
            {v.selected.map((id) => (
              <li key={id}>{line(v.blocks[id], 90)}</li>
            ))}
          </ul>
        )}
        <textarea
          ref={ref}
          rows={1}
          value={v.draft}
          aria-label={label}
          placeholder={
            c.mode === "ask"
              ? "Ask a follow-up about this branch…"
              : c.mode === "new"
                ? "What do you want to explore?"
                : "What should the agent make of these?"
          }
          onChange={(e) => actions.setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing)
              return;
            e.preventDefault();
            actions.submit();
          }}
        />
        <PromptPreview previewPrompt={v.previewPrompt} />
        <div className="opts">
          <div className="seg" role="radiogroup" aria-label="Agent">
            {(["codex", "go"] as const).map((p) => (
              <button
                key={p}
                type="button"
                role="radio"
                aria-checked={v.provider === p}
                onClick={() => actions.setProvider(p)}
              >
                {p}
              </button>
            ))}
          </div>
          <input
            className="model"
            value={v.model}
            aria-label="Model"
            placeholder="model"
            spellCheck={false}
            style={{ width: Math.max(7, v.model.length + 1) + "ch" }}
            onChange={(e) => actions.setModel(e.target.value)}
          />
          <label
            className="write"
            title={
              v.provider === "go"
                ? "OpenCode Go is read-only"
                : "Writes happen in an isolated worktree from HEAD"
            }
          >
            <input
              type="checkbox"
              disabled={v.provider === "go"}
              checked={v.write}
              onChange={(e) => actions.setWrite(e.target.checked)}
            />
            {v.write ? "new worktree" : "read-only"}
          </label>
          <span className="grow" />
          <button
            type="button"
            className="quiet"
            onClick={() => actions.cancel()}
          >
            Cancel <kbd>esc</kbd>
          </button>
          <button type="submit" disabled={!v.draft.trim()} className="send">
            {c.mode === "combine"
              ? "Combine"
              : c.mode === "new"
                ? "Create"
                : "Ask"}
            <kbd>↵</kbd>
          </button>
        </div>
      </div>
    </form>
  );
}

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

function Kids({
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

export default function Outline(v: ViewProps) {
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
