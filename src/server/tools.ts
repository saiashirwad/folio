import { randomUUID } from "node:crypto";
import { createServer } from "node:http";

import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import { Effect, Layer, Schema } from "effect";
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai";
import { HttpRouter, HttpServer } from "effect/http";
import { render } from "pele";

import { fencedCode } from "../domain/markdown.ts";
import { diagramInstruction, visualInstruction } from "../domain/prompt.ts";

const source = Schema.NonEmptyString.check(Schema.isMaxLength(150000));
const visuals = Toolkit.make(
  Tool.make("visual_style", {
    description:
      "Get Folio’s design guidance before creating HTML, canvas or SVG visuals.",
    parameters: Tool.EmptyParams,
    success: Schema.String,
  })
    .annotate(Tool.Readonly, true)
    .annotate(Tool.OpenWorld, false),
  Tool.make("render_html", {
    description:
      "Insert an interactive visual in the answer. Supply a responsive self-contained HTML fragment with inline CSS and JavaScript. No network, parent access or storage. Follow visual_style.",
    parameters: Schema.Struct({ html: source }),
    success: Schema.String,
  })
    .annotate(Tool.Readonly, true)
    .annotate(Tool.OpenWorld, false),
  Tool.make("render_mermaid", {
    description: diagramInstruction + " Supply raw Mermaid without fences.",
    parameters: Schema.Struct({ diagram: source }),
    success: Schema.String,
    failure: Schema.String,
  })
    .annotate(Tool.Readonly, true)
    .annotate(Tool.OpenWorld, false),
  Tool.make("show_image", {
    description:
      "Insert an existing project-relative raster image or a known HTTPS image. The reader chooses whether to load remote images.",
    parameters: Schema.Struct({
      src: Schema.NonEmptyString.check(Schema.isMaxLength(4096)),
      alt: Schema.NonEmptyString.check(Schema.isMaxLength(512)),
    }),
    success: Schema.String,
    failure: Schema.String,
  })
    .annotate(Tool.Readonly, true)
    .annotate(Tool.OpenWorld, false)
);
export const visualNames = Object.keys(visuals.tools);

// One loopback endpoint per request. Nothing is written to disk or shared with sibling replies.
export function withTools<A extends { text: string }, E, R>(
  invoke: (url: string) => Effect.Effect<A, E, R>
) {
  const path = `/folio/${randomUUID()}` as const;
  const blocks = new Map<string, string>();
  const insert = (markdown: string) =>
    Effect.sync(() => {
      const marker = `[[folio-${blocks.size + 1}]]`;
      blocks.set(marker, markdown);
      return `Place ${marker} on its own line in your final answer. Do not repeat the source.`;
    });
  const handlers = visuals.toLayer({
    visual_style: () => Effect.succeed(visualInstruction),
    render_html: ({ html }) => insert(fencedCode("html-live", html)),
    render_mermaid: ({ diagram }) =>
      Effect.try({
        try: () => render(diagram),
        catch: () =>
          "Pele could not parse this diagram. Correct the Mermaid syntax and retry.",
      }).pipe(Effect.flatMap(() => insert(fencedCode("mermaid", diagram)))),
    show_image: ({ src, alt }) => {
      if (
        /^[\\/]|[<>\r\n]/.test(src) ||
        (URL.canParse(src) && new URL(src).protocol !== "https:")
      )
        return Effect.fail("Use a project-relative path or HTTPS URL.");
      return insert(
        "![" +
          alt.replace(/[\r\n]/g, " ").replace(/[\\[\]]/g, "\\$&") +
          "](<" +
          src +
          ">)"
      );
    },
  });
  const mcp = McpServer.layerHttp({
    name: "folio",
    version: "1.0.0",
    path,
    protocols: [
      McpProtocol.v2025_11_25,
      McpProtocol.v2025_06_18,
      McpProtocol.v2025_03_26,
    ],
    registrations: McpServer.toolkit(visuals).pipe(Layer.provide(handlers)),
  });
  const server = HttpRouter.serve(mcp, {
    disableLogger: true,
    disableListenLog: true,
  }).pipe(
    Layer.provideMerge(
      NodeHttpServer.layerServer(() => createServer(), {
        host: "127.0.0.1",
        port: 0,
      })
    )
  );
  // Finish binding before interruption can close the scope. Closing a pending
  // Node listen otherwise leaves an orphaned listener when the bind completes.
  return Effect.gen(function* () {
    const context = yield* Effect.uninterruptible(Layer.build(server));
    const address = yield* HttpServer.addressFormattedWith(Effect.succeed).pipe(
      Effect.provide(context)
    );
    return yield* invoke(address + path);
  }).pipe(
    Effect.scoped,
    Effect.map((result) => {
      // Resolve each marker once, without interpreting markers inside the inserted source.
      let text = result.text.replace(/\[\[folio-\d+\]\]/g, (marker) => {
        const block = blocks.get(marker);
        if (!block) return marker;
        blocks.delete(marker);
        return "\n\n" + block + "\n\n";
      });
      for (const block of blocks.values()) text += "\n\n" + block;
      return { ...result, text: text.trim() };
    })
  );
}
