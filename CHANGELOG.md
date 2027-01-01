# Changelog

## 1.7.1 — 2027-01-01

- `cross-model-review`: the Anthropic request is streamed, with its own output limit (`anthropicMaxOutputTokens`, 64000, up from 16000) and request timeout (`timeouts.anthropicMs`, 20 minutes), so thinking no longer uses up the limit on large diffs. Job `timeout-minutes` 35 -> 45. An error event, malformed data or a stream that ends before `message_stop` fails as a vendor failure; anything but `end_turn` still fails. The log shows Anthropic's stop reason and token usage. OpenAI, xAI, models, effort, vendor exclusion, diff cap and verdict are unchanged. A consumer `config-path` config without the new keys keeps `maxOutputTokens` and `vendorMs`.

## 1.7.0 — 2026-12-12

#14 (CMD-016). Nothing changes for callers that do not set `fail-closed`, apart from the always-on items below (sticky-comment author, `config-path` from base), none of which changes a pass or fail.

- `cross-model-review.yml`: new input `fail-closed` (boolean, default `false`). When true, a draft PR run is named `cross-model review (draft, not reviewed)`, so the required `review / cross-model review` is never reported by a draft. A `merge_group` run fails instead of passing. The script gets `--fail-closed`.
- `scripts/cross-model-review.mjs --fail-closed`: a change with no AI vendor from config `authors` in its commits (`author vendor unknown`) fails without a model call. `review-override` still passes it.
- `scripts/cross-model-review.mjs` (always on): a runtime assertion before every vendor call that the vendor is not a detected author; `findStickyComment` accepts only a `github-actions[bot]` comment, so a marker comment posted by anyone else is ignored and a fresh one is created.
- `cross-model-review.yml --fail-closed` (round 2, Security S-F14-1/2): a trigger other than `pull_request` or `merge_group` fails in a first `Unsupported event` step. A `synchronize` run removes the `review-override` label, so one override covers one head. New input `override-allowlist` (string, default `''`): when set, the label counts only if the issue events API shows an allowlisted login applied it last; otherwise it is ignored and the comment says who applied it. Round 3: with `fail-closed`, an empty allowlist honours no override (the label is ignored, the events API is not read, the comment says the allowlist is empty); with the flag off the allowlist is not consulted and the label is honoured from anyone, as v1.4.0. The allowlist cannot tell an agent from Andy while agents act as the `andybass` account; that stays Andy's decision. Callers must set the allowlist before making the check required, or the override is disabled.
- `fail-closed` only (round 4, Reviewer nits): the issue-events lookup reads at most 10 pages; a full page 10 means the labeler is unknown and the override is ignored. An honoured override is bound to the PR head: the sticky comment records `<!-- review-override-head: <sha> -->`, and a later run honours the label only at that head (with none recorded, only a `labeled` run binds it). So a push to a draft or a closed PR, which no review run sees, cannot carry an override into the `ready_for_review` or `reopened` run; remove and re-apply the label there. The `synchronize` removal stays.
- Always on (S-F14-4), accepted by Router as an always-on change: `config-path` is read from the base branch (`git show origin/<base>:<path>`), not the PR head; a path missing on base falls back silently to the forge-ci default config (no failure, no warning). No caller sets `config-path` today, so nothing changes for them.
- `fail-closed` only (S-F14-3, round 3): the PR-head checkout sets `persist-credentials: false`; the base `git fetch` gets the token through `GIT_CONFIG_*` env for that one command, masked. With the flag off, the PR-head checkout and the fetch are exactly v1.4.0 (complementary checkout steps; plain `git fetch`). Not exercised by a live run before release.
- New fixture `test/fixtures/consumer-fail-closed/` (the single-tier caller plus `fail-closed: true`). The single-tier and two-tier fixtures are unchanged.
- Rollback: move `v1` back to `v1.6.1`, which stays at `ee9f3cf`.
- Merged with 1.4.0: the always-on "reviewer is not a detected author" assertion skips the one flagged same-vendor case from 1.4.0 (exactly one review key, held by an author).
- Merged with 1.6.0: `review()` takes the model tier after the authorship arguments; the not-an-author assertion runs at both tiers. "Flag off = v1.4.0" above now means flag off = v1.6.1.
- Merged with 1.6.1: no code conflict; long-line cropping (#25) applies with the flag on or off.

## 1.6.1 — 2026-12-12

#25.

- `cross-model-review`: unchanged text on lines over 2000 characters is cropped before the diff size cap (long context lines, and the shared start and end of a removed/added pair, keeping 200 characters of context and a `[N unchanged chars cropped]` mark). A one-word edit to a minified file (built HTML, bundled JS, SVG) no longer reads as "PR too large". Changed text is never hidden: a line rewritten end to end still counts in full against the cap.

## 1.6.0 — 2026-12-12

#26.

- `cross-model-review`: the review model follows the change. New optional `lightModels` (with `lightLookedUp`) and `routing` config: docs/tests-only changes and ordinary code go to a vendor's light model, changes with risky paths or changed lines (auth, permissions, secrets, migrations, SQL, workflows, deploy, infra, webhooks) or a diff over 60 KB to its strong `models` entry. OpenAI's light model is `gpt-6.1-terra` ($1/$5 per M tokens; Sol stays the strong one at $2/$10); xAI and Anthropic keep one model. A fallback vendor keeps the tier. The sticky comment, step summary and `--dry-run` name the tier and why. A config without `lightModels` behaves as before.

## 1.5.1 — 2026-12-09

#23.

- `deploy-status.yml`: when several Vercel projects fail on the production branch at once, a job that loses the race to create the `deploy-failure` label (HTTP 422) now re-reads the label and still files its issue, instead of failing the step with no issue. Same fix `deployment-status.yml` shipped with in 1.5.0. No input or permission change.

## 1.5.0 — 2026-12-09

#20, #21. Deploy targets: repos that deploy themselves (any cloud) can use forge-ci without Vercel or Supabase. forge-ci still never deploys, migrates, or holds cloud credentials.

- No existing caller changes: `deploy-status.yml` and `migrate.yml` are untouched; promote's new inputs default off.
- New `deployment-status.yml` (caller job id `status`): reads the GitHub Deployment the consumer's own deploy workflow posts for the pushed SHA and fails unless it ends `success`. A separate workflow because its caller must grant `deployments: read`, which GitHub checks against the caller's grant at run creation; no secrets, `timeout-minutes` max 55.
- New `scripts/wait-for-github-deployment.cjs` (with `test/_test-wait-for-github-deployment.cjs`). `wait-for-vercel-deploy.cjs` now exports `fetchJson` and `sleepUntil`; no behaviour change.
- `promote.yml`: opt-in `require-staging-deployment` (plus `units`, `staging-environment`) gates the promote on a green staging Deployment per touched unit and lists them in the PR body. The `forge-ci-app` App needs Deployments: read first; job permissions unchanged.
- New fixture `test/fixtures/consumer-handoff/` with a `deploy.yml` stub of the contract; README "Deploy targets" documents it.
- Drift: the offline check accepts Drizzle-style `0000_name.sql` in any `migrations-dir`. `--check-db` still reads the Supabase `_migration_log` ledger only, so handoff consumers must not pass it.
- `cross-model-review`: project rules follow the `@AGENTS.md` import. Each `@AGENTS.md` line in `<base>:CLAUDE.md` is replaced by `<base>:AGENTS.md`, so a pointer CLAUDE.md (import plus Claude-only extras) now gives the reviewer the real rules; a missing CLAUDE.md falls back to AGENTS.md. A base with neither file now reviews with no project rules (it used to fail on `git show`). `--dry-run` prints `rules from:`.

## 1.4.0 — 2026-12-08

The repo is public (wiki off) as of 2026-12-08, so any GitHub organization can call these workflows. #15, #16, #17.

- `gates.yml` (drift job), `cross-model-review.yml`, `migrate.yml`, `deploy-status.yml`: the `.forge-ci/` checkout uses the caller's `GITHUB_TOKEN` instead of minting a `forge-ci-app` token; requires this repo to be public. `app-id` / `app-private-key` stay declared on gates, cross-model-review and deploy-status but are unused. `open-pr.yml` and `promote.yml` still use the App.
- `cross-model-review`: only vendors whose API key is passed are asked. Each of the three keys is optional; at least one is needed. A vendor that did not write the change is preferred; when exactly one key is passed and its vendor wrote the change, it reviews its own change and the comment says "Same-vendor review". With two or more keys, a change claiming every keyed vendor as author fails (trailers are PR-controlled). No key fails the check, and a failing independent vendor does not fall back to the author. `--dry-run` prints the available keys and whether the review is same-vendor.
- MIT license added ahead of making the repo public. Test fixtures in `test/_test-cross-model-review.cjs` use `@example.com` addresses instead of personal ones (#15).

## 1.3.3 — 2026-10-27

- `cross-model-review`: the OpenAI reviewer model is `gpt-6.1-sol` (was `gpt-6-astra`), per Andy. Consumers' OpenAI review key got HTTP 403 "does not have access to model gpt-6-astra" (Foundry run 40537879681). Id looked up 2026-10-27 at developers.openai.com/api/docs/models.

## 1.3.2 — 2026-10-20

Tagged at `21ae0bd` (#11).


- `cross-model-review.yml`: `setup-node` sets `package-manager-cache: false` and does not install pnpm (FDY-008). This job never installs JS deps; setup-node v5 auto-caches from `packageManager` and failed pnpm callers with "Unable to locate executable file: pnpm". #10 (merged) installed pnpm from the PR's `packageManager` field next to the vendor API keys; that is reverted. The unused `pnpm-version` input from #10 is removed. Fixtures `test/fixtures/pnpm-lock-only-caller/` (lockfile, no `packageManager`) and `test/fixtures/pnpm-lock-and-field-caller/` (lockfile plus `packageManager: pnpm@…`) assert setup does not depend on pnpm.
- `migrate.yml` and `deploy-status.yml`: `package-manager-cache: false` on setup-node (same no-install auto-cache failure as gates drift).

## 1.3.1 — 2026-10-18

Tagged at `9433137` (`v1.3.0..v1.3.1` is #8). `v1` still points here.

- `gates / migration drift`: `package-manager-cache: false` on setup-node, fixing the post-step failure on pnpm repos ("No drift detected" then red).
- `CHANGELOG.md`: dated the 1.3.0 entry (released 2026-10-18) and noted that `v1` moved that day.

## 1.3.0 — 2026-10-18
- `open-pr.yml`: new `ready-for-review` input (default `false`). PRs now always open as drafts unless the caller sets `ready-for-review: true`; `draft-prefix` branches stay drafts either way. The workflow never marks a PR ready.
- `open-pr.yml`: `integration-branch` is optional and defaults to the repo's default branch; an explicit value still wins.
- `open-pr.yml`: `app-id` / `app-private-key` are optional. If either is empty the job logs a `::warning::` naming `FORGE_CI_APP_ID` / `FORGE_CI_APP_PRIVATE_KEY` and skips, instead of a `startup_failure` (missing required input/secret) or a failed token mint (org secret not shared with the repo).
- `open-pr.yml`: `.github/pull_request_template.md` is optional; without it the PR body is a minimal line plus the migrations list and a `::notice::` is logged.
- **Behavior changes:** `auto-merge` now defaults to `false` (was `true`): callers that relied on the default must pass `auto-merge: true`. Non-`draft-prefix` branches now open as drafts (were ready): callers that want ready PRs must pass `ready-for-review: true`.
- `gates.yml`: new optional `pnpm-version` input (default empty). `pnpm/action-setup` no longer gets a hard-coded `version: 10`, so it reads `packageManager` from `package.json`; a repo pinning e.g. `pnpm@10.28.0` no longer fails with "Multiple versions of pnpm specified". **Caller change** only for pnpm repos without `packageManager`: pass `pnpm-version: 10` to keep the old behavior.
- `gates / migration drift`: sets up pnpm too (pnpm callers). `actions/setup-node` v5 enables package-manager caching on its own when `package.json` has `packageManager`, which runs `pnpm store path` and failed with "Unable to locate executable file: pnpm".
- Known, not changed: `actions/create-github-app-token` v3 warns that `app-id` is deprecated in favor of `client-id`. Still works; switching needs the app's client ID in place of `FORGE_CI_APP_ID`, so it is left for a later release.
- Release: released as v1.3.0 and v1 moved on 2026-10-18.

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
