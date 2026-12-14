import React from "react";
import { createRoot } from "react-dom/client";
import { connectWorkspace } from "./sync.ts";
import type { Tree } from "../../domain/tree.ts";
import { StoreContext, useAtomValue } from "../react.ts";
import { sessionAtom, storageFullAtom, treeAtom } from "../state/atoms.ts";
import { restoreSession, settle } from "../state/session.ts";
import { createStore } from "../state/store.ts";
import { bindKeys } from "./keys.ts";
import Outline from "./Outline.tsx";
import { browserPorts } from "./ports.ts";
import { readStored, saveSession } from "./storage.ts";
import "./style.css";

// Composition root: local session, then the shared workspace, then the UI.
const project: string = (await (await fetch("/project")).json()).project;
const local = restoreSession(readStored(project));
const sync = await connectWorkspace(project, local.tree);
if (sync) mount(sync);

function mount(
  sync: NonNullable<Awaited<ReturnType<typeof connectWorkspace>>>,
) {
  const store = createStore(
    project,
    {
      ...local,
      tree: sync.tree,
      // The shared tree may come from another device.
      ...settle(sync.tree, local.focus, local.active),
    },
    browserPorts,
  );
  const { registry, actions } = store;

  registry.subscribe(
    sessionAtom,
    (session) => {
      if (!saveSession(project, session)) registry.set(storageFullAtom, true);
    },
    { immediate: true },
  );
  registry.subscribe(treeAtom, (tree) => sync.save(tree));
  sync.listen((tree: Tree) => actions.replaceTree(tree));
  bindKeys(store);

  function StorageWarning() {
    return useAtomValue(storageFullAtom) ? (
      <strong>Storage full. Changes may be lost on reload.</strong>
    ) : null;
  }

  createRoot(document.getElementById("root")!).render(
    <StoreContext value={store}>
      <StorageWarning />
      <Outline />
    </StoreContext>,
  );
}
