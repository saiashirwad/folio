import React from "react";
import Markdown, { type Components } from "react-markdown";

import "katex/dist/katex.min.css";
import katex from "rehype-katex";
import gfm from "remark-gfm";
import math from "remark-math";

import { mathMarkdown } from "../../domain/math.ts";
import InlineImage from "./InlineImage.tsx";
import { BlockId } from "./Interactive.tsx";
import RichCode from "./RichCode.tsx";

const plugins = [gfm, math];
// Where a block's Markdown meets the app. Fenced code becomes a rich block, images load
// from the project or by choice and links open outside. Raw HTML stays text: there is no rehype-raw.
const components: Components = {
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
  img: InlineImage,
  a: ({ href, children }) => (
    <a href={href} target="_blank" rel="noreferrer">
      {children}
    </a>
  ),
};

export const Prose = React.memo(
  ({ text, id }: { text: string; id: string }) => (
    <BlockId.Provider value={id}>
      <Markdown
        remarkPlugins={plugins}
        rehypePlugins={[[katex, { trust: false, maxSize: 20 }]]}
        components={components}
      >
        {mathMarkdown(text)}
      </Markdown>
    </BlockId.Provider>
  )
);
