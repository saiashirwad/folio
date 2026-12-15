import { Mount } from "@effect/ui";
import { Effect, Queue, Schema, Stream } from "effect";

function place(menu: HTMLElement, trigger: Element) {
  const toolbar = trigger.closest(".pick");
  const rect = (toolbar ?? trigger).getBoundingClientRect();
  const gap = toolbar ? 6 : 4;
  const width = menu.offsetWidth;
  const height = menu.offsetHeight;
  const x = toolbar ? rect.right - width : rect.left - 8;
  const above = rect.top - height - gap;
  const below = rect.bottom + gap;
  const y =
    (toolbar && above >= 8) || below + height > innerHeight - 8 ? above : below;
  menu.style.left = Math.max(8, Math.min(x, innerWidth - width - 8)) + "px";
  menu.style.top = Math.max(8, y) + "px";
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
              const next = e.key === "ArrowDown" ? i + 1 : Math.max(i, 0) - 1;
              items[(next + items.length) % items.length]?.focus();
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
          if (clearSelection && !trigger.matches(":focus-visible")) {
            // A pointer opened the selection menu. Wait for an arrow key
            // before highlighting an action.
            menu.tabIndex = -1;
            menu.focus({ preventScroll: true });
          } else menu.querySelector("button")?.focus({ preventScroll: true });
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
