# STATE — open threads

A living, prunable list of what is actually **open**. One line each; link to the note that
has the detail. **Delete a line when the thread closes** — an open-threads file nobody
prunes stops being trusted, and an untrusted one is worse than none.

Wiki: `LLM Wiki/Projects/software-development-factory.md` (Obsidian `[[Projects/software-development-factory]]`).
**Last pruned:** 2026-10-20 (plugin-settings PR; closed merged #4/#5/#6/#8 and closed #1/#3)

## Current state

- `main` at `9433137` (PR #8, 2026-10-18): changelog date for 1.3.0. Last `self-test` on `main` succeeded (2026-10-18).
- `v1` is the moving major tag consumers pin (= v1.3.1 → `9433137`).

## In flight

- This PR (`wip/plugin-settings-2026-10-19`): Superpowers, Ponytail and Forge plugin settings only (`.claude/settings.json`, `.codex/config.toml` from foundry byte-for-byte). Completes the plugin files that docs-only #6 left out. No workflow, tag or release changes.
- [#7](https://github.com/NetNerd-Ventures/forge-ci/pull/7) — AI review as the default review + deploy-gate pattern (draft).

## Open tasks

- `scripts/cross-model-review.mjs` reads only `<base>:CLAUDE.md` as project rules. Repos
  whose CLAUDE.md is now just `@AGENTS.md` (loom, council, and the context PRs) hand the
  reviewer an empty rule set. Needs a script change (read AGENTS.md, or follow the `@`
  import) in a separate PR.

## Waiting on someone

- Andy: merge go for this PR; ship go for #7.
