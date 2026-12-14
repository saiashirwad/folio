# Folio development

Review and verify existing behavior before feature work. Only request Claude Fable when the user explicitly asks.

Use Effect first. Keep schemas and tree operations in the domain layer, reusable state in Effect's built-in Atom registry, and browser or CLI work in the corresponding adapters. Prefer an existing contract or direct function when extending a feature.

Verify with `pnpm check`, `pnpm test`, `pnpm build`, and the relevant browser workflows in [README.md](README.md). Exercise the user-visible behavior and its failure states. Avoid new abstractions without a concrete use.
