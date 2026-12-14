// Effect UI marks its whole API experimental.
// @effect-diagnostics experimentalApiUsage:off
import { UiSchema, type View } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Hash, Schema } from "effect";
import type { Element, ElementContent, RootContent } from "hast";
import { find, html } from "property-information";

import { Playground as Ask } from "../../../domain/workspace.ts";
import { RichCode } from "./code.ts";
import {
  type PlaygroundLinks,
  RichEvents,
  RichProps,
  type Theme,
} from "./contract.ts";
import { SetHtml } from "./dom.ts";
import { InlineImage } from "./image.ts";
import { parse } from "./markdown.ts";
import { Playground } from "./playground.ts";

export const RichMessage = UiSchema.TaggedEnum({
  RequestedAskPlayground: { playground: Ask },
  RequestedJumpPlayground: {
    target: Schema.String,
    visible: Schema.Boolean,
  },
});

type Message = typeof RichMessage.Type;
type H = Html.H<Message>;
type Drawn = View.Content<Message> | string | false;

const text = (node: ElementContent) => (node.type === "text" ? node.value : "");

function attributes(element: Element) {
  const result: Record<string, string> = {};
  for (const [name, value] of Object.entries(element.properties)) {
    if (value === false || value === null || value === undefined) continue;
    const { attribute, commaSeparated } = find(html, name);
    if (name === "align") result.style = "text-align:" + String(value);
    else if (Array.isArray(value))
      result[attribute] = value.join(commaSeparated ? ", " : " ");
    else result[attribute] = value === true ? "" : String(value);
  }
  return result;
}

// Source newlines between cells would shift the offsets of a quoted passage.
const tables = new Set(["table", "thead", "tbody", "tfoot", "tr"]);

// Where Markdown meets components. Fenced code becomes a rich block, images load
// from the project or by choice and links open outside.
function renderer(h: H, theme: Theme, links: PlaygroundLinks | undefined) {
  // Children are keyed by their order in the block, so typing elsewhere in it
  // keeps their state.
  let code = 0,
    images = 0,
    formulas = 0;

  function fence(node: Element): Drawn | undefined {
    const inner = node.children[0];
    if (inner?.type !== "element" || inner.tagName !== "code") return;
    const source = inner.children.map(text).join("").replace(/\n$/, "");
    const language =
      String(inner.properties.className || "")
        .match(/language-([^ ,]+)/)?.[1]
        ?.toLowerCase() || "";
    const key = String(code++);
    if (language !== "html-live")
      return RichCode(h, {
        key,
        props: { language, source, palette: theme.palette },
      });
    return Playground(h, {
      key: key + ":" + Hash.string(source),
      props: { source, theme, links },
      onEmit: {
        RequestedAsk: ({ playground }) =>
          RichMessage.RequestedAskPlayground({ playground }),
        RequestedJump: ({ target, visible }) =>
          RichMessage.RequestedJumpPlayground({ target, visible }),
      },
    });
  }

  function draw(node: RootContent): Drawn {
    if (node.type === "text") return node.value;
    return node.type === "element" && element(node);
  }

  function element(node: Element): Drawn {
    const { tagName, properties } = node;
    if (node.data?.html !== undefined)
      return h[tagName as "span"]
        .key("math:" + formulas++)
        .attrs(attributes(node))
        .onMount(SetHtml({ html: node.data.html }));
    if (tagName === "pre") {
      const rich = fence(node);
      if (rich) return rich;
    }
    if (tagName === "img")
      return InlineImage(h, {
        key: String(images++),
        props: {
          src: String(properties.src || ""),
          alt: String(properties.alt || ""),
          title:
            properties.title === undefined
              ? undefined
              : String(properties.title),
        },
      });
    // The footnote list's own heading is for screen readers only, and repeats.
    if (tagName === "h2" && properties.id === "footnote-label") return false;
    if (tagName === "br" || tagName === "hr")
      return h[tagName].attrs(attributes(node));
    if (tagName === "input")
      return h.input
        .attrs(attributes({ ...node, properties: { type: "checkbox" } }))
        .attr("disabled", "")
        .checked(properties.checked === true);

    const attrs = attributes(node);
    const content = tables.has(tagName)
      ? node.children.filter(
          (child) => child.type !== "text" || child.value.trim()
        )
      : node.children;
    if (tagName === "a") {
      if (String(properties.href ?? "").startsWith("#")) {
        delete attrs["aria-describedby"];
        const label = node.children.map(text).join("");
        if (properties.dataFootnoteRef !== undefined && label)
          attrs["aria-label"] = "Footnote " + label;
      } else {
        attrs.target = "_blank";
        attrs.rel = "noreferrer";
      }
    }
    return h[tagName as "div"].attrs(attrs).children(content.map(draw));
  }

  return draw;
}

export const Rich = Html.component({
  name: "Rich",
  props: RichProps,
  model: Schema.Struct({}),
  message: RichMessage,
  events: RichEvents,
}).make({
  init: () => ({}),
  update: {
    RequestedAskPlayground: ($, { playground }) =>
      $.emit(RichEvents.RequestedAsk({ id: $.props.id, playground })),
    RequestedJumpPlayground: ($, { target, visible }) =>
      $.emit(RichEvents.RequestedJump({ target, visible })),
  },
  view: (h) => {
    const { id, text: markdown, level, theme, links } = h.props;
    return h.div
      .class(h.props.class)
      .attr("role", level === undefined ? undefined : "heading")
      .attr("aria-level", level === undefined ? undefined : String(level))
      .children(parse(id, markdown).children.map(renderer(h, theme, links)));
  },
});
