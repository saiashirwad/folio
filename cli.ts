#!/usr/bin/env node
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect } from "effect";
import { Command } from "effect/cli";

import { folio } from "./src/cli/main.ts";

folio.pipe(
  Command.run({ version: "0.1.0" }),
  Effect.provide(NodeServices.layer),
  // Command.run has already rendered the failure.
  (program) => NodeRuntime.runMain(program, { disableErrorReporting: true })
);
