import { providers, Website } from "@alchemy.run/cloudflare";
import { localState, Stack } from "alchemy";
import { Effect } from "effect";

export default Stack(
  "FolioConnect",
  {
    providers: providers(),
    state: localState(),
  },
  Effect.gen(function* () {
    const site = yield* Website.StaticSite("Connect", {
      name: "folio-connect",
      command: "pnpm build:connect",
      outdir: "connect/dist",
      memo: false,
    });
    return { url: site.url };
  })
);
