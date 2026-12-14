import { providers, Website } from "@alchemy.run/cloudflare";
import { localState, Stack } from "alchemy";
import { Config, Effect } from "effect";

export default Stack(
  "FolioConnect",
  {
    providers: providers(),
    state: localState(),
  },
  Effect.gen(function* () {
    const domain = yield* Config.String("FOLIO_CONNECT_DOMAIN").pipe(
      Config.withDefault("")
    );
    const site = yield* Website.StaticSite("Connect", {
      name: "folio-connect",
      ...(domain ? { domain } : {}),
      command: "pnpm build:connect",
      outdir: "connect/dist",
      memo: false,
    });
    return { url: site.url };
  })
);
