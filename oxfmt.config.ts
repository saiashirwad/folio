import { defineConfig } from "oxfmt";
import ultracite from "ultracite/oxfmt";

export default defineConfig({
  ...ultracite,
  ignorePatterns: [
    ...ultracite.ignorePatterns,
    "dist/**",
    "node_modules/**",
    "pnpm-lock.yaml",
    "src/client/web/examples/*.md",
  ],
});
