import { Effect } from "effect";

import { navigation } from "./navigation.ts";
import { live, verify } from "./verify.ts";

await Effect.runPromise(
  verify("tests/spock/navigation.spock", navigation).pipe(Effect.provide(live))
);
