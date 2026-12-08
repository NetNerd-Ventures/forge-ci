# STATE — open threads

A living, prunable list of what is actually **open**. One line each; link to the note that
has the detail. **Delete a line when the thread closes** — an open-threads file nobody
prunes stops being trusted, and an untrusted one is worse than none.

Wiki: `LLM Wiki/Projects/software-development-factory.md` (Obsidian `[[Projects/software-development-factory]]`).
**Last pruned:** 2026-12-08 (#7, #9 closed; #12 released as v1.3.3; #15 merged; public-release work)

## Current state

- `main` at `048733a` (#12). `v1` = `v1.3.3` = `048733a`.
- Going public (Andy, 2026-12-08): audit done; MIT license + example.com fixtures in
  [#15](https://github.com/NetNerd-Ventures/forge-ci/pull/15). Repo still private.

## In flight

- `wip/public-checkout` (plan `docs/plans/2026-12-08-public-checkout.md`): the four
  `.forge-ci/` checkouts use the caller's `GITHUB_TOKEN`, no App token; README "Public
  repo, any organization". Proposed 1.4.0. Merge and move `v1` only **after** the repo is
  public, or NetNerd callers' drift/review/migrate/deploy-status checkouts fail.
- [#14](https://github.com/NetNerd-Ventures/forge-ci/pull/14): opt-in fail-closed
  cross-model review (CMD-016, v1.3.4 proposed). Draft.

## Closed (checked via `gh pr view`)

- [#1](https://github.com/NetNerd-Ventures/forge-ci/pull/1) — closed unmerged
  2026-10-18 20:12 UTC. Andy: superseded; gitleaks already in gates in v1.3.0.
- [#3](https://github.com/NetNerd-Ventures/forge-ci/pull/3) — closed unmerged
  2026-10-18 18:33 UTC. Andy: superseded by [#6](https://github.com/NetNerd-Ventures/forge-ci/pull/6)
  (AGENTS.md context files, merged).
- [#4](https://github.com/NetNerd-Ventures/forge-ci/pull/4) — merged 2026-10-18
  18:37 UTC by Andy (`open-pr` drafts by default).
- [#5](https://github.com/NetNerd-Ventures/forge-ci/pull/5) — merged 2026-10-18
  18:40 UTC by Andy (gates `pnpm-version` + drift pnpm setup).
- [#10](https://github.com/NetNerd-Ventures/forge-ci/pull/10) — merged 2026-10-20
  12:10 PM ET by Andy (`68c0667`).
- [#11](https://github.com/NetNerd-Ventures/forge-ci/pull/11) — merged 2026-10-20
  16:41 UTC (`21ae0bd`), released as `v1.3.2`.

- [#7](https://github.com/NetNerd-Ventures/forge-ci/pull/7), [#9](https://github.com/NetNerd-Ventures/forge-ci/pull/9) — closed
  unmerged 2026-12-08 (stale; plugins are on at user scope). [#12] merged, released `v1.3.3`.

## Open tasks

- `scripts/cross-model-review.mjs` reads only `<base>:CLAUDE.md` as project rules. Repos
  whose CLAUDE.md is now just `@AGENTS.md` (loom, council, and these context PRs) hand the
  reviewer an empty rule set. Needs a script change (read AGENTS.md, or follow the `@`
  import) in a separate PR.

## Waiting on someone

- Andy: merge #15, make the repo public (wiki off), then merge `wip/public-checkout`,
  tag `v1.4.0`, move `v1`.
- Andy: xAI credits / spending limit for the review key.
