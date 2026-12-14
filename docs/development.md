# Developing Folio

[Back to setup](../README.md)

## Layout

The design borrows the shared Effect contracts and separate handlers from [RAT Stack](https://github.com/joelhooks/rat-stack). The client uses React and the Atom registry built into `effect/reactivity`.

- `src/domain` contains contracts, tree operations, Markdown import, migration and prompt assembly.
- `src/client/state` holds device-independent session state and actions.
- `src/client/web` binds React to that state and implements the browser view, local persistence and sync.
- `src/cli` contains the Bun commands and macOS LaunchAgent configuration.
- `src/server` contains the CLI runner, HTTP handlers, pairing and the SQLite workspace with its job queue. The root server entry selects local or phone mode.
- `public` holds the manifest, icons, pairing form and network-only service worker. Private responses never enter a service worker cache.

## Checks

`pnpm check` verifies the frozen lockfile, TypeScript, strict Effect diagnostics, type-aware Oxlint and Oxfmt. Lefthook runs this before committing. Use `pnpm fix` for automatic fixes or `pnpm format` for formatting alone. The lint rules use Oxlint correctness checks plus selected Ultracite rules for imports, React hooks and asynchronous code. Effect's unstable API notice is disabled because the pinned built-in Atom and AI APIs are intentional dependencies. Markdown examples are runtime input and retain their source formatting.

Run `pnpm smoke:stress` after building to exercise 500 sessions, 32 levels of replies, storage recovery and the examples in a disposable workspace.

Run `pnpm check`, `pnpm test` and `pnpm build`. For browser tests, install Chromium with `pnpm exec playwright install chromium` or set CHROME to an existing executable. Run `pnpm smoke` and `pnpm smoke:visuals` against a local server using this repo as its project and run `pnpm smoke:phone` and `pnpm smoke:jobs` after building. The phone test needs OpenSSL and uses disposable local HTTPS with two browser contexts. It does not change Tailscale settings. Model requests in the reading workflow are intercepted. Runner tests use fake CLIs with real temporary Git repositories.
