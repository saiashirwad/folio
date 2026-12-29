# Developing Folio

[Back to setup](../README.md)

## Layout

The design borrows the shared Effect contracts and separate handlers from [RAT Stack](https://github.com/joelhooks/rat-stack). The client uses Effect UI. Components own local draft state and emit typed events to the project store.

- `src/domain` contains contracts, tree operations, Markdown import, migration and prompt assembly.
- `src/client/state` holds device-independent session state and actions.
- `src/client/web` binds Effect UI to that state and implements the browser view, local persistence and sync.
- `src/cli` contains the CLI commands, which run on Bun or Node, and the macOS LaunchAgent configuration.
- `src/server` contains the CLI runner, HTTP handlers, pairing and the SQLite workspace with its job queue. The root server entry selects local or phone mode. The workspace stores one row per block and merges each change through an index, so an edit reads and writes only the blocks it names and their ancestor paths. [Migration and rollback](migration.md) covers the move from stored snapshots.
- `public` holds the manifest, icons, pairing form and network-only service worker. Private responses never enter a service worker cache.

## Checks

Run `pnpm spock` for model checking and execution traces before building. Run `pnpm spock:browser` after building and installing Chromium. See [Verifying Folio with Spock](spock.md) for the models, their bounds and how to investigate failures.

GitHub Actions runs `pnpm check`, `pnpm test`, `pnpm build` and the end-to-end browser workflows on each push and pull request, on Linux with the Node and pnpm versions pinned in `.github/workflows/ci.yml`. It has read-only repository access, uses no secrets and deploys nothing.

`pnpm check` verifies the frozen lockfile, TypeScript, strict Effect diagnostics, type-aware Oxlint and Oxfmt. Lefthook runs this before committing. Use `pnpm fix` for automatic fixes or `pnpm format` for formatting alone. Effect UI and AI use experimental and unstable APIs, so those two diagnostics are disabled.

Oxlint combines its correctness checks with selected Ultracite core rules for type-only imports and exports, promise handling, thrown errors and exhaustive switches over tagged events. The floating promise rule allows `node:test` registrations in unit test files because the test runner tracks those promises. Oxfmt uses the Ultracite preset for formatting and import order. Markdown examples are runtime input and retain their source formatting.

Run `pnpm smoke:sync` after building to check migration, conflicts, expired pairing and damaged or full browser storage against disposable servers and browser profiles.

Run `pnpm smoke:stress` after building to exercise 500 sessions, 32 levels of replies, storage recovery and the examples in a disposable workspace.

Run `pnpm check`, `pnpm test` and `pnpm build`. `pnpm test` needs no build or Bun. CLI tests also run under Bun when it is installed. The test that loads a real LaunchAgent is off by default. On macOS, after building, run `FOLIO_TEST_LAUNCHD=1 node --test tests/cli.test.ts` to install, restart and remove a disposable `dev.folio.test.*` service.

Use Effect UI’s `TestHost` and `HtmlPlay` for component events, state and rendering. These tests run in `pnpm test` without Chromium or a build. Use `TestAnimationFrames` for controlled paint timing.

After building, run `pnpm smoke:chrome` for navigation and responsive settings, `pnpm smoke:forms` for caret, composition, focus and selection, and `pnpm smoke:rich` for rendering and sandbox behavior. All three exercise the assembled app.

For browser tests, install Chromium with `pnpm exec playwright install chromium` or set CHROME to an existing executable, then run `pnpm smoke`, `pnpm smoke:visuals`, `pnpm smoke:jobs`, `pnpm smoke:cleanup` and `pnpm smoke:phone` after building. Each starts its own server on an ephemeral port with a disposable SQLite database, so none of them touches a running Folio. Agent requests go to fake CLIs, and a temporary `HOME` and a minimal `PATH` keep your logins and real CLIs out of reach. `tests/disposable.ts` owns that setup: use `disposableFolio` for a whole host, or `tempDir` and `bindLoopback` for the parts, so temporary files are removed on failure and no port is guessed in advance. Set SCREENSHOT to a `.png` path to capture the reading view from `pnpm smoke`, with the highlighted branch saved beside it. The phone test needs OpenSSL and uses disposable local HTTPS with two browser contexts. It does not change Tailscale settings. Runner tests use fake CLIs with real temporary Git repositories.

## Standalone builds

The CLI and server entry points share a scoped Effect service. The local and Tailscale listeners use the same Effect HTTP request handler. Bun compiles the CLI and embeds the files from a clean Vite build.

The build stores a Brotli and a gzip copy beside each script and stylesheet over 1 KB. Only the paired phone listener serves them, and only it compresses JSON and pages per request. The local listener sends everything uncompressed, because compressing a large workspace takes longer than sending it over loopback. Keep secrets out of compressed bodies: the session cookie is sent with an empty response, and pairing codes are served only on the local listener.

Run `pnpm build:binary` with Bun 1.4.5, then `pnpm smoke:binary`. The smoke copies the executable into a temporary folder and gives it only fake agent and Tailscale commands on PATH. To verify launchd on macOS, run `FOLIO_TEST_LAUNCHD=1 FOLIO_TEST_BINARY="$PWD/release/folio" node --test --test-name-pattern="service installs" tests/cli.test.ts`. This uses a temporary label and project.

For an optional short comparison, `pnpm bench:binary` runs three fresh processes per runtime against identical disposable workspaces. Memory samples cover the server process only. OS file caches are shared across launches.

To measure passage selection, run `pnpm bench:selection` after building. It drags a real pointer across a 600-block answer in a disposable workspace and reports how the page kept up during each drag and how soon the passage menu was drawn after release. Set `BLOCKS` for a longer answer, `CPU=4` for a computer four times slower and `RUNS` for the repeats per drag. Compare two builds on the same computer, since the times depend on it.

## Folio Connect

The separate Vite entry in `connect/` builds a static address book. Run `pnpm smoke:connect` to build it and test private navigation, address validation and opt-in device storage. The browser test intercepts the private destination. `pnpm smoke:phone` exercises a real disposable HTTPS gateway and verifies that cross-site launches reuse a paired browser’s strict cookie.

To host a copy, configure Alchemy’s Cloudflare provider for your own account. For a custom domain, set `FOLIO_CONNECT_DOMAIN=folio.example.com` in the local `.env` file using a hostname in your Cloudflare zone. Leave it unset for a workers.dev deployment. Run `pnpm deploy:connect`. The production stack manages a Worker named `folio-connect` and keeps deployment state locally under `.alchemy/`. Keep that directory private and retain it across deployments. Only `connect/dist` is published. The public site needs no Folio backend, database or API keys. Set `FOLIO_CONNECT_URL` to the published HTTPS URL with a trailing slash when running `pnpm smoke:connect` to verify the deployed site.
