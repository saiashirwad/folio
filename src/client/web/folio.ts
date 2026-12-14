import { Context } from "effect";

import type { Store } from "../state/store.ts";

// The open project's store. main.ts provides it once, so sync and jobs outlive
// whatever the reader is showing.
export class Folio extends Context.Service<Folio, Store>()("folio/Folio") {}
