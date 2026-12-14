import { Check } from "lucide-react";
import { useId, useState } from "react";

import { siblingIds } from "../../domain/tree.ts";
import type { ViewProps } from "../react.ts";
import { line } from "./helpers.ts";

export function Breadcrumb({
  id,
  parent,
  v,
}: {
  id: string;
  parent?: string;
  v: ViewProps;
}) {
  const menu = useId();
  const [open, setOpen] = useState(false);
  const label = line(v.blocks[id], 120);
  return (
    <li>
      <button
        popoverTarget={menu}
        aria-expanded={open}
        aria-current={id === v.focus ? "location" : undefined}
        disabled={!!v.composer || !!v.editing}
        title={label}
      >
        {line(v.blocks[id], 40)}
      </button>
      <nav
        id={menu}
        popover="auto"
        aria-label={parent ? "Sibling blocks" : "Sessions"}
        className="crumb-menu"
        onBeforeToggle={(e) => {
          const el = e.currentTarget;
          if (e.newState === "open") {
            const left =
              el.previousElementSibling!.getBoundingClientRect().left;
            el.style.setProperty("--anchor", left - 8 + "px");
          }
          setOpen(e.newState === "open");
        }}
        onToggle={(e) => {
          if (e.newState !== "open") return;
          const current =
            e.currentTarget.querySelector<HTMLButtonElement>("[aria-current]");
          current?.focus({ preventScroll: true });
          current?.scrollIntoView({ block: "nearest" });
        }}
        onKeyDown={(e) => {
          if (!(e.target instanceof HTMLButtonElement)) return;
          const next =
            e.key === "ArrowDown"
              ? e.target.nextElementSibling
              : e.key === "ArrowUp"
                ? e.target.previousElementSibling
                : undefined;
          if (next === undefined) return;
          e.preventDefault();
          if (next instanceof HTMLButtonElement) next.focus();
        }}
      >
        {open &&
          siblingIds(v, parent, id).map((peer) => (
            <button
              key={peer}
              aria-current={peer === id ? "location" : undefined}
              onClick={(e) => {
                e.currentTarget.parentElement?.hidePopover();
                if (peer !== v.focus) v.actions.zoom(peer);
              }}
            >
              {peer === id && <Check />}
              <span>{line(v.blocks[peer], 120)}</span>
            </button>
          ))}
      </nav>
    </li>
  );
}
