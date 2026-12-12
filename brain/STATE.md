# STATE — open threads

A living, prunable list of what is actually **open**. One line each; link to the note that
has the detail. **Delete a line when the thread closes** — an open-threads file nobody
prunes stops being trusted, and an untrusted one is worse than none.

Wiki: `LLM Wiki/Projects/software-development-factory.md` (Obsidian `[[Projects/software-development-factory]]`).
**Last pruned:** 2026-12-12 (review model tiers added)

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

## In flight

- 1.5.0 live gate (human): on a handoff consumer, touched units go green `READY <url>`,
  a failed deploy goes red with its log URL, untouched units show `SKIPPED`. Before using
  `require-staging-deployment: true`, `forge-ci-app` needs *Deployments: read*.
- Review model tiers (`feat/review-model-tiers`, draft PR; plan
  `docs/plans/2026-12-12-review-model-tiers.md`): OpenAI reviews ordinary changes with
  `gpt-6.1-terra` and risky or large ones with `gpt-6.1-sol` (Andy, 2026-12-12: Astra too
  expensive). Unreleased; `v1.6.0` and the `v1` move wait on Andy. Rebases #14 and #25.
- [#14](https://github.com/NetNerd-Ventures/forge-ci/pull/14): opt-in fail-closed
  cross-model review (CMD-016, v1.3.4 proposed). Draft. Conflicts with #16 in
  `scripts/cross-model-review.mjs` (reviewer selection by configured keys); needs a merge
  of `main` before it can land.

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

- Andy: xAI credits / spending limit for the review key.
- Andy: grant the `forge-ci-app` GitHub App repository permission Deployments: read before
  any caller sets `require-staging-deployment: true`.
- NetNerd-Ventures/forge needs a matching change: a `deploy.target: vercel | handoff`
  setting in `.forge/config.json`, with the generator emitting the handoff caller set and
  the `deploy.yml` stub. Not edited from this session.
