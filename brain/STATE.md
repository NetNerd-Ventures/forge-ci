# STATE — open threads

A living, prunable list of what is actually **open**. One line each; link to the note that
has the detail. **Delete a line when the thread closes** — an open-threads file nobody
prunes stops being trusted, and an untrusted one is worse than none.

Wiki: `LLM Wiki/Projects/software-development-factory.md` (Obsidian `[[Projects/software-development-factory]]`).
**Last pruned:** 2026-10-20 (cross-model-review cache-off follow-up)

## Current state

- `main` at `68c0667` (PR #10, merged 2026-10-20): pnpm detect + `pnpm/action-setup`
  in `cross-model-review.yml`, plus `package-manager-cache: false` on migrate
  and deploy-status. Security BLOCKED #10 (HIGH): the review job holds vendor
  API keys and must not install pnpm from the PR `packageManager` field.
- `v1` is still at `9433137` (= v1.3.1). Do not move it in this PR.

## In flight

- [#11](https://github.com/NetNerd-Ventures/forge-ci/pull/11)
  (`wip/fix-cross-model-review-pnpm-noversion`): fix-forward from #10
  (FDY-008). Drop detect/`pnpm/action-setup`/`pnpm-version` from
  `cross-model-review.yml`; one `setup-node` with `package-manager-cache:
  false` and no cache. Lockfile-only pnpm fixture proves setup does not
  depend on pnpm. Keep migrate/deploy-status cache-off. Draft; do not merge
  or move `v1`.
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

- Andy: merge go for this follow-up (then cut `v1.3.2` and move `v1`) so
  callers pick up cache-off without the #10 install-pnpm path.
