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
  ],
});
