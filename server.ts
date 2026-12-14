import { resolve } from "node:path";

import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import { Effect } from "effect";

import { serveProject } from "./src/server/serve.ts";
const port = Number(process.env.PORT || 4317);
serveProject(
  resolve(process.env.FOLIO_PROJECT || process.cwd()),
  port,
  process.argv.includes("--phone")
).pipe(
  Effect.catch((error) =>
    Effect.sync(() => {
      console.error(
        "Could not start Folio at http://127.0.0.1:" +
          port +
          ": " +
          error.message
      );
      process.exitCode = 1;
    })
  ),
  NodeRuntime.runMain
);
