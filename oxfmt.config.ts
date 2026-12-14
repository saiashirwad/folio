import { defineConfig } from "oxfmt";
import ultracite from "ultracite/oxfmt";

export default defineConfig({
  ...ultracite,
  ignorePatterns: [
    ...ultracite.ignorePatterns,
    "dist/**",
    "connect/dist/**",
    ".alchemy/**",
    "node_modules/**",
    "pnpm-lock.yaml",
    "src/client/web/examples/*.md",
  ],
});
