import { blockPath, routeBlock } from "../../domain/routes.ts";
import { focusAtom, treeAtom } from "../state/atoms.ts";
import type { Store } from "../state/store.ts";

// Keep navigation outside React so browser history never remounts the job store.
export function bindRouter({ registry, actions }: Store) {
  const read = () => {
    const id = routeBlock(location.pathname);
    if (id && Object.hasOwn(registry.get(treeAtom).blocks, id)) {
      if (id !== registry.get(focusAtom)) {
        if (document.activeElement instanceof HTMLTextAreaElement)
          document.activeElement.blur();
        actions.zoom(id);
      }
      return;
    }
    history.replaceState(null, "", blockPath(registry.get(focusAtom)));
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
  registry.subscribe(focusAtom, (id) => {
    const path = blockPath(id);
    if (location.pathname !== path) history.pushState(null, "", path);
  });
}
