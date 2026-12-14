import { Effect, Cause, Exit } from "effect";
import { Atom, AtomRegistry } from "effect/reactivity";

import type { RequestData, Answer } from "../../domain/contract.ts";
import { addExample, type Example } from "../../domain/example.ts";
import { finishAnswer, setText } from "../../domain/markdown.ts";
import { activities, type Activity, promptFor } from "../../domain/prompt.ts";
import {
  insert,
  move,
  parents,
  runSettings,
  path,
  visible,
  type Direction,
  type Tree,
} from "../../domain/tree.ts";
import type { Playground, Rewrite } from "../../domain/workspace.ts";
import {
  layoutAtom,
  type Layout,
  activeAtom,
  composerAtom,
  draftAtom,
  editingAtom,
  focusAtom,
  keyboardAtom,
  modelAtom,
  modelsAtom,
  providerAtom,
  selectedAtom,
  treeAtom,
  writeAtom,
} from "./atoms.ts";
import { settle, type Provider, type Session } from "./session.ts";

// What the store needs from its host. The browser adapter lives in web/ports.ts.
export type Ports = {
  ask?(runId: string, request?: RequestData): Effect.Effect<Answer, Error>;
  stop(runId: string): Effect.Effect<void, Error>;
  confirm(message: string): boolean;
  alert(message: string): void;
  // Bring a block into view after the next paint.
  reveal(id: string): void;
  scrollTop(): number;
  scrollTo(top: number): void;
};

export type Actions = {
  zoom(id: string): void;
  archive(id: string): void;
  openExample(example: Example): void;
  setLayout(layout: Layout): void;
  toggle(id: string): void;
  activate(id: string): void;
  // Activate and bring into view.
  cursor(id: string): void;
  select(id: string): void;
  clearSelection(): void;
  // edit(id) starts editing, edit(id, text) commits.
  edit(id: string, text?: string): void;
  add(id: string, child: boolean, quote?: string): void;
  move(id: string, dir: Direction): void;
  remove(id: string): void;
  ask(id: string, quote?: string, playground?: Playground): void;
  rewrite(
    id: string,
    mode: Rewrite["mode"],
    quote?: string,
    offset?: number
  ): void;
  restore(id: string): void;
  omitSnapshot(): void;
  explore(id: string, activity: Activity, quote?: string): void;
  submit(activity?: Activity): void;
  cancel(): void;
  stop(id: string): void;
  retry(id: string): void;
  newRoot(): void;
  combine(): void;
  setProvider(p: Provider): void;
  setModel(m: string): void;
  setWrite(w: boolean): void;
  setDraft(text: string): void;
  // Adopt a tree from another device.
  replaceTree(tree: Tree): void;
};
export type Store = {
  project: string;
  registry: AtomRegistry.AtomRegistry;
  actions: Actions;
};

export function createStore(
  project: string,
  session: Session,
  ports: Ports
): Store {
  const registry = AtomRegistry.make({
    initialValues: [
      [treeAtom, session.tree],
      [focusAtom, session.focus],
      [activeAtom, session.active],
      [providerAtom, session.provider],
      [modelsAtom, session.models],
    ],
  });

  const scrolled: Record<string, number> = {};
  const tree = () => registry.get(treeAtom);
  const focus = () => registry.get(focusAtom);

  function change(fn: (t: Tree) => void) {
    const t = structuredClone(tree());
    fn(t);
    registry.set(treeAtom, t);
  }
  function activate(id: string) {
    registry.set(activeAtom, id);
    registry.set(keyboardAtom, false);
  }
  function cursor(id: string) {
    activate(id);
    ports.reveal(id);
  }
  function closeComposer() {
    registry.set(composerAtom, null);
    registry.set(draftAtom, "");
    registry.set(writeAtom, false);
  }
  // Close the editor or composer of a block that is gone, leaving others open.
  // New and combine composers stand alone; only a follow-up hangs from its target.
  function release(gone: (id: string) => boolean) {
    const editing = registry.get(editingAtom);
    if (editing && gone(editing)) registry.set(editingAtom, null);
    const composer = registry.get(composerAtom);
    if (composer?.mode === "ask" && gone(composer.target)) closeComposer();
  }
  function cancel() {
    const editing = registry.get(editingAtom);
    const b = editing ? tree().blocks[editing] : undefined;
    if (editing && !b?.text && !b?.children.length) actions.remove(editing);
    registry.set(editingAtom, null);
    closeComposer();
  }
  function zoom(id: string) {
    if (!tree().blocks[id]) return;
    scrolled[focus()] = ports.scrollTop();
    cancel();
    registry.set(focusAtom, id);
    activate(id);
    ports.scrollTo(scrolled[id] || 0);
  }
  function observe(id: string, runId: string, request?: RequestData) {
    if (!ports.ask) return;
    // Store lifetime, independent of the currently mounted notebook or paragraph.
    Effect.runCallback(ports.ask(runId, request), {
      onExit(exit) {
        if (tree().blocks[id]?.runId !== runId) return;
        change((t) => {
          const q = t.blocks[id];
          delete q.runId;
          if (Exit.isFailure(exit)) {
            const cause = Cause.squash(exit.cause);
            q.state = "error";
            q.error = cause instanceof Error ? cause.message : String(cause);
            if (!q.rewrite && q.settings?.write && q.error === "Stopped.")
              q.error += " Check ~/.folio/worktrees for partial edits.";
            return;
          }
          q.state = undefined;
          if (!q.rewrite) q.worktree = exit.value.worktree;
          finishAnswer(t, id, exit.value.text);
        });
      },
    });
  }
  function launch(id: string) {
    const q = tree().blocks[id];
    if (!q || q.state === "running") return;
    const settings = runSettings(q) || {
      provider: registry.get(providerAtom),
      model: registry.get(modelAtom),
      write: false,
    };
    const prompt = ports.ask ? promptFor(tree(), id) : "";
    const runId = crypto.randomUUID();
    change((t) =>
      Object.assign(t.blocks[id], {
        state: "running",
        runId,
        error: undefined,
        ...(q.rewrite ? {} : { settings, collapsed: false }),
      })
    );
    observe(id, runId, { ...settings, prompt });
  }
  for (const b of Object.values(session.tree.blocks)) {
    if (b.runId && b.state === "running") observe(b.id, b.runId);
  }

  const actions: Actions = {
    zoom,
    archive(id) {
      if (!tree().roots.includes(id)) return;
      const current = path(tree(), focus())[0] === id;
      change((t) => {
        t.blocks[id].archived = !t.blocks[id].archived;
      });
      if (current && tree().blocks[id].archived) {
        const next = tree().roots.find((k) => !tree().blocks[k].archived);
        if (next) zoom(next);
      }
    },
    openExample(example) {
      let id = tree().roots.find(
        (k) => tree().blocks[k].example === example.title
      );
      if (!id)
        change((t) => {
          id = addExample(t, example);
        });
      zoom(id!);
    },
    setLayout(layout) {
      registry.set(layoutAtom, layout);
      if (layout === "Focus") {
        const active = registry.get(activeAtom);
        const branch = path(tree(), active)
          .slice(path(tree(), focus()).length)
          .reverse()
          .find((k) => tree().blocks[k].kind === "question");
        if (branch) zoom(branch);
      }
    },
    activate,
    cursor,
    cancel,
    setDraft: (text) => registry.set(draftAtom, text),
    setWrite: (w) => registry.set(writeAtom, w),
    setProvider(p) {
      registry.set(providerAtom, p);
      registry.set(writeAtom, false);
    },
    setModel(m) {
      registry.update(modelsAtom, (models) => ({
        ...models,
        [registry.get(providerAtom)]: m,
      }));
    },
    toggle(id) {
      if (id === focus() && !tree().blocks[id]?.summary) return;
      if (path(tree(), registry.get(activeAtom)).includes(id)) activate(id);
      change((t) => {
        t.blocks[id].collapsed = !t.blocks[id].collapsed;
      });
    },
    select(id) {
      registry.update(selectedAtom, (ids) =>
        ids.includes(id) ? ids.filter((k) => k !== id) : [...ids, id]
      );
    },
    clearSelection: () => registry.set(selectedAtom, []),
    edit(id, text) {
      if (text === undefined) {
        activate(id);
        registry.set(editingAtom, id);
        return;
      }
      if (tree().blocks[id])
        change((t) => {
          const b = t.blocks[id];
          if (b.kind === "root" && (b.settings || b.title)) {
            if (text.trim()) b.title = text.trim().replace(/\s+/g, " ");
            return;
          }
          delete b.previous;
          delete b.summary;
          if (text.trim()) setText(b, text.trim());
        });
      registry.set(editingAtom, null);
    },
    add(id, child, quote) {
      const p = child || id === focus() ? id : parents(tree()).get(id)!;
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
      registry.set(editingAtom, k);
    },
    move(id, dir) {
      change((t) => move(t, focus(), id, dir));
      cursor(id);
    },
    remove(id) {
      const t = tree();
      const p = parents(t).get(id);
      if (!p || id === focus()) return;
      const removed = visible(t, id, true);
      if (removed.some((k) => t.blocks[k]?.state === "running")) {
        ports.alert("Stop running requests in this branch before deleting it.");
        return;
      }
      if (
        t.blocks[id].text &&
        !ports.confirm("Delete this block and its descendants?")
      )
        return;
      change((next) => {
        next.blocks[p].children = next.blocks[p].children.filter(
          (k) => k !== id
        );
        for (const k of removed) delete next.blocks[k];
        for (const b of Object.values(next.blocks))
          if (b.sources)
            b.sources = b.sources.filter((k) => !removed.includes(k));
      });
      registry.update(selectedAtom, (ids) =>
        ids.filter((k) => !removed.includes(k))
      );
      activate(p);
      release((k) => removed.includes(k));
    },
    restore(id) {
      const b = tree().blocks[id];
      if (!b || b.state === "running") return;
      change((t) => {
        const current = t.blocks[id];
        if (current.rewrite) {
          delete current.rewrite;
          delete current.error;
          delete current.state;
        } else if (current.summary) {
          delete current.summary;
          current.collapsed = false;
        } else if (current.previous) {
          current.text = current.previous.text;
          current.heading = current.previous.heading;
          delete current.previous;
        }
      });
    },
    rewrite(id, mode, quote, offset) {
      const b = tree().blocks[id];
      if (!b?.text || b.state) return;
      const start = quote ? (offset ?? b.text.indexOf(quote)) : 0;
      const end = start + (quote ?? b.text).length;
      if (
        quote &&
        (start < 0 ||
          b.text.slice(start, end) !== quote ||
          (offset === undefined && b.text.lastIndexOf(quote) !== start))
      ) {
        ports.alert(
          "Select a continuous stretch of plain text or rewrite the whole block."
        );
        return;
      }
      if (
        registry.get(draftAtom).trim() &&
        !ports.confirm("Discard your draft and edit this block?")
      )
        return;
      Atom.batch(() => {
        cancel();
        activate(id);
        registry.set(composerAtom, {
          mode: "ask",
          target: id,
          quote,
          rewrite: {
            mode,
            start,
            end,
            source: b.text,
            passage: !!quote,
            instruction: "",
            provider: registry.get(providerAtom),
            model: registry.get(modelAtom),
          },
        });
        if (mode === "summarize") {
          actions.setDraft("Summarize");
          actions.submit();
        }
      });
    },
    omitSnapshot() {
      registry.update(composerAtom, (c) =>
        c?.playground
          ? { ...c, playground: { ...c.playground, values: [] } }
          : c
      );
    },
    ask(id, quote, playground) {
      if (!tree().blocks[id]) return;
      if (
        playground &&
        registry.get(draftAtom).trim() &&
        !ports.confirm("Discard your draft and ask about this playground?")
      )
        return;
      cancel();
      activate(id);
      change((t) => {
        t.blocks[id].collapsed = false;
      });
      registry.set(composerAtom, {
        mode: "ask",
        target: id,
        quote,
        playground,
      });
    },
    newRoot() {
      cancel();
      registry.set(composerAtom, { mode: "new", target: focus() });
    },
    combine() {
      if (!registry.get(selectedAtom).length) return;
      cancel();
      registry.set(
        draftAtom,
        "Bring these ideas together. Where do they agree, and what should I explore next?"
      );
      registry.set(composerAtom, { mode: "combine", target: focus() });
    },
    explore(id, activity, quote) {
      if (!tree().blocks[id] || registry.get(editingAtom) === id) return;
      if (
        registry.get(draftAtom).trim() &&
        !ports.confirm("Discard your draft and start this request?")
      )
        return;
      Atom.batch(() => {
        actions.ask(id, quote);
        actions.setDraft(activities[activity].title);
        actions.submit(activity);
      });
    },
    submit: (activity) =>
      Atom.batch(() => {
        // Read everything first: zoom and cancel below reset the composer.
        const composer = registry.get(composerAtom);
        const draft = registry.get(draftAtom).trim();
        if (!composer || !draft) return;
        const selected = registry.get(selectedAtom);
        // The selection can be cleared while the combine composer is open.
        if (composer.mode === "combine" && !selected.length) return;
        const settings = {
          provider: registry.get(providerAtom),
          model: registry.get(modelAtom).trim(),
          write: registry.get(writeAtom),
        };
        if (composer.rewrite) {
          const id = composer.target;
          const b = tree().blocks[id];
          if (!b || b.state || b.text !== composer.rewrite.source) {
            ports.alert("The block changed or is busy. Select it again.");
            return;
          }
          const rewrite = {
            ...composer.rewrite,
            instruction: draft,
            provider: settings.provider,
            model: settings.model,
          };
          change((t) => {
            t.blocks[id].rewrite = rewrite;
          });
          cancel();
          launch(id);
          return;
        }
        const parent = composer.mode === "ask" ? composer.target : undefined;
        const k = crypto.randomUUID();
        change((t) => {
          const q = insert(t, parent ? "question" : "root", draft, parent, k);
          if (parent) {
            const list = t.blocks[parent].children;
            list.pop();
            list.unshift(k);
          }
          q.settings = settings;
          if (activity) q.activity = activity;
          q.quote = composer.quote;
          if (composer.playground) q.playground = composer.playground;
          if (composer.mode === "combine") q.sources = selected;
        });
        if (!parent) {
          zoom(k);
          registry.set(selectedAtom, []);
        } else {
          cancel();
          if (registry.get(layoutAtom) === "Focus") zoom(k);
          else cursor(k);
        }
        launch(k);
      }),
    retry: launch,
    stop(id) {
      const runId = tree().blocks[id]?.runId;
      if (runId)
        Effect.runFork(
          ports
            .stop(runId)
            .pipe(
              Effect.catch((e) => Effect.sync(() => ports.alert(e.message)))
            )
        );
    },
    replaceTree(next) {
      const has = (id: string) => !!next.blocks[id];
      const view = settle(next, focus(), registry.get(activeAtom));
      release((id) => !has(id));
      registry.update(selectedAtom, (ids) =>
        ids.every(has) ? ids : ids.filter(has)
      );
      // Blocks another device is still running stay running: they are not ours to fail.
      Atom.batch(() => {
        registry.set(treeAtom, next);
        registry.set(focusAtom, view.focus);
        registry.set(activeAtom, view.active);
      });
    },
  };
  return { project, registry, actions };
}
