import React, { useState, useEffect } from "react";
import { Check, Copy, Code2, ChartNoAxesCombined } from "lucide-react";

let diagrams: Promise<(typeof import("mermaid"))["default"]> | undefined;
function engine() {
  return (diagrams ??= import("mermaid").then(({ default: mermaid }) => {
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: "strict",
      htmlLabels: false,
      suppressErrorRendering: true,
      theme: "neutral",
      fontFamily: "system-ui",
    });
    return mermaid;
  }));
}
function Diagram({ source }: { source: string }) {
  const [picture, setPicture] = useState<string>();
  const [failed, fail] = useState(false);
  useEffect(() => {
    let disposed = false;
    void engine()
      .then(async (m) => {
        if (disposed) return;
        const { svg } = await m.render("folio-" + crypto.randomUUID(), source);
        // Keep generated SVG out of the app DOM.
        if (!disposed)
          setPicture(
            "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg),
          );
      })
      .catch((e) => {
        console.warn("Mermaid render failed", e);
        if (!disposed) fail(true);
      });
    return () => {
      disposed = true;
    };
  }, [source]);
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
    <img alt="Mermaid diagram" src={picture} onError={() => fail(true)} />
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
              hljs.highlight(source, { language, ignoreIllegals: true }).value,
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
  const diagram = language === "mermaid";
  const [raw, toggle] = useState(false);
  const [copy, label] = useState("Copy");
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
            {raw ? "Diagram" : "Source"}
          </button>
        )}
        <button type="button" onClick={copySource}>
          {copy === "Copied" ? <Check /> : <Copy />}
          {copy}
        </button>
      </figcaption>
      {diagram && !raw ? (
        <Diagram key={source} source={source} />
      ) : (
        <Syntax key={language + source} language={language} source={source} />
      )}
    </figure>
  );
}
