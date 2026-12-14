// Effect UI marks its whole API experimental.
// @effect-diagnostics experimentalApiUsage:off
import { Mount, Subscription, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Effect, Schema, Stream } from "effect";
import { ChartNoAxesCombined, Code2 } from "lucide";

import { themeSvg } from "../../../domain/svg.ts";
import { cache } from "./cache.ts";
import { Palette } from "./contract.ts";
import { Highlight, icon, ObservePaper } from "./dom.ts";

const drawings = cache<string>(4_000_000, (svg) => svg.length);

// Uncolored output, so a theme change never draws again.
function pele(source: string) {
  const hit = drawings.get(source);
  if (hit !== undefined) return Effect.succeed(hit);
  return Effect.tryPromise(async () => {
    const { render } = await import("pele");
    return drawings.set(source, render(source).svg);
  });
}

export const CodeMessage = UiSchema.TaggedEnum({
  ClickedToggle: {},
  ObservedPaper: { paper: Schema.String },
  DrewPele: { source: Schema.String, svg: Schema.String },
  FailedDrawing: { source: Schema.String },
});

export const RichCode = Html.component({
  name: "RichCode",
  props: Schema.Struct({
    language: Schema.String,
    source: Schema.String,
    palette: Palette,
  }),
  model: Schema.Struct({
    raw: Schema.Boolean,
    paper: Schema.NullOr(Schema.String),
    // Both remember their source, so an edited diagram starts over.
    drawn: Schema.NullOr(
      Schema.Struct({ source: Schema.String, svg: Schema.String })
    ),
    failed: Schema.NullOr(Schema.String),
  }),
  message: CodeMessage,
}).make({
  init: () => ({ raw: false, paper: null, drawn: null, failed: null }),
  update: {
    // Coming back to a failed diagram tries it again.
    ClickedToggle: ($) => $.evolve({ raw: !$.model.raw, failed: null }),
    ObservedPaper: ($, { paper }) => $.evolve({ paper }),
    DrewPele: ($, drawn) =>
      $.evolve({ drawn: { source: drawn.source, svg: drawn.svg } }),
    FailedDrawing: ($, { source }) => $.evolve({ failed: source }),
  },
  subscriptions: ({ model, props }) => [
    props.language === "mermaid" &&
      !model.raw &&
      model.drawn?.source !== props.source &&
      model.failed !== props.source &&
      Subscription.make("rich/pele", [props.source], ([source]) =>
        Stream.fromEffect(
          Effect.match(pele(source), {
            onFailure: () => CodeMessage.FailedDrawing({ source }),
            onSuccess: (svg) => CodeMessage.DrewPele({ source, svg }),
          })
        )
      ),
  ],
  view: (h, model) => {
    const { language, source, palette } = h.props;
    const diagram = language === "mermaid" || language === "svg";
    const plain = h.figure.class("rich", diagram && !model.raw && "drawing");
    const figure = diagram
      ? plain.onMount(
          ObservePaper().pipe(
            Mount.map((paper) => CodeMessage.ObservedPaper({ paper }))
          )
        )
      : plain;
    function drawing(paper: string) {
      if (model.failed === source)
        return [
          h.small("Couldn’t draw this diagram. Showing its source."),
          h.pre.children(h.code(source)),
        ];
      // Keep both hand-authored and Pele-generated SVG outside the app DOM.
      const markup =
        language === "svg"
          ? source
          : model.drawn?.source === source
            ? model.drawn.svg
            : undefined;
      if (markup === undefined) return h.small("Drawing diagram…");
      return h.img
        .attr("class", language === "svg" ? undefined : "mermaid")
        .attr(
          "alt",
          language === "svg" ? "SVG illustration" : "Mermaid diagram"
        )
        .on("error", CodeMessage.FailedDrawing({ source }))
        .attr(
          "src",
          "data:image/svg+xml;charset=utf-8," +
            encodeURIComponent(themeSvg(markup, palette, paper).toWellFormed())
        );
    }
    return figure.children(
      diagram && !model.raw && model.paper !== null && drawing(model.paper),
      (model.raw || !diagram) &&
        h.pre.children(
          // Keyed, so what the mount writes never ends up under other content.
          h.code.key("highlight").onMount(Highlight({ language, source }))
        ),
      diagram &&
        h.button
          .attr("type", "button")
          .on("click", CodeMessage.ClickedToggle())
          .children(
            model.raw
              ? icon(h, "chart-no-axes-combined", ChartNoAxesCombined)
              : icon(h, "code-xml", Code2),
            model.raw
              ? language === "mermaid"
                ? "Diagram"
                : "Preview"
              : "Source"
          )
    );
  },
});
