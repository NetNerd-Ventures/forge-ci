# STATE — open threads

A living, prunable list of what is actually **open**. One line each; link to the note that
has the detail. **Delete a line when the thread closes** — an open-threads file nobody
prunes stops being trusted, and an untrusted one is worse than none.

Wiki: `LLM Wiki/Projects/software-development-factory.md` (Obsidian `[[Projects/software-development-factory]]`).
**Last pruned:** 2026-12-02 (CMD-016 round 4: event cap fails closed; override bound to head SHA)

## Current state

- `main` at `048733a` (#12). `v1` = `v1.3.3` = `048733a` (checked 2026-12-02).
- Cross-model review models (config at `v1`): `claude-opus-5`, `gpt-6.1-sol`, `grok-4.6`.
  v1.3.3 replaced `gpt-6-astra` (403 on Foundry run 40537879681); consumer access to
  `gpt-6.1-sol` is not yet confirmed by a live run. xAI last 403'd on credits/spend limit,
  so a Claude-authored PR may still have no working reviewer.

## In flight

- `task/CMD-016-fail-closed-review`: opt-in `fail-closed` input for cross-model review
  (unknown author fails, draft renamed, merge queue fails; sticky comment must be by
  `github-actions[bot]`). Round 2 (Security S-F14-1..4): unsupported events fail, a push
  removes `review-override`, new `override-allowlist` input, `config-path` read from base,
  PR checkout `persist-credentials: false`. Round 3 (Router option b): that checkout and the
  scoped base fetch apply only under `fail-closed`; flag off = v1.3.3 checkout and plain
  fetch. Under `fail-closed` an empty `override-allowlist` honours no override; flag off
  ignores the allowlist (v1.3.3). Sticky-author check stays always on. Round 4 (fail-closed
  only): a full 10th events page = labeler unknown, no override; an honoured override records
  its head SHA in the sticky comment and counts only at that head. S-F14-4 (`config-path` from
  base, silent fallback to the default when missing) is an accepted always-on change. Draft PR #14; CHANGELOG `1.3.4` proposed, not
  released. Open: live canary for the draft name and the credential-less fetch (S-F14-6);
  Andy decides the agent-acts-as-andybass gap for the allowlist. Next: Andy's
  words naming forge-ci to merge, tag `v1.3.4` and move `v1`. Overlaps draft #7 (script + test).
- [#9](https://github.com/NetNerd-Ventures/forge-ci/pull/9) — Superpowers,
  Ponytail and Forge plugin settings (draft).
- [#7](https://github.com/NetNerd-Ventures/forge-ci/pull/7) — AI review as
  the default review + deploy-gate pattern (draft).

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
- [#12](https://github.com/NetNerd-Ventures/forge-ci/pull/12) — merged 2026-10-27
  17:00 UTC (`048733a`), released as `v1.3.3` (OpenAI reviewer `gpt-6.1-sol`).

## Open tasks

- `scripts/cross-model-review.mjs` reads only `<base>:CLAUDE.md` as project rules. Repos
  whose CLAUDE.md is now just `@AGENTS.md` (loom, council, and these context PRs) hand the
  reviewer an empty rule set. Needs a script change (read AGENTS.md, or follow the `@`
  import) in a separate PR.

## Waiting on someone

- Andy: release words for the CMD-016 PR (merge, tag `v1.3.4`, move `v1`). Nothing is tagged yet.
- Andy: confirm the OpenAI project behind `FORGE_REVIEW_OPENAI_API_KEY` has `gpt-6.1-sol` access.
- Andy: xAI credits / spending limit for the review key.
