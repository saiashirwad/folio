import { Effect } from "effect";

import { navigation } from "./navigation.ts";
import { passage } from "./passage.ts";
import { review } from "./review.ts";
import { live, verify } from "./verify.ts";
import { writing } from "./writing.ts";

await Effect.runPromise(
  Effect.gen(function* () {
    yield* verify("tests/spock/navigation.spock", navigation);
    yield* verify("tests/spock/passage.spock", Effect.promise(passage));
    yield* verify("tests/spock/review.spock", Effect.promise(review));
    yield* verify("tests/spock/writing.spock", Effect.promise(writing));
  }).pipe(Effect.provide(live))
);
