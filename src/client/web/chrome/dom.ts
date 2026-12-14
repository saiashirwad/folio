import { Effect } from "effect";

// A listener that lives as long as the mount that added it.
export const listen = <K extends keyof HTMLElementEventMap>(
  node: HTMLElement,
  type: K,
  listener: (event: HTMLElementEventMap[K]) => void
) =>
  Effect.acquireRelease(
    Effect.sync(() => node.addEventListener(type, listener)),
    () => Effect.sync(() => node.removeEventListener(type, listener))
  );

export function focusSibling(event: KeyboardEvent) {
  if (!(event.target instanceof HTMLButtonElement)) return;
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  event.preventDefault();
  const next =
    event.key === "ArrowDown"
      ? event.target.nextElementSibling
      : event.target.previousElementSibling;
  if (next instanceof HTMLButtonElement) next.focus();
}
