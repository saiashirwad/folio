import { useEffect, useState } from "react";

// KaTeX exposes both MathML and visual glyphs. Quote one complete formula
// even if the selection starts or ends inside a fraction.
function passage(range: Range, text: Element, selection: Selection) {
  if (!text.querySelector(".katex")) return selection.toString();
  const math = (node: Node) =>
    (node instanceof Element ? node : node.parentElement)?.closest(".katex");
  const start = math(range.startContainer),
    end = math(range.endContainer);
  if (start) range.setStartBefore(start);
  if (end) range.setEndAfter(end);
  const content = range.cloneContents();
  const formulas = content.querySelectorAll(".katex");
  if (!formulas.length) return selection.toString();
  for (const formula of formulas) {
    const source = formula.querySelector("annotation")?.textContent;
    if (source) formula.replaceWith(source);
  }
  return content.textContent ?? "";
}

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
      if (!a || a !== owner(s.focusNode)) return setPick(null);
      const text = a.querySelector(".text")!;
      const range = s.getRangeAt(0).cloneRange();
      const raw = passage(range, text, s);
      const quote = raw.trim();
      if (!quote) return setPick(null);
      const r = range.getBoundingClientRect();
      const before = range.cloneRange();
      before.selectNodeContents(text);
      before.setEnd(range.startContainer, range.startOffset);
      const prefix = before.toString();
      setPick({
        offset: prefix.length + (raw.length - raw.trimStart().length),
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
