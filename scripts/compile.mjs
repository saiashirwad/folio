import { readdirSync } from "node:fs";
import { resolve } from "node:path";

import { build } from "bun";

// Include only the public build output. Bun stores file imports in the executable.
const files = readdirSync("dist", { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile())
  .map((entry) =>
    resolve(entry.parentPath, entry.name).slice(resolve("dist").length + 1)
  )
  .sort();
if (!files.includes("index.html")) throw Error("Build the web app first");
const imports = files.map(
  (name, i) =>
    `import a${i} from ${JSON.stringify(resolve("dist", name))} with {type:"file"};`
);
const entries = files.map((name, i) => `[${JSON.stringify(name)},a${i}]`);
await build({
  entrypoints: ["cli.ts"],
  compile: { outfile: "release/folio" },
  plugins: [
    {
      name: "folio-assets",
      setup(builder) {
        builder.onLoad({ filter: /\/src\/server\/assets\.ts$/ }, () => ({
          contents: [
            ...imports,
            `export const assets = new Map([${entries.join(",")}]);`,
          ].join("\n"),
          loader: "js",
        }));
      },
    },
  ],
});
