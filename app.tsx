import React, { useState, useEffect, useRef, useLayoutEffect } from "react";
import { createRoot } from "react-dom/client";
import Markdown from "react-markdown";
import gfm from "remark-gfm";
import {
  ArrowUpRight,
  ArrowUp,
  ArrowLeft,
  Plus,
  Layers,
  MessageCircle,
  BookOpen,
  ChevronRight,
  X,
  Highlighter,
  LoaderCircle,
  NotebookPen,
  Menu,
  Square,
} from "lucide-react";
import { Schema } from "effect";
import { Ask } from "./contract.ts";
import { seed, title, body, context, type Page, type Anchor } from "./pages.ts";
import "./style.css";

const project: string = (await (await fetch("/project")).json()).project;
const key = "folio:v1:" + project;
const stored = JSON.parse(localStorage.getItem(key) || "null");
const initial: Page[] = (stored?.pages || seed).map((p: Page) =>
  p.state === "running"
    ? { ...p, state: "error", error: "Interrupted by reload." }
    : p,
);
const jobs = new Map<string, AbortController>();
const Prose = React.memo(({ text }: { text: string }) => (
  <Markdown
    remarkPlugins={[gfm]}
    components={{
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
function locate(root: HTMLElement, a: Anchor) {
  if (!a.quote) return;
  const content = root.textContent || "";
  const start =
    content.slice(a.start, a.end) === a.quote
      ? a.start
      : content.indexOf(a.quote);
  if (start < 0) return;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const range = new Range();
  let i = 0;
  while (walker.nextNode()) {
    const n = walker.currentNode,
      len = n.textContent!.length;
    if (i <= start && start < i + len) range.setStart(n, start - i);
    if (i + len >= start + a.quote.length) {
      range.setEnd(n, start + a.quote.length - i);
      return range;
    }
    i += len;
  }
}
function App() {
  const [pages, setPages] = useState(initial);
  const [id, setId] = useState<string>(stored?.id || "intro");
  const [panel, panelSet] = useState("");
  const [anchor, setAnchor] = useState<Anchor>();
  const [question, setQuestion] = useState("");
  const [scope, setScope] = useState<"page" | "all">("page");
  const [picked, pick] = useState<string[]>([]);
  const [provider, setProvider] = useState<"codex" | "go">(
    stored?.provider || "codex",
  );
  const [models, setModels] = useState<Record<string, string>>(
    stored?.models || { codex: "gpt-6.3-astra", go: "muse-ember-1.1-free" },
  );
  const [write, setWrite] = useState(false);
  const [positions, position] = useState<number[]>([]);
  const [toc, outline] = useState<HTMLElement[]>([]);
  const [active, activate] = useState(0);
  const [warning, warn] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const scroll = useRef<Record<string, number>>({});
  const find = (k: string) => pages.find((p) => p.id === k)!;
  const page = find(id);
  const detail = find(panel);
  const notes = pages
    .filter((p) => p.anchor?.parent === id)
    .sort((a, b) => a.anchor!.start - b.anchor!.start);
  const allNotes = pages
    .filter((p) => p.anchor)
    .sort(
      (a, b) =>
        pages.indexOf(find(a.anchor!.parent)) -
          pages.indexOf(find(b.anchor!.parent)) ||
        a.anchor!.start - b.anchor!.start,
    );
  const listed = scope === "page" ? notes : allNotes;
  function sectionFor(n: Page) {
    if (scope === "all") return title(find(n.anchor!.parent));
    if (!root.current || !n.anchor?.quote) return "Overview";
    const selection = locate(root.current, n.anchor);
    return (
      toc.findLast((h) => selection && selection.comparePoint(h, 0) <= 0)
        ?.textContent || "Overview"
    );
  }
  function close() {
    panelSet("");
    setAnchor(undefined);
    setWrite(false);
    window.getSelection()?.removeAllRanges();
  }
  function open(k: string, jump?: Anchor) {
    scroll.current[id] = window.scrollY;
    close();
    setId(k);
    requestAnimationFrame(() => {
      window.scrollTo(0, scroll.current[k] || 0);
      if (jump && root.current) {
        const r = locate(root.current, jump);
        if (r)
          window.scrollBy(
            0,
            r.getBoundingClientRect().top - innerHeight * 0.38,
          );
      }
    });
  }
  function compose(a?: Anchor, synthesis = false) {
    setQuestion(
      synthesis
        ? "Bring these together into one clear explanation. Resolve disagreements and suggest a next step."
        : "",
    );
    setAnchor(a);
    setWrite(false);
    panelSet(synthesis ? "combine" : "compose");
  }
  useEffect(() => {
    try {
      localStorage.setItem(
        key,
        JSON.stringify({ pages, id, provider, models }),
      );
    } catch {
      warn(true);
    }
  }, [pages, id, provider, models]);
  useEffect(() => {
    function keys(e: KeyboardEvent) {
      if (e.key === "Escape") close();
      if ((e.metaKey || e.ctrlKey) && e.key === "i") {
        e.preventDefault();
        panelSet("notes");
      }
    }
    window.addEventListener("keydown", keys);
    return () => window.removeEventListener("keydown", keys);
  }, []);
  useLayoutEffect(() => {
    const el = root.current!;
    const heads = Array.from(el.querySelectorAll<HTMLElement>("h2,h3"));
    outline(heads);
    function measure() {
      const ranges: Range[] = [];
      let bottom = -16;
      const yy = notes.map((p) => {
        const r = locate(el, p.anchor!);
        if (r) ranges.push(r);
        bottom = Math.max(
          bottom + 108,
          (r?.getBoundingClientRect().top || 0) -
            el.getBoundingClientRect().top,
        );
        return bottom;
      });
      if (CSS.highlights) {
        CSS.highlights.set("notes", new Highlight(...ranges));
        const focus = anchor || detail?.anchor;
        const range = focus?.parent === id && locate(el, focus);
        CSS.highlights.set("focus", new Highlight(...(range ? [range] : [])));
      }
      position(yy);
    }
    function reading() {
      activate(
        Math.max(
          0,
          heads.filter((h) => h.getBoundingClientRect().top < 175).length - 1,
        ),
      );
    }
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    measure();
    reading();
    window.addEventListener("scroll", reading);
    return () => {
      observer.disconnect();
      window.removeEventListener("scroll", reading);
    };
  }, [id, pages, anchor, panel]);
  function selection() {
    const s = getSelection(),
      el = root.current!;
    if (
      panel ||
      !s?.rangeCount ||
      s.isCollapsed ||
      !el.contains(s.anchorNode) ||
      !el.contains(s.focusNode)
    )
      return;
    const range = s.getRangeAt(0);
    const prefix = new Range();
    prefix.selectNodeContents(el);
    prefix.setEnd(range.startContainer, range.startOffset);
    const start = prefix.toString().length,
      quote = range.toString();
    if (quote.trim())
      compose({ parent: id, start, end: start + quote.length, quote });
  }
  function patch(k: string, change: Partial<Page>) {
    setPages((old) => old.map((p) => (p.id === k ? { ...p, ...change } : p)));
  }
  async function run(p: Page) {
    const controller = new AbortController();
    jobs.set(p.id, controller);
    patch(p.id, { state: "running", error: undefined });
    try {
      const resp = await fetch("/ask", {
        method: "POST",
        signal: controller.signal,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...p.settings, prompt: context(p, pages) }),
      });
      const value = await resp.json();
      if (!resp.ok)
        throw Error(Schema.decodeUnknownSync(Ask.failure)(value).error);
      patch(p.id, {
        ...Schema.decodeUnknownSync(Ask.output)(value),
        state: "ready",
      });
    } catch (e) {
      patch(p.id, {
        state: "error",
        error: controller.signal.aborted
          ? p.settings?.write
            ? "Stopped. Check ~/.folio/worktrees for partial changes."
            : "Stopped."
          : String(e),
      });
    } finally {
      jobs.delete(p.id);
    }
  }
  function submit(save = false) {
    if (!question.trim()) return;
    const p: Page = {
      id: crypto.randomUUID(),
      anchor,
      question: question.trim(),
      text: "",
      state: save ? "saved" : "running",
      sources: panel === "combine" ? picked : undefined,
      settings: {
        provider,
        model: models[provider].trim(),
        write: save ? false : write,
      },
    };
    setPages((old) => [...old, p]);
    if (panel === "combine") pick([]);
    if (anchor) close();
    else open(p.id);
    if (!save) void run(p);
  }
  function status(p: Page) {
    return p.state === "running" ? (
      <>
        <LoaderCircle className="spin" /> Thinking…
      </>
    ) : p.state === "error" ? (
      "Needs attention"
    ) : p.state === "saved" ? (
      "Saved for later"
    ) : (
      "View reply"
    );
  }
  function result(p: Page) {
    return (
      <>
        {p.worktree && (
          <div className="path">Isolated worktree · {p.worktree}</div>
        )}
        {p.state === "running" ? (
          <div className="row">
            {status(p)}{" "}
            <button onClick={() => jobs.get(p.id)?.abort()}>
              <Square /> Stop
            </button>
          </div>
        ) : p.state !== "ready" ? (
          <>
            <pre>{p.error}</pre>
            <button className="primary" onClick={() => run(p)}>
              {p.state === "saved" ? "Ask now" : "Try again"}
            </button>
          </>
        ) : null}
      </>
    );
  }
  function toggle(k: string) {
    pick((old) => (old.includes(k) ? old.filter((i) => i !== k) : [...old, k]));
  }
  const back =
    page.anchor?.parent ||
    (page.sources?.length && find(page.sources[0]).anchor?.parent);
  const sidebar = (
    <>
      <div className="label">On this page</div>
      {toc.map((h, i) => (
        <button
          className={"toc " + (active === i ? "active" : "")}
          key={i}
          onClick={() => {
            close();
            h.scrollIntoView({ behavior: "smooth" });
          }}
        >
          <span>{String(i + 1).padStart(2, "0")}</span>
          {h.textContent}
        </button>
      ))}
      <hr />
      <div className="label">Pages</div>
      {pages
        .filter((p) => !p.anchor)
        .reverse()
        .map((p) => (
          <button
            className={"page " + (p.id === id ? "current" : "")}
            key={p.id}
            onClick={() => open(p.id)}
          >
            <BookOpen />
            <span>{title(p)}</span>
            {p.state === "running" && <LoaderCircle className="spin" />}
          </button>
        ))}
    </>
  );
  return (
    <>
      <header>
        <div className="row">
          <button className="mobile" onClick={() => panelSet("menu")}>
            <Menu />
          </button>
          <button className="logo" onClick={() => open("intro")}>
            <svg viewBox="0 0 30 30">
              <path d="M2 7 14 2v21L2 28zM17 2l11 5v21l-11-5z" />
            </svg>
            Folio
          </button>
        </div>
        <div className="row">
          <button onClick={() => panelSet("notes")}>
            <Layers /> Questions <b>{notes.length}</b>
          </button>
          <button className="primary" onClick={() => compose()}>
            <Plus /> New page
          </button>
        </div>
      </header>
      {warning && (
        <strong>Storage full. New changes won't survive a reload.</strong>
      )}
      <main>
        <nav>{sidebar}</nav>
        <article>
          <div className="meta">
            {back ? (
              <button onClick={() => open(back)}>
                <ArrowLeft /> {title(find(back))}
              </button>
            ) : (
              <span className="label">
                {page.settings
                  ? page.sources
                    ? "Synthesis"
                    : "Reading page"
                  : "Sample page"}
              </span>
            )}
            <button onClick={() => panelSet("prompt")}>
              <MessageCircle /> Prompt
            </button>
          </div>
          <h1>{title(page)}</h1>
          {page.sources && (
            <div className="row">
              {page.sources.map((k, i) => (
                <button key={k} onClick={() => panelSet(k)}>
                  Source {i + 1} <ArrowUpRight />
                </button>
              ))}
            </div>
          )}
          {result(page)}
          <div className="reading">
            <div
              className="prose"
              ref={root}
              onMouseUp={selection}
              onKeyUp={(e) => {
                if (e.key === "Shift") selection();
              }}
              onTouchEnd={() => setTimeout(selection, 250)}
              onClick={(e) => {
                if (!getSelection()?.isCollapsed || panel) return;
                const match = notes.find((p) =>
                  Array.from(
                    locate(root.current!, p.anchor!)?.getClientRects() || [],
                  ).some(
                    (r) =>
                      r.left <= e.clientX &&
                      r.right >= e.clientX &&
                      r.top <= e.clientY &&
                      r.bottom >= e.clientY,
                  ),
                );
                if (match) panelSet(match.id);
              }}
            >
              <Prose text={body(page)} />
            </div>
            <aside>
              <div className="tip">
                <Highlighter /> Select a passage to ask a question or save a
                thought.
              </div>
              {notes.map((n, i) => (
                <button
                  className="note"
                  key={n.id}
                  style={{ top: positions[i] }}
                  onClick={() => panelSet(n.id)}
                >
                  <small>{String(i + 1).padStart(2, "0")}</small>
                  <span>{n.question}</span>
                  <em>
                    {status(n)} <ArrowUpRight />
                  </em>
                </button>
              ))}
            </aside>
          </div>
          {page.state === "ready" && (
            <button
              className="follow"
              onClick={() =>
                compose({ parent: id, start: 0, end: 0, quote: "" })
              }
            >
              <Plus /> Ask about this page
            </button>
          )}
        </article>
      </main>
      {panel && (
        <div
          className={"veil " + (anchor ? "light" : "")}
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) close();
          }}
        >
          <section
            role="dialog"
            aria-label="Page tools"
            className={
              panel === "compose" || panel === "combine" ? "composer" : "drawer"
            }
          >
            <div className="between">
              <div className="label">
                {panel === "notes"
                  ? "Questions · " + listed.length
                  : panel === "menu"
                    ? "Library"
                    : panel === "prompt"
                      ? "Original prompt"
                      : detail
                        ? "In the margin"
                        : anchor
                          ? "Ask about this passage"
                          : panel === "combine"
                            ? "Combine · " + picked.length
                            : "New page"}
              </div>
              <button aria-label="Close" onClick={close}>
                <X />
              </button>
            </div>
            {panel === "menu" ? (
              sidebar
            ) : panel === "prompt" ? (
              <>
                <h3>{page.question}</h3>
                <p>{page.settings?.model || "Sample"}</p>
              </>
            ) : panel === "notes" ? (
              <>
                <div className="row tabs">
                  <button
                    className={scope === "page" ? "current" : ""}
                    onClick={() => setScope("page")}
                  >
                    This page
                  </button>
                  <button
                    className={scope === "all" ? "current" : ""}
                    onClick={() => setScope("all")}
                  >
                    All pages
                  </button>
                </div>
                <p>
                  {listed.length
                    ? "Choose questions to explore together on a fresh page."
                    : "Select a passage to add your first question here."}{" "}
                  ⌘ I opens this list.
                </p>
                {listed.map((n, i) => (
                  <React.Fragment key={n.id}>
                    {(!i || sectionFor(n) !== sectionFor(listed[i - 1])) && (
                      <h3>{sectionFor(n)}</h3>
                    )}
                    <div className="entry">
                      <input
                        aria-label={"Select " + n.question}
                        type="checkbox"
                        checked={picked.includes(n.id)}
                        onChange={() => toggle(n.id)}
                      />
                      <div>
                        <button onClick={() => panelSet(n.id)}>
                          {n.question} <ChevronRight />
                        </button>
                        {n.state === "ready" ? (
                          <div className="summary">
                            {body(n).split("\n")[0].replaceAll("**", "")}
                          </div>
                        ) : (
                          <small>{status(n)}</small>
                        )}
                        <button
                          className="source"
                          onClick={() => open(n.anchor!.parent, n.anchor)}
                        >
                          {n.anchor!.quote || title(find(n.anchor!.parent))}
                        </button>
                      </div>
                    </div>
                  </React.Fragment>
                ))}
                <footer>
                  <button
                    className="primary"
                    disabled={
                      !picked.length ||
                      picked.some((k) => find(k).state === "running")
                    }
                    onClick={() => compose(undefined, true)}
                  >
                    <Layers /> Combine selected ({picked.length})
                  </button>
                </footer>
              </>
            ) : detail ? (
              <>
                <button
                  className="source"
                  onClick={() => open(detail.anchor!.parent, detail.anchor)}
                >
                  {detail.anchor!.quote || title(find(detail.anchor!.parent))}{" "}
                  <ArrowUpRight />
                </button>
                <h3>{detail.question}</h3>
                {result(detail)}
                {detail.state === "ready" && (
                  <>
                    <button className="primary" onClick={() => open(detail.id)}>
                      Open as page <ArrowUpRight />
                    </button>
                    <div className="prose">
                      <Prose text={detail.text} />
                    </div>
                  </>
                )}
                <footer>
                  <button onClick={() => panelSet("notes")}>
                    <ArrowLeft /> Questions
                  </button>
                </footer>
              </>
            ) : (
              <>
                {anchor?.quote && <blockquote>{anchor.quote}</blockquote>}
                {panel === "combine" && (
                  <blockquote>
                    {picked.map((k) => (
                      <div key={k}>{find(k).question}</div>
                    ))}
                  </blockquote>
                )}
                <textarea
                  autoFocus
                  value={question}
                  placeholder={
                    anchor
                      ? "What are you curious about?"
                      : "What would you like to explore?"
                  }
                  onChange={(e) => setQuestion(e.target.value)}
                  onKeyDown={(e) => {
                    if (
                      e.key === "Enter" &&
                      !e.shiftKey &&
                      !e.nativeEvent.isComposing
                    ) {
                      e.preventDefault();
                      submit();
                    }
                  }}
                />
                <div className="options">
                  <select
                    aria-label="Provider"
                    value={provider}
                    onChange={(e) => {
                      setProvider(e.target.value as typeof provider);
                      setWrite(false);
                    }}
                  >
                    <option value="codex">Codex</option>
                    <option value="go">OpenCode Go</option>
                  </select>
                  <input
                    aria-label="Model"
                    placeholder="Default model"
                    value={models[provider]}
                    onChange={(e) =>
                      setModels({ ...models, [provider]: e.target.value })
                    }
                  />
                  <select
                    aria-label="Access"
                    value={write ? "write" : "read"}
                    onChange={(e) => setWrite(e.target.value === "write")}
                  >
                    <option value="read">Read only</option>
                    {provider === "codex" && (
                      <option value="write">New worktree</option>
                    )}
                  </select>
                </div>
                <small className="project">
                  {project}
                  {write ? " · From committed HEAD. No automatic merge." : ""}
                </small>
                <div className="between">
                  {anchor && !write ? (
                    <button
                      disabled={!question.trim()}
                      onClick={() => submit(true)}
                    >
                      <NotebookPen /> Save for later
                    </button>
                  ) : (
                    <small>Shift + Enter for a new line</small>
                  )}
                  <button
                    className="primary"
                    disabled={!question.trim()}
                    onClick={() => submit()}
                  >
                    {write ? "Start coding" : "Ask"} <ArrowUp />
                  </button>
                </div>
              </>
            )}
          </section>
        </div>
      )}
    </>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
