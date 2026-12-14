import React, { useEffect, useRef, useState } from "react";

import { isStructured } from "../../domain/markdown.ts";
import type { ViewProps } from "../react.ts";
import { useGrow } from "./helpers.ts";

export function Editor({
  id,
  v,
  title,
}: {
  id: string;
  v: ViewProps;
  title?: boolean;
}) {
  const [value, setValue] = useState(
    v.blocks[id].title ??
      (v.blocks[id].heading ? "#".repeat(v.blocks[id].heading!) + " " : "") +
        v.blocks[id].text
  );
  const ref = useGrow(value);
  // Enter, Tab and Escape hand off themselves; the blur they cause must not commit again.
  const handled = useRef(false);
  useEffect(() => {
    const el = ref.current!;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, [ref]);
  const hand = (then: () => void) => {
    handled.current = true;
    setTimeout(() => (handled.current = false));
    then();
  };
  const { actions } = v;
  return (
    <textarea
      ref={ref}
      className="edit"
      rows={1}
      value={value}
      aria-label={title ? "Edit title" : "Edit block"}
      placeholder={title ? "Untitled" : ""}
      onChange={(e) => setValue(e.target.value)}
      onBlur={(e) => {
        // A blank field keeps focus when only the window blurs, as for the browser's
        // Back button. Leaving it open lets navigation drop the unused block.
        if (document.activeElement === e.currentTarget && !value.trim()) return;
        if (!handled.current) actions.edit(id, value);
      }}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return;
        const structured = isStructured(value);
        if (structured && e.key === "Enter") {
          if (e.ctrlKey || e.metaKey) {
            e.preventDefault();
            hand(() => actions.edit(id, value));
          }
          return;
        }
        if (structured && e.key === "Tab" && !e.shiftKey) {
          e.preventDefault();
          const el = e.currentTarget;
          el.setRangeText("  ", el.selectionStart, el.selectionEnd, "end");
          setValue(el.value);
          return;
        }
        if (e.key === "Escape") {
          e.preventDefault();
          hand(() => actions.cancel());
        } else if (
          e.key === "Enter" &&
          !e.shiftKey &&
          !e.metaKey &&
          !e.ctrlKey
        ) {
          e.preventDefault();
          hand(() => {
            actions.edit(id, value);
            if (!title) actions.add(id, false);
          });
        } else if (e.key === "Tab") {
          e.preventDefault();
          hand(() => {
            actions.edit(id, value);
            if (!title) actions.move(id, e.shiftKey ? "out" : "in");
          });
        } else if (e.key === "Backspace" && !value && !title) {
          e.preventDefault();
          hand(() => actions.remove(id));
        }
      }}
    />
  );
}
