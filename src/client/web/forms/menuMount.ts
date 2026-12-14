import { Mount } from "@effect/ui";
import { Effect, Queue, Schema, Stream } from "effect";

function place(menu: HTMLElement, trigger: Element) {
  const rect = trigger.getBoundingClientRect();
  menu.style.left =
    Math.max(8, Math.min(rect.left - 8, innerWidth - menu.offsetWidth - 8)) +
    "px";
  menu.style.top =
    Math.max(
      8,
      rect.bottom + menu.offsetHeight + 12 < innerHeight
        ? rect.bottom + 4
        : rect.top - menu.offsetHeight - 4
    ) + "px";
}

// Shows the popover beside the button before it, and owns its focus zone.
// Sends once the menu should close for a reason the browser does not report.
export const AttachMenu = Mount.makeStream(
  "AttachMenu",
  { args: { clearSelection: Schema.Boolean } },
  (menu: HTMLDivElement, { clearSelection }) =>
    Stream.callback<void>((queue) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          const trigger = menu.previousElementSibling as HTMLButtonElement;
          const close = () => Queue.offerUnsafe(queue, void 0);
          // Scrolling the menu itself must not dismiss it.
          const scroll = (e: Event) => e.target === menu || close();
          const keydown = (e: KeyboardEvent) => {
            if (e.key === "Escape") {
              e.preventDefault();
              trigger.focus({ preventScroll: true });
              close();
            }
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              const items = [...menu.querySelectorAll("button")];
              const i = items.indexOf(
                menu.ownerDocument.activeElement as HTMLButtonElement
              );
              items[
                (i + (e.key === "ArrowDown" ? 1 : -1) + items.length) %
                  items.length
              ]?.focus();
            }
          };
          // Hiding first lets the browser hand focus back before the choice
          // removes the menu. It has to run on the window: handling the click
          // removes the menu, and its own listeners, before they are reached.
          const choose = (e: Event) => {
            const target = e.target;
            if (
              !(target instanceof Element) ||
              !menu.contains(target) ||
              !target.closest("button")
            )
              return;
            menu.hidePopover();
            if (clearSelection) getSelection()?.removeAllRanges();
          };
          menu.addEventListener("keydown", keydown);
          addEventListener("click", choose, true);
          if (!menu.matches(":popover-open")) menu.showPopover();
          place(menu, trigger);
          menu.querySelector("button")?.focus({ preventScroll: true });
          addEventListener("resize", close);
          addEventListener("scroll", scroll, true);
          return () => {
            menu.removeEventListener("keydown", keydown);
            removeEventListener("click", choose, true);
            removeEventListener("resize", close);
            removeEventListener("scroll", scroll, true);
          };
        }),
        (release) => Effect.sync(release)
      )
    )
);
