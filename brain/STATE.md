# STATE — open threads

A living, prunable list of what is actually **open**. One line each; link to the note that
has the detail. **Delete a line when the thread closes** — an open-threads file nobody
prunes stops being trusted, and an untrusted one is worse than none.

Wiki: `LLM Wiki/Projects/software-development-factory.md` (Obsidian `[[Projects/software-development-factory]]`).
**Last pruned:** 2026-12-12 (#14 merged; 1.7.0 release)

## Current state

- Public since 2026-12-08 (wiki off), MIT. Any GitHub organization can call the workflows;
  checkout uses the caller's `GITHUB_TOKEN`, the App only in `open-pr.yml` / `promote.yml`.
- 1.4.0 = #15 (license), #17 (public checkout), #16 (review keys optional, same-vendor
  review only with exactly one key). Released 2026-12-08 as `v1.4.0`.
- 1.5.0 = #20 (handoff deploy target: `deployment-status.yml`, promote
  `require-staging-deployment`), #21 (review rules follow the `@AGENTS.md` import).
  Released 2026-12-09 as `v1.5.0`.
- 1.5.1 = #23 (`deploy-status.yml` tolerates a concurrent `deploy-failure` label creation).
  Released 2026-12-09 as `v1.5.1`.
- 1.6.0 = #26 (review model tiers: OpenAI `gpt-6.1-terra` for ordinary changes,
  `gpt-6.1-sol` for risky or large ones). Released 2026-12-12 as `v1.6.0`.
- 1.6.1 = #25 (review crops unchanged text on long lines before the size cap).
  Released 2026-12-12 as `v1.6.1`.
- 1.7.0 = #14 (opt-in `fail-closed` review, `override-allowlist`; always on: `config-path`
  from base, sticky comment only from `github-actions[bot]`). Released 2026-12-12 as `v1.7.0`.

## In flight

- `fix/anthropic-review-max-tokens` (local, not pushed): Anthropic review streams with a 64000
  output limit. Not yet run against the live API; after release, confirm a ~150 KB diff ends
  `end_turn` and read the logged token usage.
- 1.5.0 live gate (human): on a handoff consumer, touched units go green `READY <url>`,
  a failed deploy goes red with its log URL, untouched units show `SKIPPED`. Before using
  `require-staging-deployment: true`, `forge-ci-app` needs *Deployments: read*.
- 1.6.0 live check (human): on the first consumer PR after `v1` moves, the sticky comment
  names `gpt-6.1-terra` for an ordinary change and `gpt-6.1-sol` for one touching auth or
  workflows.
- `test_open_pr.sh` / `test_apply_rulesets.sh`: when `mktemp` fails they run their fixture
  git commands in the caller's checkout (stray commits and branches, seen 2026-12-12 in a
  sandbox). Needs a guard.
- 1.7.0 open items (fail-closed, #14): live canary for the draft name and the credential-less
  fetch (S-F14-6); Andy decides the agent-acts-as-andybass gap for `override-allowlist`.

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
- [#15](https://github.com/NetNerd-Ventures/forge-ci/pull/15), [#17](https://github.com/NetNerd-Ventures/forge-ci/pull/17),
  [#16](https://github.com/NetNerd-Ventures/forge-ci/pull/16) — merged 2026-12-08, released as `v1.4.0`.

## Waiting on someone

- Andy: confirm the OpenAI project behind `FORGE_REVIEW_OPENAI_API_KEY` has `gpt-6.1-sol` and `gpt-6.1-terra` access.
- Andy: xAI credits / spending limit for the review key.
- Andy: grant the `forge-ci-app` GitHub App repository permission Deployments: read before
  any caller sets `require-staging-deployment: true`.
- NetNerd-Ventures/forge needs a matching change: a `deploy.target: vercel | handoff`
  setting in `.forge/config.json`, with the generator emitting the handoff caller set and
  the `deploy.yml` stub. Not edited from this session.
