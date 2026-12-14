// Effect UI marks its whole API experimental.
// @effect-diagnostics experimentalApiUsage:off
import { UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Schema } from "effect";
import { ImageDown, ImageOff } from "lucide";

import { imagePath } from "../../../domain/markdown.ts";
import { icon } from "./dom.ts";

// A project path loads through the host. An HTTPS address waits for the reader. Nothing else loads.
export function imageSource(src: string) {
  if (URL.canParse(src)) {
    const url = new URL(src);
    return url.protocol === "https:"
      ? { src: url.href, host: url.hostname }
      : undefined;
  }
  if (!src || src.startsWith("/")) return;
  return { src: "/image?path=" + encodeURIComponent(imagePath(src)) };
}

export const ImageMessage = UiSchema.TaggedEnum({
  ClickedLoad: {},
  FailedLoad: {},
});

export const InlineImage = Html.component({
  name: "RichImage",
  props: Schema.Struct({
    src: Schema.String,
    alt: Schema.String,
    title: Schema.optional(Schema.String),
  }),
  // Both remember the address they apply to, so an edited address starts over.
  model: Schema.Struct({ allowed: Schema.String, failed: Schema.String }),
  message: ImageMessage,
}).make({
  init: () => ({ allowed: "", failed: "" }),
  update: {
    ClickedLoad: ($) => $.evolve({ allowed: $.props.src }),
    FailedLoad: ($) => $.evolve({ failed: $.props.src }),
  },
  view: (h, model) => {
    const { src, alt, title } = h.props;
    const image = imageSource(src);
    if (!image || model.failed === src)
      return h.span
        .class("image")
        .attr("title", src || undefined)
        .children(
          icon(h, "image-off", ImageOff),
          alt ? alt + " (image unavailable)" : "Image unavailable"
        );
    if (image.host && model.allowed !== src)
      return (
        h.button
          .attr("type", "button")
          .class("image")
          .attr("title", image.src)
          // A linked image must not follow its link when the reader asks to see it.
          .on("click", ImageMessage.ClickedLoad(), { preventDefault: true })
          .children(
            icon(h, "image-down", ImageDown),
            alt || "Image",
            h.small("Load from " + image.host)
          )
      );
    return h.img
      .class("image")
      .attr("loading", "lazy")
      .attr("referrerpolicy", "no-referrer")
      .attr("alt", alt)
      .attr("title", title)
      .on("error", ImageMessage.FailedLoad())
      .attr("src", image.src);
  },
});
