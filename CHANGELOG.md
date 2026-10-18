# Changelog

## Unreleased (proposed 1.3.0)
- `open-pr.yml`: new `ready-for-review` input (default `false`). PRs now always open as drafts unless the caller sets `ready-for-review: true`; `draft-prefix` branches stay drafts either way. The workflow never marks a PR ready.
- `open-pr.yml`: `integration-branch` is optional and defaults to the repo's default branch; an explicit value still wins.
- `open-pr.yml`: `app-id` / `app-private-key` are optional. If either is empty the job logs a `::warning::` naming `FORGE_CI_APP_ID` / `FORGE_CI_APP_PRIVATE_KEY` and skips, instead of a `startup_failure` (missing required input/secret) or a failed token mint (org secret not shared with the repo).
- `open-pr.yml`: `.github/pull_request_template.md` is optional; without it the PR body is a minimal line plus the migrations list and a `::notice::` is logged.
- **Behavior changes:** `auto-merge` now defaults to `false` (was `true`): callers that relied on the default must pass `auto-merge: true`. Non-`draft-prefix` branches now open as drafts (were ready): callers that want ready PRs must pass `ready-for-review: true`.
- Release: tagging v1.3.0 and moving v1 is Andy's call; not done in this PR.

## 1.2.0 — 2026-10-15
- forge-ci is now private. `gates.yml` (drift job), `cross-model-review.yml`, `deploy-status.yml` and `migrate.yml` mint a read-only `forge-ci-app` token scoped to this repo before checking it out; the caller's `GITHUB_TOKEN` cannot read a private repo.
- **Caller change:** `gates.yml`, `cross-model-review.yml` and `deploy-status.yml` take optional `app-id` / `app-private-key` secrets; pass `FORGE_CI_APP_ID` / `FORGE_CI_APP_PRIVATE_KEY` or the forge-ci checkout fails. Optional so a caller not yet updated keeps its other jobs green. `migrate.yml` callers already use `secrets: inherit` and need no change.
- The forge-ci checkouts set `persist-credentials: false`.

## 1.1.4 — 2026-09-21
- `gates / gitleaks`: prints each finding (rule, file, commit, fingerprint) with the secret value redacted; previously a red gate said only `leaks found: N`.

## 1.1.3 — 2026-09-20
- `check-migration-drift.cjs`: no gap scan for timestamp-numbered migrations (Supabase CLI `YYYYMMDDHHMMSS_name.sql`); it previously tried to enumerate ~1e13 gaps and crashed with `RangeError: Invalid string length`.

## 1.1.2 — 2026-09-20
- `migrate.sh`: rejects a `DATABASE_URL` that is not a `postgresql://` URI (quoted or prefixed secret values) instead of letting psql fall back to the local socket.

## 1.1.1 — 2026-09-20
- `apply-rulesets.sh --no-merge-queue`: private repos on non-Enterprise plans; single-tier without a queue drops the approval requirement (solo humans cannot approve their own PRs).

## 1.1.0 — 2026-09-19
- `gates.yml`: pnpm support (pnpm/action-setup pinned, frozen lockfile, pnpm cache).
- `migrate.yml`: workflow_dispatch bootstrap=true seeds _migration_log via migrate.sh --bootstrap.

## 1.0.0 — 2026-09-18
- `gates.yml`: typecheck, unit tests, migration drift check, gitleaks and actionlint as `gates / <job>` check runs.
- `open-pr.yml`: opens/refreshes the feature-branch→integration-branch PR and manages draft/auto-merge state.
- `cross-model-review.yml`: posts one sticky PR comment from a vendor that did not write the change; required in two-tier, advisory in single-tier.
- `migrate.yml`: applies pending Supabase migrations and updates the ledger, reading environment-scoped `DATABASE_URL` via `secrets: inherit`.
- `deploy-status.yml`: waits for the matching Vercel deployment per project and opens/closes a failure issue.
- `promote.yml`: opens the staging→production PR (two-tier only).
- `scripts/apply-rulesets.sh`: renders and applies branch rulesets for two-tier and single-tier modes, idempotently.
- `scripts/check-migration-drift.cjs`, `scripts/migrate.sh`, `scripts/cross-model-review.mjs`, `scripts/wait-for-vercel-deploy.cjs`: the scripts the workflows above run.
- `rulesets/integration.json`, `rulesets/production.json`: branch ruleset templates.
- `test/fixtures/consumer-two-tier/`, `test/fixtures/consumer-single-tier/`: canonical caller examples for both modes, linted by `test/run.sh` and actionlint on every push.
- `test/test_hygiene.sh`: extraction hygiene checks (no source-project leftovers, both fixture modes present, no event data inside `run:` blocks).
- Extracted from LolliForce `andy/pipeline` (2026-09-18).
