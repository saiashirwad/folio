import React, { useState } from "react";
import type { ViewProps } from "./tree.ts";

export default function PromptPreview({
  previewPrompt,
}: Pick<ViewProps, "previewPrompt">) {
  const [expanded, setExpanded] = useState(false);
  return (
    <details
      onToggle={(e) => setExpanded(e.currentTarget.open)}
      style={{ fontSize: 12, marginBlock: 6 }}
    >
      <summary style={{ cursor: "pointer", opacity: 0.8 }}>
        Preview prompt
      </summary>
      {expanded && (
        <pre
          style={{
            fontSize: 12,
            whiteSpace: "pre-wrap",
            overflowWrap: "anywhere",
            lineHeight: 1.55,
            maxHeight: 240,
            overflow: "auto",
            padding: 12,
            background: "color-mix(in srgb,currentColor 5%,transparent)",
            borderRadius: 6,
          }}
        >
          {previewPrompt()}
        </pre>
      )}
    </details>
  );
}
