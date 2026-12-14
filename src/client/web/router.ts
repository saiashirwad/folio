import { blockPath, routeBlock } from "../../domain/routes.ts";
import type { Store } from "../state/store.ts";

// Keep navigation outside the components so browser history never remounts the store.
// Returns the unsubscribe.
export function bindRouter(store: Store) {
  const { actions } = store;
  const has = (id: string) => Object.hasOwn(store.view().blocks, id);
  const read = () => {
    const id = routeBlock(location.pathname);
    if (id && has(id)) {
      if (id !== store.view().focus) {
        // Commit typed text first. The editor settles through its own
        // messages, so move once it has. A blank editor is left for zoom to drop.
        const field = document.activeElement;
        if (
          store.view().editing &&
          field instanceof HTMLTextAreaElement &&
          field.value.trim()
        ) {
          const settled = store.subscribe(() => {
            if (store.view().editing) return;
            settled();
            actions.zoom(id);
          });
          field.blur();
        } else actions.zoom(id);
      }
      return;
    }
    history.replaceState(null, "", blockPath(store.view().focus));
    if (id) {
      const notice = document.createElement("div");
      notice.className = "route-notice";
      notice.role = "status";
      notice.textContent =
        "This link points to a block missing from this folio.";
      document.body.append(notice);
      setTimeout(() => notice.remove(), 5000);
    }
  };
  read();
  window.addEventListener("popstate", read);
  let shown = store.view().focus;
  const stop = store.subscribe(() => {
    const id = store.view().focus;
    if (id === shown) return;
    shown = id;
    const path = blockPath(id);
    if (location.pathname === path) return;
    // The view moved because its block is gone: that address is not worth keeping.
    const from = routeBlock(location.pathname);
    if (from && !has(from)) history.replaceState(null, "", path);
    else history.pushState(null, "", path);
  });
  return () => {
    stop();
    window.removeEventListener("popstate", read);
  };
}
