import { useLayoutEffect, useRef } from "react";
import type React from "react";

import type { Block } from "../../domain/tree.ts";

export const line = (b: Block | undefined, max = 64) => {
  const t = (b?.title || b?.text || "").split("\n")[0].trim() || "Untitled";
  return t.length > max ? t.slice(0, max - 1) + "…" : t;
};
export const control = (e: React.MouseEvent) =>
  (e.target as HTMLElement).closest(
    "button,details,a,textarea,input,select,label"
  );

export function useGrow(value: string) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "0";
    el.style.height = el.scrollHeight + "px";
  }, [value]);
  return ref;
}
