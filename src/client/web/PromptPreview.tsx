import React, { useState } from "react";

import { useAtomValue } from "../react.ts";
import { promptPreviewAtom } from "../state/atoms.ts";

// Subscribes only while open, so the prompt is not rebuilt on every keystroke otherwise.
function Prompt() {
  return (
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
      {useAtomValue(promptPreviewAtom)}
    </pre>
  );
}

export default function PromptPreview() {
  const [expanded, setExpanded] = useState(false);
  return (
    <details
      onToggle={(e) => setExpanded(e.currentTarget.open)}
      style={{ fontSize: 12, marginBlock: 6 }}
    >
      <summary style={{ cursor: "pointer", opacity: 0.8 }}>
        Preview prompt
      </summary>
      {expanded && <Prompt />}
    </details>
  );
}
