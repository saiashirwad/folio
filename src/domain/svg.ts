// An SVG loaded as an image cannot inherit the page's CSS. Resolve Folio tokens,
// with or without a fallback, and define the variables Pele drawings read.
export function themeSvg(
  markup: string,
  palette: Record<"ink" | "dim" | "side" | "agent" | "surface" | "you", string>,
  paper: string
) {
  const { ink, dim, side, agent, surface, you } = palette;
  const pele = {
    bg: paper,
    fg: ink,
    muted: dim,
    line: ink,
    surface: side,
    "surface-alt": surface,
    border: dim,
    accent: agent,
    "series-1": agent,
    "series-2": you,
  };
  const tokens: Record<string, string> = {
    ...palette,
    bg: paper,
    surface: paper,
  };
  // A fallback may itself hold var() or rgb() calls, two parentheses deep.
  const reference = new RegExp(
    "var\\(\\s*--(" +
      Object.keys(tokens).join("|") +
      ")\\s*(?:,(?:[^()]|\\((?:[^()]|\\([^()]*\\))*\\))*)?\\)",
    "g"
  );
  const variables = Object.entries(pele)
    .map(([name, value]) => "--pele-" + name + ":" + value + ";")
    .join("");
  // Pele reads its variables on the root and declares any overrides after ours.
  return markup
    .replace(/<svg\b[^>]*>/, (root) => {
      const style = /\sstyle\s*=\s*["']/;
      return style.test(root)
        ? root.replace(style, (start) => start + variables)
        : root.replace("<svg", `<svg style="${variables}"`);
    })
    .replace(reference, (_, name: string) => tokens[name]);
}
