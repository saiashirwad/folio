import { brotliCompressSync, gzipSync } from "node:zlib";

import { defineConfig } from "vite";

// Check the modules that actually ship, including lazy chunks. Development
// tools such as Alchemy can independently depend on React type declarations.
export default defineConfig({
  plugins: [
    {
      name: "folio-client-dependencies",
      apply: "build",
      generateBundle(_, bundle) {
        for (const output of Object.values(bundle)) {
          if (output.type !== "chunk") continue;
          for (const id of output.moduleIds) {
            const path = id.replaceAll("\\", "/");
            if (
              /\/node_modules\/(?:react|react-dom|react-markdown|lucide-react)\//.test(
                path
              ) ||
              /\/effect\/(?:src|dist)\/reactivity\/Atom(?:Registry)?\./.test(
                path
              )
            )
              this.error(
                "Unexpected client dependency in " + output.fileName + ": " + id
              );
          }
        }
      },
    },
    {
      // Paired phones download these. Compress once here, at full strength,
      // so neither Node nor the standalone binary repeats it per request.
      name: "folio-compressed-assets",
      apply: "build",
      enforce: "post",
      generateBundle: {
        order: "post",
        handler(_, bundle) {
          for (const output of Object.values(bundle)) {
            if (!/\.(js|css)$/.test(output.fileName)) continue;
            const source = Buffer.from(
              output.type === "chunk" ? output.code : output.source
            );
            if (source.length < 1024) continue;
            for (const [end, pack] of [
              [".br", brotliCompressSync],
              [".gz", gzipSync],
            ] as const)
              this.emitFile({
                type: "asset",
                fileName: output.fileName + end,
                source: pack(source),
              });
          }
        },
      },
    },
  ],
});
