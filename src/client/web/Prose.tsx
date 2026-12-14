import React from "react";
import Markdown from "react-markdown";
import gfm from "remark-gfm";
import RichCode from "./RichCode.tsx";

export const Prose = React.memo(({ text }: { text: string }) => (
  <Markdown
    remarkPlugins={[gfm]}
    components={{
      pre: ({ node, children }) => {
        const code = node?.children[0];
        if (code?.type !== "element" || code.tagName !== "code")
          return <pre>{children}</pre>;
        const source = code.children
          .map((child) => (child.type === "text" ? child.value : ""))
          .join("")
          .replace(/\n$/, "");
        const language =
          String(code.properties.className || "")
            .match(/language-([^ ,]+)/)?.[1]
            ?.toLowerCase() || "";
        return <RichCode language={language} source={source} />;
      },
      img: ({ alt }) => <em>{alt}</em>,
      a: ({ href, children }) => (
        <a href={href} target="_blank" rel="noreferrer">
          {children}
        </a>
      ),
    }}
  >
    {text}
  </Markdown>
));
