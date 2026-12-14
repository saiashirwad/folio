import { Effect, Exit } from "effect";
import React from "react";
import { createRoot } from "react-dom/client";

import type { Tree } from "../../domain/tree.ts";
import { StoreContext, useAtomValue } from "../react.ts";
import {
  navigationAtom,
  sessionAtom,
  storageFullAtom,
  treeAtom,
} from "../state/atoms.ts";
import { settle } from "../state/session.ts";
import { createStore } from "../state/store.ts";
import { bindKeys } from "./keys.ts";
import Outline from "./Outline.tsx";
import { browserPorts } from "./ports.ts";
import { bindPreferences } from "./preferences.ts";
import { bindRouter } from "./router.ts";
import { readStored, saveNavigation, saveSession } from "./storage.ts";
import { connectWorkspace } from "./sync.ts";

import "./style.css";

// Composition root: local session, then the shared workspace, then the UI.
const project: string = (await (await fetch("/project")).json()).project;
const saved = await Effect.runPromiseExit(readStored(project));
if (Exit.isFailure(saved)) {
  document.getElementById("root")!.textContent =
    "Couldn’t open your saved folio. Check browser storage access and reload.";
  throw Error("Storage unavailable");
}
const { session: local, damaged } = saved.value;
const connection = await connectWorkspace(project, saved.value);
if (connection) mount(connection);

function mount(
  sync: NonNullable<Awaited<ReturnType<typeof connectWorkspace>>>
) {
  const store = createStore(
    project,
    {
      ...local,
      tree: sync.tree,
      // The shared tree may come from another device.
      ...settle(sync.tree, local.focus, local.active),
    },
    sync.managed
      ? {
          ...browserPorts,
          ask: undefined,
          stop: (runId) =>
            sync.flush().pipe(Effect.andThen(browserPorts.stop(runId))),
        }
      : browserPorts
  );
  const { registry, actions } = store;

  bindPreferences(store);
  bindRouter(store);
  if (sync.managed)
    registry.subscribe(
      navigationAtom,
      (navigation) =>
        Effect.runSync(Effect.ignore(saveNavigation(project, navigation))),
      { immediate: true }
    );
  else if (!damaged)
    registry.subscribe(
      sessionAtom,
      (session) => {
        Effect.runCallback(saveSession(project, session), {
          onExit: (exit) => registry.set(storageFullAtom, Exit.isFailure(exit)),
        });
      },
      { immediate: true }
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
    </StoreContext>
  );
}
