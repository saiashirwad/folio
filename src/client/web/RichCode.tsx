import { Effect } from "effect";
import { Check, Copy, Code2, ChartNoAxesCombined } from "lucide-react";
import React, { useState, useEffect } from "react";

import { useAtomValue } from "../react.ts";
import { paletteAtom } from "../state/themes.ts";
import { Interactive } from "./Interactive.tsx";

function Diagram({ source, svg }: { source: string; svg: boolean }) {
  const palette = useAtomValue(paletteAtom);
  const [picture, setPicture] = useState<string>();
  const [failed, fail] = useState(false);
  useEffect(() => {
    // Keep both hand-authored and Pele-generated SVG outside the app DOM.
    const drawing = svg
      ? Effect.succeed(
          Object.entries(palette).reduce(
            (markup, [role, value]) =>
              markup.replaceAll("var(--" + role + ")", value),
            source
          )
        )
      : Effect.tryPromise(async () => {
          const { render } = await import("pele");
          // An SVG loaded as an image cannot inherit the surrounding CSS.
          const { bg, ink, dim, side, agent, surface } = palette;
          const colors = {
            bg,
            fg: ink,
            muted: dim,
            line: ink,
            surface: side,
            "surface-alt": surface,
            border: dim,
            accent: agent,
            "series-1": agent,
            "series-2": palette.you,
          };
          const vars = Object.entries(colors)
            .map(([k, value]) => "--pele-" + k + ":" + value + ";")
            .join("");
          return render(source).svg.replace('style="', 'style="' + vars);
        });
    const controller = new AbortController();
    Effect.runFork(
      Effect.match(drawing, {
        onFailure: () => fail(true),
        onSuccess: (markup) =>
          setPicture(
            "data:image/svg+xml;charset=utf-8," +
              encodeURIComponent(markup.toWellFormed())
          ),
      }),
      { signal: controller.signal }
    );
    return () => controller.abort();
  }, [source, svg, palette]);
  if (failed)
    return (
      <>
        <small>Couldn’t draw this diagram. Showing its source.</small>
        <pre>
          <code>{source}</code>
        </pre>
      </>
    );
  return picture ? (
    <img
      className={svg ? undefined : "mermaid"}
      alt={svg ? "SVG illustration" : "Mermaid diagram"}
      src={picture}
      onError={() => fail(true)}
    />
  ) : (
    <small>Drawing diagram…</small>
  );
}
function Syntax({ language, source }: { language: string; source: string }) {
  const [html, setHtml] = useState("");
  useEffect(() => {
    let disposed = false;
    if (language)
      void import("highlight.js/lib/common")
        .then(({ default: hljs }) => {
          if (!disposed && hljs.getLanguage(language))
            setHtml(
              hljs.highlight(source, { language, ignoreIllegals: true }).value
            );
        })
        .catch(() => {});
    return () => {
      disposed = true;
    };
  }, [language, source]);
  return (
    <pre>
      {html ? (
        <code dangerouslySetInnerHTML={{ __html: html }} />
      ) : (
        <code>{source}</code>
      )}
    </pre>
  );
}
export default function RichCode({
  source,
  language,
}: {
  source: string;
  language: string;
}) {
  const diagram = language === "mermaid" || language === "svg";
  const [raw, toggle] = useState(false);
  const [copy, label] = useState("Copy");
  if (language === "html-live")
    return (
      <figure className="playground">
        <Interactive key={source} source={source} />
      </figure>
    );
  async function copySource() {
    try {
      await navigator.clipboard.writeText(source);
      label("Copied");
    } catch {
      label("Copy failed");
    }
    setTimeout(() => label("Copy"), 1600);
  }
  return (
    <figure className="rich">
      <figcaption>
        <span>{language || "text"}</span>
        {diagram && (
          <button type="button" onClick={() => toggle(!raw)}>
            {raw ? <ChartNoAxesCombined /> : <Code2 />}
            {raw ? (language === "mermaid" ? "Diagram" : "Preview") : "Source"}
          </button>
        )}
        <button type="button" onClick={() => void copySource()}>
          {copy === "Copied" ? <Check /> : <Copy />}
          {copy}
        </button>
      </figcaption>
      {diagram && !raw && (
        <Diagram
          key={language + source}
          source={source}
          svg={language === "svg"}
        />
      )}
      {(raw || !diagram) && (
        <Syntax key={language + source} language={language} source={source} />
      )}
    </figure>
  );
}
