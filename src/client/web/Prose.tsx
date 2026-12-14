import React from "react";
import Markdown, { type Components } from "react-markdown";

import "katex/dist/katex.min.css";
import katex from "rehype-katex";

import { markdownPlugins, prepareMarkdown } from "../../domain/markdown.ts";
import InlineImage from "./InlineImage.tsx";
import { BlockId } from "./Interactive.tsx";
import RichCode from "./RichCode.tsx";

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
  a: ({ node, href, ...props }) =>
    href?.startsWith("#") ? (
      <a
        {...props}
        href={href}
        aria-describedby={undefined}
        aria-label={
          node?.properties.dataFootnoteRef && typeof props.children === "string"
            ? "Footnote " + props.children
            : props["aria-label"]
        }
      />
    ) : (
      <a {...props} href={href} target="_blank" rel="noreferrer" />
    ),
  h2: ({ id, children }) =>
    id === "footnote-label" ? null : <h2>{children}</h2>,
};

export const Prose = React.memo(
  ({ text, id }: { text: string; id: string }) => (
    <BlockId.Provider value={id}>
      <Markdown
        remarkPlugins={markdownPlugins}
        remarkRehypeOptions={{ clobberPrefix: "folio-" + id + "-" }}
        rehypePlugins={[[katex, { trust: false, maxSize: 20 }]]}
        components={components}
      >
        {prepareMarkdown(text)}
      </Markdown>
    </BlockId.Provider>
  )
);
