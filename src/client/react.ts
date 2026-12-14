import type { Atom } from "effect/reactivity";
import {
  createContext,
  useCallback,
  useContext,
  useSyncExternalStore,
} from "react";

import { viewAtom, type View } from "./state/atoms.ts";
import type { Store } from "./state/store.ts";

// React binding for the store. No DOM here, so React Native can reuse it.
export const StoreContext = createContext<Store | null>(null);

export function useStore() {
  const store = useContext(StoreContext);
  if (!store) throw Error("StoreContext is missing");
  return store;
}

export function useAtomValue<A>(atom: Atom.Atom<A>): A {
  const { registry } = useStore();
  return useSyncExternalStore(
    useCallback((notify) => registry.subscribe(atom, notify), [registry, atom]),
    () => registry.get(atom)
  );
}

export type ViewProps = View & Pick<Store, "project" | "actions">;
export function useView(): ViewProps {
  const { project, actions } = useStore();
  return { ...useAtomValue(viewAtom), project, actions };
}
