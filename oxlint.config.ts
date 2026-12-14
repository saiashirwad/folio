import { defineConfig } from "oxlint";
import core from "ultracite/oxlint/core";

// Use the RAT Stack rules that cover module boundaries, promises and tagged unions.
// Leave whitespace, import order and wrapping to Oxfmt.
export default defineConfig({
  plugins: core.plugins,
  ignorePatterns: core.ignorePatterns,
  options: { typeAware: true },
  categories: { correctness: "error" },
  rules: {
    "import/no-cycle": core.rules["import/no-cycle"],
    "import/no-duplicates": core.rules["import/no-duplicates"],
    "import/no-mutable-exports": core.rules["import/no-mutable-exports"],
    "no-async-promise-executor": core.rules["no-async-promise-executor"],
    "no-debugger": core.rules["no-debugger"],
    "no-promise-executor-return": core.rules["no-promise-executor-return"],
    "no-shadow": core.rules["no-shadow"],
    "promise/no-multiple-resolved": core.rules["promise/no-multiple-resolved"],
    "typescript/await-thenable": core.rules["typescript/await-thenable"],
    "typescript/ban-ts-comment": core.rules["typescript/ban-ts-comment"],
    "typescript/consistent-type-exports":
      core.rules["typescript/consistent-type-exports"],
    "typescript/consistent-type-imports":
      core.rules["typescript/consistent-type-imports"],
    "typescript/no-explicit-any": core.rules["typescript/no-explicit-any"],
    "typescript/no-floating-promises":
      core.rules["typescript/no-floating-promises"],
    "typescript/no-import-type-side-effects":
      core.rules["typescript/no-import-type-side-effects"],
    "typescript/no-misused-promises":
      core.rules["typescript/no-misused-promises"],
    "typescript/only-throw-error": core.rules["typescript/only-throw-error"],
    "typescript/switch-exhaustiveness-check":
      core.rules["typescript/switch-exhaustiveness-check"],
  },
  overrides: [
    {
      files: ["tests/*.test.ts"],
      // node:test registers tests at module scope and owns the returned Promise.
      rules: {
        "typescript/no-floating-promises": [
          "error",
          {
            allowForKnownSafeCalls: [
              { from: "package", package: "node:test", name: "test" },
            ],
          },
        ],
      },
    },
  ],
});
