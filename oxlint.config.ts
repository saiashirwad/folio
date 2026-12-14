import { defineConfig } from "oxlint";
import core from "ultracite/oxlint/core";

// Use the RAT Stack rules that cover module boundaries and async correctness.
// Leave whitespace, import order and wrapping to Oxfmt.
export default defineConfig({
  plugins: [...core.plugins, "react"],
  ignorePatterns: [
    ...core.ignorePatterns,
    "dist/**",
    "connect/dist/**",
    ".alchemy/**",
    "node_modules/**",
  ],
  options: { typeAware: true },
  categories: { correctness: "error" },
  rules: {
    "import/no-cycle": core.rules["import/no-cycle"],
    "import/no-duplicates": core.rules["import/no-duplicates"],
    "typescript/await-thenable": core.rules["typescript/await-thenable"],
    "typescript/ban-ts-comment": core.rules["typescript/ban-ts-comment"],
    "typescript/no-explicit-any": core.rules["typescript/no-explicit-any"],
    "typescript/no-floating-promises":
      core.rules["typescript/no-floating-promises"],
    "typescript/no-misused-promises":
      core.rules["typescript/no-misused-promises"],
    "no-shadow": "error",
    "no-async-promise-executor": "error",
    "no-debugger": "error",
    "no-promise-executor-return": "error",
    "react/rules-of-hooks": "error",
    "react/exhaustive-deps": "error",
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
