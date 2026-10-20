# STATE — open threads

A living, prunable list of what is actually **open**. One line each; link to the note that
has the detail. **Delete a line when the thread closes** — an open-threads file nobody
prunes stops being trusted, and an untrusted one is worse than none.

Wiki: `LLM Wiki/Projects/software-development-factory.md` (Obsidian `[[Projects/software-development-factory]]`).
**Last pruned:** 2026-10-20 (cross-model-review pnpm setup PR)

## Current state

- `main` at `9433137` (PR #8, 2026-10-18): changelog date for 1.3.0. Last
  merged workflow change is #5 (gates `pnpm-version` + drift pnpm setup).
- `v1` is the moving major tag consumers pin (= v1.3.0). Do not move it in
  this PR.

## In flight

- [#10](https://github.com/NetNerd-Ventures/forge-ci/pull/10)
  (`wip/fix-cross-model-review-pnpm`): `cross-model-review.yml` detects
  pnpm from the caller checkout and runs `pnpm/action-setup` before
  `setup-node`. Same class of bug as gates drift (`Unable to locate
  executable file: pnpm`). Also `package-manager-cache: false` on migrate
  and deploy-status (tiny, same no-install auto-cache failure). Draft; do
  not merge or move `v1`.
- [#9](https://github.com/NetNerd-Ventures/forge-ci/pull/9) — Superpowers,
  Ponytail and Forge plugin settings (draft).
- [#7](https://github.com/NetNerd-Ventures/forge-ci/pull/7) — AI review as
  the default review + deploy-gate pattern (draft).

## Open tasks

- `scripts/cross-model-review.mjs` reads only `<base>:CLAUDE.md` as project rules. Repos
  whose CLAUDE.md is now just `@AGENTS.md` (loom, council, and these context PRs) hand the
  reviewer an empty rule set. Needs a script change (read AGENTS.md, or follow the `@`
  import) in a separate PR.

## Waiting on someone

- Andy: ship go for this PR (merge, then cut `v1.x.y` and move `v1`) so
  Foundry's `@v1` pin picks up the pnpm setup fix with no caller change.
