import React, { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { Schema } from "effect";
import { Ask } from "./contract.ts";
import { initialTree, restorePresentation, repairTables } from "./initial.ts";
import {
  insert,
  importAnswer,
  move,
  path,
  parents,
  promptFor,
  formatPrompt,
  visible,
  type Tree,
  type Composer,
  type ViewProps,
} from "./tree.ts";
import Outline from "./Outline.tsx";
import "./style.css";

const project: string = (await (await fetch("/project")).json()).project;
const key = "folio:v3:" + project;
const old = JSON.parse(localStorage.getItem("folio:v1:" + project) || "null");
const current = localStorage.getItem(key);
const saved = JSON.parse(
  current || localStorage.getItem("folio:v2:" + project) || "null",
);
const initial: Tree = saved?.tree || initialTree(old?.pages);
if (saved?.tree && !saved.repaired) {
  const moved = current
    ? repairTables(initial)
    : restorePresentation(initial, old?.pages);
  saved.focus = moved.get(saved.focus) ?? saved.focus;
  saved.active = moved.get(saved.active) ?? saved.active;
}
for (const b of Object.values(initial.blocks)) {
  if (b.state === "running") {
    b.state = "error";
    b.error =
      "Interrupted by reload. Check for partial changes before retrying.";
  }
}
const jobs = new Map<string, AbortController>();
function App() {
  const [tree, setTree] = useState(initial);
  const live = useRef(tree);
  const [focus, setFocus] = useState<string>(
    saved?.focus || (initial.blocks[old?.id] ? old.id : initial.roots[0]),
  );
  const [active, activate] = useState<string>(
    saved?.active || initial.blocks[focus]?.children[0] || focus,
  );
  const [editing, startEdit] = useState<string | null>(null);
  const [composer, compose] = useState<Composer | null>(null);
  const [draft, setDraft] = useState("");
  const [selected, pick] = useState<string[]>([]);
  const [provider, setProvider] = useState<"codex" | "go">(
    saved?.provider || old?.provider || "codex",
  );
  const [models, setModels] = useState<Record<string, string>>(
    saved?.models ||
      old?.models || { codex: "gpt-6.3-astra", go: "muse-ember-1.1-free" },
  );
  const [write, setWrite] = useState(false);
  const [warning, warn] = useState(false);
  const model = models[provider];
  const { blocks } = tree;
  const scrolled = useRef<Record<string, number>>({});
  useEffect(() => {
    try {
      localStorage.setItem(
        key,
        JSON.stringify({
          tree,
          focus,
          active,
          provider,
          models,
          repaired: true,
        }),
      );
    } catch {
      warn(true);
    }
  }, [tree, focus, active, provider, models]);
  function change(fn: (t: Tree) => void) {
    const t = structuredClone(live.current);
    fn(t);
    live.current = t;
    setTree(t);
  }
  function cursor(id: string) {
    activate(id);
    requestAnimationFrame(() =>
      document
        .querySelector<HTMLElement>('[data-block="' + CSS.escape(id) + '"]')
        ?.scrollIntoView({ block: "nearest" }),
    );
  }
  function cancel() {
    if (
      editing &&
      !live.current.blocks[editing]?.text &&
      !live.current.blocks[editing]?.children.length
    )
      actions.remove(editing);
    startEdit(null);
    compose(null);
    setDraft("");
    setWrite(false);
  }
  function zoom(id: string) {
    if (!live.current.blocks[id]) return;
    scrolled.current[focus] = document.querySelector("main")?.scrollTop || 0;
    cancel();
    setFocus(id);
    activate(id);
    requestAnimationFrame(() =>
      document.querySelector("main")?.scrollTo(0, scrolled.current[id] || 0),
    );
  }
  function launch(id: string) {
    if (jobs.has(id)) return;
    const b = live.current.blocks[id];
    const settings = b.settings || { provider, model, write: false };
    const prompt = promptFor(live.current, id);
    const controller = new AbortController();
    jobs.set(id, controller);
    change((t) =>
      Object.assign(t.blocks[id], {
        state: "running",
        error: undefined,
        settings,
        collapsed: false,
      }),
    );
    void (async () => {
      try {
        const res = await fetch("/ask", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: controller.signal,
          body: JSON.stringify({ ...settings, prompt }),
        });
        const data = await res.json();
        if (!res.ok)
          throw Error(Schema.decodeUnknownSync(Ask.failure)(data).error);
        const answer = Schema.decodeUnknownSync(Ask.output)(data);
        change((t) => {
          const q = t.blocks[id];
          if (!q) return;
          q.state = undefined;
          q.worktree = answer.worktree;
          importAnswer(t, id, answer.text);
        });
      } catch (e) {
        const error = controller.signal.aborted
          ? settings.write
            ? "Stopped. Check ~/.folio/worktrees for partial edits."
            : "Stopped."
          : e instanceof Error
            ? e.message
            : String(e);
        change((t) => {
          if (t.blocks[id])
            Object.assign(t.blocks[id], { state: "error", error });
        });
      } finally {
        jobs.delete(id);
      }
    })();
  }
  const actions: ViewProps["actions"] = {
    zoom,
    activate,
    cancel,
    setDraft,
    setWrite,
    setProvider(p) {
      setProvider(p);
      setWrite(false);
    },
    setModel(m) {
      setModels({ ...models, [provider]: m });
    },
    toggle(id) {
      if (id === focus) return;
      if (path(tree, active).includes(id)) activate(id);
      change((t) => {
        t.blocks[id].collapsed = !t.blocks[id].collapsed;
      });
    },
    select(id) {
      pick((ids) =>
        ids.includes(id) ? ids.filter((k) => k !== id) : [...ids, id],
      );
    },
    edit(id, text) {
      if (text === undefined) {
        activate(id);
        startEdit(id);
        return;
      }
      if (live.current.blocks[id])
        change((t) => {
          const b = t.blocks[id];
          const heading = /^(#{1,6})\s+(.+)/s.exec(text.trim());
          if (heading) {
            b.heading = heading[1].length;
            b.text = heading[2];
          } else if (text.trim()) {
            b.text = text.trim();
            delete b.heading;
          }
        });
      startEdit(null);
    },
    add(id, child, quote) {
      const p = child || id === focus ? id : parents(live.current).get(id)!;
      const k = crypto.randomUUID();
      change((t) => {
        const parent = t.blocks[p];
        parent.collapsed = false;
        const note = insert(t, "note", "", p, k);
        if (quote) {
          note.quote = quote;
          parent.children.pop();
          parent.children.unshift(k);
        }
        if (p !== id) {
          parent.children.pop();
          parent.children.splice(parent.children.indexOf(id) + 1, 0, k);
        }
      });
      cursor(k);
      startEdit(k);
    },
    move(id, dir) {
      change((t) => move(t, focus, id, dir));
      cursor(id);
    },
    remove(id) {
      const t = live.current;
      const p = parents(t).get(id);
      if (!p || id === focus) return;
      const removed = visible(t, id, true);
      if (removed.some((k) => jobs.has(k))) {
        alert("Stop running requests in this branch before deleting it.");
        return;
      }
      if (
        t.blocks[id].text &&
        !confirm("Delete this block and its descendants?")
      )
        return;
      change((next) => {
        next.blocks[p].children = next.blocks[p].children.filter(
          (k) => k !== id,
        );
        for (const k of removed) delete next.blocks[k];
        for (const b of Object.values(next.blocks))
          if (b.sources)
            b.sources = b.sources.filter((k) => !removed.includes(k));
      });
      pick((ids) => ids.filter((k) => !removed.includes(k)));
      activate(p);
      startEdit(null);
    },
    ask(id, quote) {
      cancel();
      activate(id);
      change((t) => {
        t.blocks[id].collapsed = false;
      });
      compose({ mode: "ask", target: id, quote });
    },
    newRoot() {
      cancel();
      compose({ mode: "new", target: focus });
    },
    combine() {
      if (!selected.length) return;
      cancel();
      setDraft(
        "Bring these ideas together. Where do they agree, and what should I explore next?",
      );
      compose({ mode: "combine", target: focus });
    },
    submit() {
      if (!composer || !draft.trim()) return;
      const parent = composer.mode === "ask" ? composer.target : undefined;
      const k = crypto.randomUUID();
      change((t) => {
        const q = insert(
          t,
          parent ? "question" : "root",
          draft.trim(),
          parent,
          k,
        );
        if (parent) {
          const list = t.blocks[parent].children;
          list.pop();
          list.unshift(k);
        }
        q.settings = { provider, model: model.trim(), write };
        q.quote = composer.quote;
        if (composer.mode === "combine") q.sources = selected;
      });
      if (!parent) {
        zoom(k);
        pick([]);
      } else {
        cancel();
        cursor(k);
      }
      launch(k);
    },
    retry: launch,
    stop(id) {
      jobs.get(id)?.abort();
    },
  };
  useEffect(() => {
    function keys(e: KeyboardEvent) {
      if (e.defaultPrevented || e.isComposing) return;
      const mod = e.metaKey || e.ctrlKey;
      if (e.key === "Escape") {
        if (composer || editing) cancel();
        else if (selected.length) pick([]);
        else {
          const p = parents(tree).get(focus);
          if (p) zoom(p);
        }
        return;
      }
      if (
        editing ||
        composer ||
        (e.target as HTMLElement)?.closest(
          "textarea,input,select,[contenteditable=true]",
        )
      )
        return;
      if (mod && e.key !== "Enter" && e.key !== " ") return;
      const list = visible(tree, focus),
        i = list.indexOf(active),
        b = blocks[active];
      if (!b) return;
      switch (e.key) {
        case "ArrowUp":
        case "ArrowDown": {
          const up = e.key === "ArrowUp";
          if (e.altKey) actions.move(active, up ? "up" : "down");
          else cursor(list[i + (up ? -1 : 1)] || active);
          break;
        }
        case "ArrowLeft":
          if (active !== focus && b.children.length && !b.collapsed)
            actions.toggle(active);
          else if (active !== focus) cursor(parents(tree).get(active)!);
          else {
            const p = parents(tree).get(active);
            if (p) zoom(p);
          }
          break;
        case "ArrowRight":
          if (b.collapsed && active !== focus) actions.toggle(active);
          else if (b.children.length) cursor(b.children[0]);
          break;
        case "Enter":
          if (mod && !e.shiftKey) zoom(active);
          else actions.add(active, e.shiftKey);
          break;
        case "Tab":
          actions.move(active, e.shiftKey ? "out" : "in");
          break;
        case " ":
          if (mod || e.shiftKey) actions.select(active);
          else actions.toggle(active);
          break;
        case "a":
          actions.ask(active);
          break;
        case "e":
          actions.edit(active);
          break;
        case "Delete":
        case "Backspace":
          actions.remove(active);
          break;
        default:
          return;
      }
      e.preventDefault();
    }
    window.addEventListener("keydown", keys);
    return () => window.removeEventListener("keydown", keys);
  });
  return (
    <>
      {warning && <strong>Storage full. Changes may be lost on reload.</strong>}
      <Outline
        {...tree}
        {...{
          focus,
          selected,
          active,
          project,
          provider,
          model,
          write,
          editing,
          composer,
          draft,
          previewPrompt: () =>
            formatPrompt(
              tree,
              draft.trim(),
              composer?.quote,
              composer?.mode === "ask"
                ? [composer.target]
                : composer?.mode === "combine"
                  ? selected
                  : [],
            ),
          actions,
        }}
      />
    </>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
