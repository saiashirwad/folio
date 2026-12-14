import { useEffect, useState } from "react";

// Passage selection inside one block's text offers "Ask about selection".
export function usePick() {
  const [pick, setPick] = useState<null | {
    id: string;
    quote: string;
    offset?: number;
    x: number;
    y: number;
  }>(null);
  useEffect(() => {
    const owner = (n: Node | null) =>
      (n instanceof Element ? n : n?.parentElement)
        ?.closest(".text")
        ?.closest<HTMLElement>("[data-block],[data-focus]");
    const read = () => {
      const s = getSelection();
      if (!s || s.isCollapsed || !s.rangeCount) return setPick(null);
      const a = owner(s.anchorNode);
      const quote = s.toString().trim();
      if (!a || a !== owner(s.focusNode) || !quote) return setPick(null);
      const r = s.getRangeAt(0).getBoundingClientRect();
      const range = s.getRangeAt(0);
      const before = range.cloneRange();
      before.selectNodeContents(a.querySelector(".text")!);
      before.setEnd(range.startContainer, range.startOffset);
      const prefix = before.toString();
      setPick({
        offset:
          prefix.length +
          (s.toString().length - s.toString().trimStart().length),
        id: (a.dataset.block || a.dataset.focus)!,
        quote,
        x: Math.min(Math.max(r.left + r.width / 2, 122), innerWidth - 122),
        y: r.top < 48 ? r.bottom + 42 : r.top,
      });
    };
    const clear = () => setPick(null);
    document.addEventListener("selectionchange", read);
    addEventListener("scroll", clear, true);
    return () => {
      document.removeEventListener("selectionchange", read);
      removeEventListener("scroll", clear, true);
    };
  }, []);
  return pick;
}
