import { Effect, Exit } from "effect";
import React from "react";
import { createRoot } from "react-dom/client";

import type { Tree } from "../../domain/tree.ts";
import { StoreContext } from "../react.ts";
import { navigationAtom, treeAtom } from "../state/atoms.ts";
import { settle } from "../state/session.ts";
import { createStore } from "../state/store.ts";
import { bindKeys } from "./keys.ts";
import Outline from "./Outline.tsx";
import { browserPorts } from "./ports.ts";
import { bindPreferences } from "./preferences.ts";
import { bindRouter } from "./router.ts";
import { readStored, saveNavigation } from "./storage.ts";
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
const { session: local } = saved.value;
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
    {
      ...browserPorts,
      // The host can only stop a run it has received.
      stop: (runId) =>
        sync.flush().pipe(Effect.andThen(browserPorts.stop(runId))),
    }
  );
  const { registry, actions } = store;

  bindPreferences(store);
  bindRouter(store);
  registry.subscribe(
    navigationAtom,
    (navigation) =>
      Effect.runSync(Effect.ignore(saveNavigation(project, navigation))),
    { immediate: true }
  );
  registry.subscribe(treeAtom, (tree) => sync.save(tree));
  sync.listen((tree: Tree) => actions.replaceTree(tree));
  bindKeys(store);

  createRoot(document.getElementById("root")!).render(
    <StoreContext value={store}>
      <Outline />
    </StoreContext>
  );
}
