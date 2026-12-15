import { BrowserHost } from "@effect/ui/html";
import { Effect, Exit, Layer } from "effect";

import { navigationOf } from "../state/model.ts";
import { settle } from "../state/session.ts";
import { createStore } from "../state/store.ts";
import { examples } from "./chrome/examples.ts";
import { dark, line, restoreAppearance, wide } from "./chrome/index.ts";
import { Folio } from "./folio.ts";
import { bindKeys } from "./keys.ts";
import { App } from "./Outline.ts";
import { browserPorts } from "./ports.ts";
import { bindRouter } from "./router.ts";
import { bindHistory, readStored, saveNavigation } from "./storage.ts";
import { connectWorkspace } from "./sync.ts";

import "katex/dist/katex.min.css";
import "./image.css";
import "./reading-map.css";
import "./settings.css";
import "./style.css";
import "./forms/forms.css";

// Composition root: local session, then the shared workspace, then the UI.
const root = document.getElementById("root")!;
// The stylesheet has no colors of its own, so this themes the first paint.
const preferences = restoreAppearance();
const project: string = (await (await fetch("/project")).json()).project;
const saved = await Effect.runPromiseExit(readStored(project));
if (Exit.isFailure(saved)) {
  root.textContent =
    "Couldn’t open your saved folio. Check browser storage access and reload.";
  throw Error("Storage unavailable");
}
const { session: local } = saved.value;
const connection = await connectWorkspace(project, saved.value);
if (connection) Effect.runFork(Layer.launch(main(connection)));

function main(sync: NonNullable<typeof connection>) {
  let epoch = sync.epoch;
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
    },
    preferences
  );
  // What follows the store for the life of the page: each returns its release.
  const bindings: (() => () => void)[] = [
    () => bindHistory(project, () => epoch, store.history),
    () => bindRouter(store),
    () => store.changes((change) => sync.submit(change)),
    () =>
      sync.listen((tree, touched) => {
        if (epoch !== sync.epoch) {
          store.history.clear();
          epoch = sync.epoch;
        }
        store.actions.replaceTree(tree, touched);
      }),
    () => bindKeys(store),
    () => {
      let previous: ReturnType<typeof store.get> | undefined;
      const follow = () => {
        const state = store.get();
        if (
          previous?.focus !== state.focus ||
          previous.active !== state.active ||
          previous.models !== state.models ||
          previous.provider !== state.provider
        ) {
          Effect.runSync(
            Effect.ignore(saveNavigation(project, navigationOf(state)))
          );
        }
        if (
          previous?.focus !== state.focus ||
          previous.revision !== state.revision
        ) {
          const f = state.blocks[state.focus];
          const name = f ? line(f, 60) + " · Folio" : "Folio";
          if (name !== document.title) document.title = name;
        }
        previous = state;
      };
      follow();
      return store.subscribe(follow);
    },
  ];
  const Bound = Layer.effectDiscard(
    Effect.forEach(
      bindings,
      (bind) =>
        Effect.acquireRelease(Effect.sync(bind), (release) =>
          Effect.sync(release)
        ),
      { discard: true }
    )
  );
  // Mounted after the bindings, so the first render already shows the route.
  const Mounted = Layer.unwrap(
    Effect.sync(() =>
      BrowserHost.mount(
        App,
        {
          project,
          initial: store.get(),
          examples,
          preferences,
          dark: matchMedia(dark).matches,
          wide: matchMedia(wide).matches,
        },
        root
      )
    )
  );
  return Mounted.pipe(
    Layer.provide(Bound),
    Layer.provide(Layer.succeed(Folio, store))
  );
}
