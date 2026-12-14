# Folio development

Before each feature pass, ask a fresh Claude Fable subagent to review the current code, clean up concrete problems, and verify the existing behavior. Wait for the cleanup and verification report before starting any feature edits, including delegated edits. Report unavailable checks or providers explicitly.

Use Effect first. Keep schemas and tree operations in the domain layer, reusable state in Effect's built-in Atom registry, and browser or CLI work in the corresponding adapters. Prefer an existing contract or direct function when extending a feature.

Verify with `pnpm check`, `pnpm test`, `pnpm build`, and the relevant browser workflows in [README.md](README.md). Exercise the user-visible behavior and its failure states. Avoid new abstractions without a concrete use.
