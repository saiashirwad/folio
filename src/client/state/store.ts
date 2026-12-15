import { Effect } from "effect";

import { equal, type Change } from "../../domain/changes.ts";
import { addExample, type Example } from "../../domain/example.ts";
import { revise, versions } from "../../domain/history.ts";
import {
  applyDelta,
  Conflict,
  stage,
  indexTree,
  neighbor,
  visibleCursor,
} from "../../domain/indexed.ts";
import { blockText, editorText } from "../../domain/markdown.ts";
import { defaults, type Preferences } from "../../domain/preferences.ts";
import { activities, type Activity } from "../../domain/prompt.ts";
import {
  runSettings,
  visible,
  type Block,
  type Direction,
  type Tree,
} from "../../domain/tree.ts";
import type { Playground, Rewrite } from "../../domain/workspace.ts";
import {
  edit,
  merge,
  move,
  toChange,
  trail,
  type Draft,
  type Edited,
  type Live,
} from "./edit.ts";
import {
  composedQuestion,
  modelOf,
  type Composer,
  type Layout,
  type State,
  type View,
} from "./model.ts";
import { settle, type Provider, type Session } from "./session.ts";

// What the store needs from its host. The browser adapter lives in web/ports.ts.
export type Ports = {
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
  step(up: boolean, draft?: string): void;
  toggle(id: string): void;
  activate(id: string): void;
  // Activate and bring into view.
  cursor(id: string): void;
  // Whether the keyboard placed the cursor.
  keyboard(on: boolean): void;
  select(id: string): void;
  clearSelection(): void;
  // edit(id) starts editing, edit(id, text) commits.
  edit(id: string, text?: string): void | false;
  replaceSelection(ids: readonly string[]): void;
  editMany(edits: readonly { id: string; text: string }[]): void;
  add(id: string, placement: "first" | "append" | "sibling"): void;
  move(id: string, dir: Direction): void;
  remove(id: string): void;
  removeBlocks(ids: readonly string[]): void;
  undo(): void;
  redo(): void;
  ask(id: string, quote?: string, playground?: Playground): void;
  rewrite(
    id: string,
    mode: Rewrite["mode"],
    quote?: string,
    offset?: number,
    rows?: readonly string[]
  ): void;
  restore(id: string): void;
  restoreRevision(id: string, index: number): void;
  omitSnapshot(): void;
  explore(id: string, activity: Activity, quote?: string): void;
  submit(activity?: Activity, quoteOnly?: boolean): void;
  cancel(): void;
  stop(id: string): void;
  retry(id: string): void;
  newRoot(): void;
  combine(): void;
  setProvider(p: Provider): void;
  setModel(m: string): void;
  setWrite(w: boolean): void;
  setDraft(text: string): void;
  // Adopt a tree from another device. `touched` names every block added,
  // replaced or removed since the last call, so only those are read. Without it
  // the whole tree is copied and indexed.
  replaceTree(tree: Tree, touched?: ReadonlySet<string>): void;
};
export type Store = {
  project: string;
  actions: Actions;
  // The same snapshot until something changes.
  get(): State;
  // The same snapshot until the tree or what the reader shows changes.
  view(): View;
  // Called once after each action that changed the state.
  subscribe(listener: () => void): () => void;
  subscribeCursor(id: string, listener: () => void): () => void;
  // Called once after each action that edited the tree, with all its edits.
  // A tree adopted through replaceTree is not a change.
  changes(sink: (change: Change) => void): () => void;
};

type Fields = Omit<State, keyof Tree | "parent" | "runningIds" | "revision">;
const inView = new Set<keyof Fields>([
  "layout",
  "focus",
  "active",
  "keyboard",
  "selected",
  "editing",
  "composer",
]);

export function createStore(
  project: string,
  session: Session,
  ports: Ports,
  preferences: Preferences = defaults
): Store {
  // The store's own dictionary: edits replace blocks in it without copying the rest.
  const tree: Live = {
    roots: [...session.tree.roots],
    blocks: { ...session.tree.blocks },
  };
  const index = indexTree(tree);
  const fields: Fields = {
    layout: preferences.layout,
    focus: session.focus,
    active: visibleCursor(
      index,
      session.focus,
      session.active,
      preferences.layout === "Focus"
    ),
    keyboard: false,
    selected: [],
    editing: null,
    composer: null,
    draft: "",
    write: false,
    provider: session.provider,
    models: session.models,
  };

  let view: View | undefined;
  let state: State | undefined;
  let revision = 0;
  let depth = 0;
  let dirty = false;
  let edited: Edited | undefined;
  // Entries are the actual published changes. Replaying always publishes
  // a fresh change, including any summaries invalidated by that replay.
  const past: Edited[] = [];
  const future: Edited[] = [];
  const record = new Set<keyof Actions>([
    "edit",
    "editMany",
    "step",
    "add",
    "move",
    "toggle",
    "remove",
    "removeBlocks",
    "restore",
    "restoreRevision",
  ]);
  // The textarea keeps its own draft while sync may replace the block.
  let openedText: string | undefined;
  // Keep the original rows until the inline editor commits or cancels.
  let replacing: Block[] | undefined;
  const listeners = new Set<() => void>();
  // A cursor move changes at most two mounted rows.
  const cursors = new Map<string, () => void>();
  let active = fields.active;
  let keyboard = fields.keyboard;
  const sinks = new Set<(change: Change) => void>();
  function touched(reader: boolean) {
    dirty = true;
    state = undefined;
    if (reader) view = undefined;
  }
  function set(patch: Partial<Fields>) {
    for (const key of Object.keys(patch) as (keyof Fields)[]) {
      if (fields[key] === patch[key]) continue;
      if (key === "editing") {
        replacing = undefined;
        const block = patch.editing && tree.blocks[patch.editing];
        openedText = block ? editorText(block) : undefined;
      }
      Object.assign(fields, { [key]: patch[key] });
      touched(inView.has(key));
    }
  }
  // One action notifies once, however many fields and blocks it touches.
  function batch<Args extends unknown[]>(
    name: keyof Actions,
    fn: (...args: Args) => void
  ) {
    return (...args: Args) => {
      depth++;
      try {
        return fn(...args);
      } finally {
        if (--depth === 0) flush(name);
      }
    };
  }
  function flush(name: keyof Actions) {
    const entry = edited;
    edited = undefined;
    const sent = entry && toChange(entry);
    if (entry && sent) {
      entry.blocks = entry.blocks.filter(([a, b]) => !equal(a, b));
      if (name === "undo") future.push(entry);
      else if (name === "redo") past.push(entry);
      else if (
        !sent.roots &&
        !sent.blocks.some(
          ([a, b]) => a?.state === "running" || b?.state === "running"
        )
      ) {
        // Enter saves a placeholder before its first draft. Undo the two
        // together. Cancelling that placeholder should leave no ghost row.
        const previous = past.at(-1);
        const fresh = previous?.blocks.find(
          ([a, b]) => !a && b?.kind === "note" && !b.text
        )?.[1];
        if (
          previous &&
          fresh &&
          entry.blocks.some(([a]) => equal(a, fresh)) &&
          entry.blocks.every(
            ([a]) => a && previous.blocks.some(([, b]) => equal(a, b))
          )
        ) {
          past.pop();
          const combined = merge(previous, entry);
          combined.blocks = combined.blocks.filter(([a, b]) => !equal(a, b));
          if (combined.blocks.length) past.push(combined);
          future.length = 0;
        } else if (record.has(name)) {
          future.length = 0;
          past.push(entry);
          if (past.length > 100) past.shift();
        }
      }
      for (const sink of sinks) sink(sent);
    }
    if (!dirty) return;
    dirty = false;
    if (active !== fields.active || keyboard !== fields.keyboard) {
      const previous = active;
      active = fields.active;
      keyboard = fields.keyboard;
      if (previous !== active) cursors.get(previous)?.();
      cursors.get(active)?.();
    }
    for (const listener of listeners) listener();
  }
  function change(fn: (t: Draft) => void) {
    const next = edit(tree, index, fn);
    if (!next) return;
    edited = merge(edited, next);
    revision++;
    touched(true);
    return next;
  }
  const path = (id: string) => trail(index.parent, id);

  function activate(id: string) {
    set({ active: id, keyboard: false });
  }
  function cursor(id: string) {
    activate(id);
    ports.reveal(id);
  }
  function closeComposer() {
    set({ composer: null, draft: "", write: false });
  }
  // Close the editor or composer of a block that is gone, leaving others open.
  // New and combine composers stand alone; only a follow-up hangs from its target.
  function release(gone: (id: string) => boolean) {
    if (fields.editing && gone(fields.editing)) set({ editing: null });
    const { composer } = fields;
    if (composer?.mode === "ask" && gone(composer.target)) closeComposer();
  }
  function cancel() {
    const { editing } = fields;
    const b = editing ? tree.blocks[editing] : undefined;
    if (
      editing &&
      !replacing &&
      !b?.text &&
      !b?.children.length &&
      !b?.history?.length
    )
      actions.remove(editing);
    set({ editing: null });
    closeComposer();
  }
  const scrolled: Record<string, number> = {};
  function zoom(id: string) {
    if (!tree.blocks[id]) return;
    scrolled[fields.focus] = ports.scrollTop();
    cancel();
    set({ focus: id });
    activate(id);
    ports.scrollTo(scrolled[id] || 0);
  }
  function launch(id: string) {
    const q = tree.blocks[id];
    if (!q || q.state === "running") return;
    const settings = runSettings(q) || {
      provider: fields.provider,
      model: modelOf(fields),
      write: false,
    };
    // The host runs it once the new runId reaches it through sync.
    change((t) =>
      Object.assign(t.edit(id), {
        state: "running",
        runId: crypto.randomUUID(),
        error: undefined,
        ...(q.rewrite ? {} : { settings, collapsed: false }),
      })
    );
  }
  function replay(stack: Edited[]) {
    const entry = stack.at(-1);
    if (!entry) return;
    const staged = stage(index);
    try {
      for (const [before, after] of entry.blocks) {
        const id = (before ?? after)!.id;
        if (!equal(tree.blocks[id] ?? null, after)) throw new Conflict();
        if (before) staged.put(before);
        else staged.remove(id);
      }
      // A new citation or a missing source can invalidate a restore even
      // when every block in the original change still matches.
      staged.seal();
    } catch (error) {
      if (!(error instanceof Conflict)) throw error;
      stack.pop();
      ports.alert(
        "These blocks changed since this edit. Kept the newer changes."
      );
      return;
    }
    stack.pop();
    const { put, del } = staged.delta();
    const target = entry.blocks.find(([a, b]) => !a || !b) ?? entry.blocks[0];
    const removed = new Set(del);
    const destination =
      target[0]?.id ??
      path(target[1]!.id)
        .reverse()
        .find((id) => !removed.has(id)) ??
      fields.focus;
    change((t) => {
      for (const b of put) t.put(b);
      for (const id of del) t.remove(id);
    });
    const focus = tree.blocks[fields.focus]
      ? fields.focus
      : path(destination)[0];
    set({
      focus,
      editing: null,
      selected: fields.selected.filter((id) => !!tree.blocks[id]),
    });
    release((id) => !tree.blocks[id]);
    cursor(visibleCursor(index, focus, destination, fields.layout === "Focus"));
  }
  const raw: Actions = {
    zoom,
    archive(id) {
      if (!tree.roots.includes(id)) return;
      const current = path(fields.focus)[0] === id;
      change((t) => {
        const b = t.edit(id);
        b.archived = !b.archived;
      });
      if (current && tree.blocks[id].archived) {
        const next = tree.roots.find((k) => !tree.blocks[k].archived);
        if (next) zoom(next);
      }
    },
    openExample(example) {
      let id = tree.roots.find((k) => tree.blocks[k].example === example.title);
      if (!id) {
        // Imported apart, so the importer only ever walks the new session.
        const imported: Tree = { blocks: {}, roots: [] };
        const root = addExample(imported, example);
        change((t) => {
          for (const b of Object.values(imported.blocks)) t.put(b);
          t.roots().unshift(root);
        });
        id = root;
      }
      zoom(id);
    },
    setLayout(layout) {
      set({ layout });
      if (layout === "Focus") {
        const branch = path(fields.active)
          .slice(path(fields.focus).length)
          .reverse()
          .find((k) => tree.blocks[k].kind === "question");
        if (branch) zoom(branch);
      }
    },
    step(up, draft) {
      const editing = draft !== undefined ? fields.editing : null;
      const from = editing ?? fields.active;
      const target = neighbor(
        index,
        fields.focus,
        from,
        up,
        fields.layout === "Focus"
      );
      if (target === from) return;
      if (editing) {
        const b = tree.blocks[editing];
        if (
          !replacing &&
          !draft &&
          !b.text &&
          !b.children.length &&
          !b.history?.length &&
          b.kind === "note"
        )
          actions.remove(editing);
        else if (actions.edit(editing, draft) === false) return;
      }
      const next = tree.blocks[target]
        ? target
        : neighbor(index, fields.focus, from, up, fields.layout === "Focus");
      cursor(next);
      if (editing && tree.blocks[next].state !== "running") actions.edit(next);
      set({ keyboard: true });
    },
    activate,
    cursor,
    keyboard: (on) => set({ keyboard: on }),
    cancel,
    setDraft: (text) => set({ draft: text }),
    setWrite: (w) => set({ write: w }),
    setProvider: (p) => set({ provider: p, write: false }),
    setModel: (m) =>
      set({ models: { ...fields.models, [fields.provider]: m } }),
    toggle(id) {
      const b = tree.blocks[id];
      if (!b || (id === fields.focus && !b.summary)) return;
      // The mounted editor owns its draft. Do not unmount it behind a fold.
      if (
        !b.collapsed &&
        fields.editing &&
        fields.editing !== id &&
        path(fields.editing).includes(id)
      )
        return;
      if (path(fields.active).includes(id)) activate(id);
      change((t) => {
        t.edit(id).collapsed = !b.collapsed;
      });
    },
    select(id) {
      const ids = fields.selected;
      set({
        selected: ids.includes(id) ? ids.filter((k) => k !== id) : [...ids, id],
      });
    },
    clearSelection: () => set({ selected: [] }),
    replaceSelection(ids) {
      actions.edit(ids[0]);
      replacing = ids.map((id) => tree.blocks[id]);
    },
    edit(id, text) {
      if (text === undefined) {
        activate(id);
        set({ editing: id });
        return;
      }
      // Leaving an untouched editor must not write an old version over a
      // concurrent edit, even when the two devices never went offline.
      if (fields.editing === id && openedText === text) {
        set({ editing: null });
        return;
      }
      const range = replacing?.[0].id === id ? replacing : undefined;
      if (range?.some((b) => !equal(tree.blocks[b.id], b))) {
        ports.alert(
          "The selected blocks changed elsewhere. Your draft is still in the editor. Copy it before closing."
        );
        return false;
      }
      actions.editMany([{ id, text }]);
      if (range) {
        actions.removeBlocks(range.slice(1).map((b) => b.id));
        activate(id);
      }
    },
    editMany(edits) {
      // Do not partially replace a selection if a remote deletion got here first.
      if (edits.some(({ id }) => !Object.hasOwn(tree.blocks, id))) {
        ports.alert("The selection has changed. Select the text again.");
        return;
      }
      change((t) => {
        for (const { id, text } of edits) {
          // A click followed by blur leaves even legacy Markdown untouched.
          if (editorText(t.get(id)!) === text) continue;
          const b = t.edit(id);
          if (b.kind === "root" && (b.settings || b.title)) {
            const title = text.trim().replace(/\s+/g, " ");
            if (title)
              revise(b, {
                text: b.text,
                heading: b.heading,
                title,
                author: "human",
              });
          } else revise(b, { ...blockText(text), author: "human" });
        }
      });
      set({ editing: null });
    },
    add(id, placement) {
      if (!Object.hasOwn(tree.blocks, id)) return;
      const siblingParent = id === fields.focus ? id : index.parent.get(id);
      if (!siblingParent) return;
      const p = placement === "sibling" ? siblingParent : id;
      const k = crypto.randomUUID();
      change((t) => {
        const parent = t.edit(p);
        if (parent.collapsed) parent.collapsed = false;
        t.insert("note", "", p, k);
        // The zoom title has no sibling in this view. Enter there starts
        // the first row, while Continue writing always appends.
        if (placement !== "append") {
          parent.children.pop();
          parent.children.splice(
            p === id ? 0 : parent.children.indexOf(id) + 1,
            0,
            k
          );
        }
      });
      cursor(k);
      set({ editing: k });
    },
    move(id, dir) {
      change((t) => move(t, fields.focus, id, dir));
      cursor(id);
    },
    remove(id) {
      const p = index.parent.get(id);
      if (!p || path(fields.focus).includes(id)) return;
      const removed = visible(tree, id, true);
      if (removed.some((k) => tree.blocks[k]?.state === "running")) {
        ports.alert("Stop running requests in this branch before deleting it.");
        return;
      }
      actions.removeBlocks(removed);
    },
    removeBlocks(ids) {
      const gone = new Set(ids);
      if (!gone.size || path(fields.focus).some((id) => gone.has(id))) return;
      for (const id of gone) {
        if (!index.parent.has(id)) return;
        if (tree.blocks[id].state === "running") {
          ports.alert("Stop running requests before deleting them.");
          return;
        }
      }
      const parents = new Set<string>();
      for (const id of gone) {
        const parent = index.parent.get(id)!;
        if (!gone.has(parent)) parents.add(parent);
      }
      change((t) => {
        // Splice surviving descendants into the gap in reading order, even
        // when the selection includes both ancestors and descendants.
        for (const id of parents) {
          const parent = t.edit(id);
          const pending = parent.children.reverse();
          parent.children = [];
          while (pending.length) {
            const child = pending.pop()!;
            if (gone.has(child)) {
              const children = tree.blocks[child].children;
              for (let i = children.length - 1; i >= 0; i--)
                pending.push(children[i]);
            } else parent.children.push(child);
          }
        }
        for (const k of gone) {
          t.remove(k);
          for (const citing of index.citedBy.get(k) ?? []) {
            if (gone.has(citing)) continue;
            const b = t.edit(citing);
            b.sources = b.sources?.filter((source) => !gone.has(source));
          }
        }
      });
      if (fields.selected.some((k) => gone.has(k)))
        set({ selected: fields.selected.filter((k) => !gone.has(k)) });
      activate(parents.values().next().value ?? fields.focus);
      release((k) => gone.has(k));
    },
    undo: () => replay(past),
    redo: () => replay(future),
    restore(id) {
      const b = tree.blocks[id];
      if (!b || b.state === "running") return;
      change((t) => {
        const current = t.edit(id);
        if (current.rewrite) {
          delete current.rewrite;
          delete current.error;
          delete current.state;
        } else if (current.summary) {
          delete current.summary;
          current.collapsed = false;
        } else if (current.branchUndo) {
          const run = current.branchUndo;
          delete current.branchUndo;
          const ids = current.undoRows ?? visible(tree, id, true);
          delete current.undoRows;
          for (const key of ids) {
            const row = tree.blocks[key];
            if (
              row?.generation?.runId !== run ||
              row.state ||
              !row.history?.length
            )
              continue;
            revise(t.edit(key), row.history[0], true);
          }
        } else if (current.previous) {
          revise(current, versions(current)[0], true);
          delete current.previous;
        }
      });
    },
    restoreRevision(id, at) {
      const b = tree.blocks[id];
      const version = b?.history?.[at];
      if (!version || b.state === "running" || fields.editing === id) return;
      change((t) => {
        revise(t.edit(id), version, true);
      });
    },
    rewrite(id, mode, quote, offset, rows) {
      const b = tree.blocks[id];
      if (!b?.text || b.state) return;
      if (rows && (rows[0] !== id || rows.some((k) => !tree.blocks[k]))) {
        ports.alert("The selection changed. Select the blocks again.");
        return;
      }
      const passage = rows ? undefined : quote;
      const start = passage ? (offset ?? b.text.indexOf(passage)) : 0;
      const end = start + (passage ?? b.text).length;
      if (
        passage &&
        (start < 0 ||
          b.text.slice(start, end) !== passage ||
          (offset === undefined && b.text.lastIndexOf(passage) !== start))
      ) {
        ports.alert(
          "Select a continuous stretch of plain text or rewrite the whole block."
        );
        return;
      }
      if (
        fields.draft.trim() &&
        !ports.confirm("Discard your draft and edit this block?")
      )
        return;
      if (rows && mode === "summarize") {
        actions.ask(id, quote);
        actions.setDraft(
          "Summarize only the selected blocks in one to three sentences."
        );
        actions.submit(undefined, true);
        return;
      }
      cancel();
      activate(id);
      set({
        composer: {
          key: crypto.randomUUID(),
          mode: "ask",
          target: id,
          quote,
          rewrite: {
            mode,
            start,
            end,
            source: b.text,
            passage: !!passage,
            selection: rows?.map((key) => {
              const { text, heading } = tree.blocks[key];
              return { id: key, text, heading };
            }),
            branch:
              (mode === "rewrite" && !quote && b.children.length > 0) ||
              undefined,
            instruction: "",
            provider: fields.provider,
            model: modelOf(fields),
          },
        },
      });
      if (mode === "summarize") {
        actions.setDraft("Summarize");
        actions.submit();
      }
    },
    omitSnapshot() {
      const c = fields.composer;
      if (c?.playground)
        set({
          composer: { ...c, playground: { ...c.playground, values: [] } },
        });
    },
    ask(id, quote, playground) {
      if (!tree.blocks[id]) return;
      if (
        playground &&
        fields.draft.trim() &&
        !ports.confirm("Discard your draft and ask about this playground?")
      )
        return;
      cancel();
      activate(id);
      change((t) => {
        t.edit(id).collapsed = false;
      });
      set({
        composer: {
          key: crypto.randomUUID(),
          mode: "ask",
          target: id,
          quote,
          playground,
        },
      });
    },
    newRoot() {
      cancel();
      set({
        composer: {
          key: crypto.randomUUID(),
          mode: "new",
          target: fields.focus,
        },
      });
    },
    combine() {
      if (!fields.selected.length) return;
      cancel();
      set({
        draft:
          "Bring these ideas together. Where do they agree, and what should I explore next?",
        composer: {
          key: crypto.randomUUID(),
          mode: "combine",
          target: fields.focus,
        },
      });
    },
    explore(id, activity, quote) {
      if (!tree.blocks[id] || fields.editing === id) return;
      if (
        fields.draft.trim() &&
        !ports.confirm("Discard your draft and start this request?")
      )
        return;
      actions.ask(id, quote);
      actions.setDraft(activities[activity].title);
      actions.submit(activity);
    },
    submit(activity, quoteOnly) {
      // Read everything first: zoom and cancel below reset the composer.
      const { composer, selected } = fields;
      const draft = fields.draft.trim();
      if (!composer || !draft) return;
      // The selection can be cleared while the combine composer is open.
      if (composer.mode === "combine" && !selected.length) return;
      const settings = {
        provider: fields.provider,
        model: modelOf(fields).trim(),
        write: fields.write,
      };
      if (composer.rewrite) {
        const id = composer.target;
        const b = tree.blocks[id];
        if (
          !b ||
          b.state ||
          b.text !== composer.rewrite.source ||
          composer.rewrite.selection?.some((row) => {
            const current = tree.blocks[row.id];
            return (
              !current ||
              current.text !== row.text ||
              current.heading !== row.heading
            );
          })
        ) {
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
          t.edit(id).rewrite = rewrite;
        });
        cancel();
        launch(id);
        return;
      }
      const k = crypto.randomUUID();
      const { parent, question } = composedQuestion({
        composer,
        id: k,
        text: draft,
        settings,
        selected,
        activity,
      });
      if (quoteOnly) question.sources = [];
      change((t) => {
        Object.assign(t.insert(question.kind, draft, parent, k), question);
        if (parent) {
          const list = t.edit(parent).children;
          list.pop();
          list.unshift(k);
        }
      });
      if (!parent) {
        zoom(k);
        set({ selected: [] });
      } else {
        cancel();
        if (fields.layout === "Focus") zoom(k);
        else cursor(k);
      }
      launch(k);
    },
    retry: launch,
    stop(id) {
      const runId = tree.blocks[id]?.runId;
      if (runId)
        Effect.runFork(
          ports
            .stop(runId)
            .pipe(
              Effect.catch((e) => Effect.sync(() => ports.alert(e.message)))
            )
        );
    },
    replaceTree(next, changed) {
      const has = (id: string) => !!next.blocks[id];
      const settled = settle(next, fields.focus, fields.active);
      const { composer } = fields;
      if (
        composer?.mode === "ask" &&
        !has(composer.target) &&
        fields.draft.trim()
      ) {
        // Keep unsent words, but never carry write access or detached context
        // into a new topic when another device removes the original target.
        const recovered: Composer = {
          key: crypto.randomUUID(),
          mode: "new",
          target: settled.focus,
          recovered: true,
        };
        set({ write: false, composer: recovered });
      }
      release((id) => !has(id));
      if (!fields.selected.every(has))
        set({ selected: fields.selected.filter(has) });
      // Blocks another device is still running stay running: they are not ours to fail.
      // `next.blocks` may be updated in place later: keep our own dictionary.
      const put: Block[] = [],
        del: string[] = [];
      for (const id of changed ??
        new Set([...Object.keys(tree.blocks), ...Object.keys(next.blocks)]))
        if (Object.hasOwn(next.blocks, id)) put.push(next.blocks[id]);
        else del.push(id);
      applyDelta(index, { put, del, roots: next.roots });
      revision++;
      touched(true);
      set({
        focus: settled.focus,
        active: visibleCursor(
          index,
          settled.focus,
          settled.active,
          fields.layout === "Focus"
        ),
      });
    },
  };
  const actions = Object.fromEntries(
    Object.entries(raw).map(([name, fn]) => [
      name,
      batch(name as keyof Actions, fn as (...args: unknown[]) => void),
    ])
  ) as Actions;

  const readView = () =>
    (view ??= {
      roots: tree.roots,
      blocks: tree.blocks,
      revision,
      parent: index.parent,
      runningIds: index.runningIds,
      layout: fields.layout,
      focus: fields.focus,
      active: fields.active,
      keyboard: fields.keyboard,
      selected: fields.selected,
      editing: fields.editing,
      composer: fields.composer,
    });
  return {
    project,
    actions,
    view: readView,
    get: () => (state ??= { ...fields, ...readView() }),
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    subscribeCursor(id, listener) {
      cursors.set(id, listener);
      return () => {
        if (cursors.get(id) === listener) cursors.delete(id);
      };
    },
    changes(sink) {
      sinks.add(sink);
      return () => void sinks.delete(sink);
    },
  };
}
