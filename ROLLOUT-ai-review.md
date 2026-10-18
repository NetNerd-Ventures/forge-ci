# Rollout: AI review as the default review (forge-ci 1.3.0)

Plan only. Nothing here has been applied: no PRs, branches, rulesets, branch
protection, environments or secrets were changed in any repo listed below
(Foundry has one draft PR). Lives at the repo root because forge-ci has no
`docs/` directory. Surveyed read-only on 2026-10-18 (shallow clones + `gh api`
GETs; secret lists were not readable from the survey, so secret presence is
inferred from runs).

## Rules that apply to every repo

- **Callers.** Add `.github/workflows/ai-review.yml` with job id `ai-review`
  (shape below). Until forge-ci v1.3.0 is tagged and `v1` moved (Andy's go),
  pin both `uses: ...@<sha>` and `forge-ci-ref: <sha>` to the same full
  40-hex forge-ci commit. After that, switch both to `@v1` / `v1`.
- **Secrets (names only):** `FORGE_CI_APP_ID`, `FORGE_CI_APP_PRIVATE_KEY`
  (already wired wherever forge-ci is called today), `CLAUDE_CODE_OAUTH_TOKEN`,
  `CODEX_AUTH_JSON`. Org secrets with selected-repo visibility keep one copy
  for all repos. Use one Codex login per runner population: two places
  refreshing the same `auth.json` invalidate each other
  (`refresh_token_reused`).
- **Require the check only after it exists and passed once.** Add
  `ai-review / ai review` to a repo's required contexts only after a PR there
  shows the check with conclusion `success`, and record that run's URL in the
  repo's PR or ADR. Requiring it earlier blocks every PR on a check that never
  reports.
- **Branch protection shape (Andy, 2026-10-18 2:12 PM):** 0 required
  approvals; required checks = the repo's own CI checks + `ai-review / ai
review`. The AI check replaces human review.
- **Pin the context to GitHub Actions** (`integration_id` 15368, as
  `apply-rulesets.sh` renders it) so a commit status cannot satisfy it. A PR
  can still rewrite its own `.github/workflows/ai-review.yml` to report a fake
  pass; the deploy gate rejects that, but on Vercel repos the ruleset is the
  only gate, so those need an org ruleset `workflows` rule (forge-ci's
  `ai-review.yml` run from forge-ci) to close it. Not set up anywhere yet.
- **Deploy gate.** Repos that deploy from GitHub Actions call
  `deploy-gate.yml` (job id `deploy-gate`) before build/deploy jobs. Repos that
  deploy through the Vercel git integration cannot be gated from Actions; for
  them the required `ai-review / ai review` context on `main` is the gate.
- **Known cost of fail-closed:** a PR with no AI signal (human-only commits on
  a non-AI branch, Dependabot, Lovable/gpt-engineer, aider) fails `ai-review`
  with "authorship unknown" and cannot merge once the check is required. That
  is what the brief specifies. Repos with a lot of such PRs (cohora,
  foresight-workflow) need a decision first: an AI branch prefix convention, or
  accepting that those PRs need Andy's manual merge.
- **Codex commits carry no marker** (they are authored as Andy, no trailer).
  The `codex/` branch prefix is their only signal, so Codex work must use
  `codex/` branches.

Caller shape (single-tier, PRs into `main`):

```yaml
name: ai-review
on:
  pull_request:
    types: [opened, synchronize, reopened, ready_for_review]
    branches: [main]
permissions:
  contents: read
  pull-requests: write
jobs:
  ai-review:
    uses: NetNerd-Ventures/forge-ci/.github/workflows/ai-review.yml@v1 # or @<sha> before v1.3.0
    with:
      forge-ci-ref: v1 # same ref as uses:
    secrets:
      app-id: ${{ secrets.FORGE_CI_APP_ID }}
      app-private-key: ${{ secrets.FORGE_CI_APP_PRIVATE_KEY }}
      claude-code-oauth-token: ${{ secrets.CLAUDE_CODE_OAUTH_TOKEN }}
      codex-auth-json: ${{ secrets.CODEX_AUTH_JSON }}
```

## Apply order

| #   | Repo                                | Deploys via                                                                                 | Prerequisites before requiring the check                                                                                  | Blockers                                                                                                                                    |
| --- | ----------------------------------- | ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | NetNerd-Ventures/foundry            | GitHub Actions (`deploy.yml`, droplet)                                                      | merge draft PR (ai-review caller + deploy-gate); secrets set; one green `ai-review / ai review` run                       | `production` env has no protection rules (by design now; Andy's call); Dependabot/hand-written PRs fail closed                              |
| 2   | NetNerd-Ventures/cohora             | Vercel git integration                                                                      | fix red gates (no `typecheck` script; Jest `TextEncoder`/`TransformStream`; drift, gitleaks); decide on Lovable/human PRs | ~70% of history human/Lovable; AGENTS.md deploy section stale (would mislead the reviewer)                                                  |
| 3   | NetNerd-Ventures/foresight-workflow | Vercel git integration                                                                      | add `typecheck`/`test` scripts so gates go green; `open-pr` is dispatch-only                                              | mostly human history; AGENTS.md stale ("no CI workflows")                                                                                   |
| 4   | NetNerd-Ventures/forge              | none (plugin repo)                                                                          | land draft PR #2 (forge-ci callers, AGENTS.md) and #3 (Linux portability)                                                 | no forge-ci and no AGENTS.md on `main` yet; no protection at all                                                                            |
| 5   | NetNerd-Ventures/life-map           | none found                                                                                  | land draft PR #25 (forge-ci callers, AGENTS.md/CLAUDE.md)                                                                 | no protection; "unit tests" job runs lint (no tests)                                                                                        |
| 6   | NetNerd-Ventures/loom               | Vercel git integration + `deploy-status`                                                    | replace the `review` caller                                                                                               | ~37% human-only history                                                                                                                     |
| 7   | NetNerd-Ventures/council            | Vercel git integration + `deploy-status`; hand-rolled Supabase migrations/functions deploys | replace the `review` caller; Codex work on `codex/` branches                                                              | hand-rolled `supabase-migrations.yml` / `supabase-functions.yml` deploy to prod on push without a gate (and outside forge-ci `migrate.yml`) |

None of the seven is outside NetNerd-Ventures and none is two-tier, so all
can call forge-ci and all use the single-tier rule (check required on `main`).

## Per repo

### 1. NetNerd-Ventures/foundry

- Today: own `ci.yml` (job `verify`) and `deploy.yml` (`workflow_run` of CI
  on `main` + `workflow_dispatch`; `build` -> `deploy`, `environment:
production`). No forge-ci callers. `production` has no protection rules.
- Changes (draft PR open): new `.github/workflows/ai-review.yml` (caller shape
  above, pinned to the forge-ci PR head SHA); `deploy.yml` gains `resolve`
  (ref -> full SHA) and `deploy-gate` (calls `deploy-gate.yml`, job id
  `deploy-gate`, permissions `contents/pull-requests/checks/actions: read`,
  secrets `FORGE_CI_APP_ID`/`FORGE_CI_APP_PRIVATE_KEY`); `build` `needs:
[resolve, deploy-gate]`. Nothing else in `deploy.yml` changes.
- Ruleset to apply on `main` after the first green run (`POST
repos/NetNerd-Ventures/foundry/rulesets` by Andy):

```json
{
  "name": "forge-ci: main",
  "target": "branch",
  "enforcement": "active",
  "conditions": {
    "ref_name": { "include": ["refs/heads/main"], "exclude": [] }
  },
  "bypass_actors": [],
  "rules": [
    { "type": "deletion" },
    { "type": "non_fast_forward" },
    {
      "type": "pull_request",
      "parameters": {
        "required_approving_review_count": 0,
        "dismiss_stale_reviews_on_push": false,
        "require_code_owner_review": false,
        "require_last_push_approval": false,
        "required_review_thread_resolution": false,
        "allowed_merge_methods": ["merge", "squash", "rebase"]
      }
    },
    {
      "type": "required_status_checks",
      "parameters": {
        "strict_required_status_checks_policy": false,
        "required_status_checks": [
          { "context": "verify" },
          { "context": "ai-review / ai review", "integration_id": 15368 }
        ]
      }
    }
  ]
}
```

### 2. NetNerd-Ventures/cohora

- Today: `gates` (`gates.yml@v1`, app secrets) and `open-pr` (`auto-merge:
false`); no review. Classic protection on `main`: 0 approvals, no checks; no
  rulesets. Gates are red on `main`.
- Changes: add `.github/workflows/ai-review.yml` (caller shape above).
- Ruleset after gates are green and ai-review passed once (or render it with
  `scripts/apply-rulesets.sh --repo NetNerd-Ventures/cohora --mode single-tier
--integration main --production main --no-merge-queue --dry-run`): the
  Foundry JSON above with `required_status_checks` =
  `gates / typecheck`, `gates / unit tests`, `gates / migration drift`,
  `gates / gitleaks`, `gates / actionlint`, `ai-review / ai review`, and
  `allowed_merge_methods` `["merge"]` (the forge-ci template default).
- Vercel deploys production on every push to `main`; the required context is
  the only gate.

### 3. NetNerd-Ventures/foresight-workflow

- Today: `gates` (`@v1`) and a dispatch-only `open-pr`; no review; classic
  protection 0 approvals, no checks. Gates red (no `typecheck`/`test` scripts).
- Changes: add `.github/workflows/ai-review.yml`.
- Ruleset: same as cohora (five `gates / ...` + `ai-review / ai review`, 0
  approvals), after gates are green and ai-review passed once.

### 4. NetNerd-Ventures/forge

- Today: no workflows on `main`; callers only on draft PR #2; no protection.
- Changes: add `.github/workflows/ai-review.yml` in (or after) PR #2. History
  is mostly Claude, so reviews go to Codex: `CODEX_AUTH_JSON` must be set.
- Ruleset: five `gates / ...` + `ai-review / ai review`, 0 approvals, after #2
  and #3 land and both checks are green.

### 5. NetNerd-Ventures/life-map

- Today: no workflows on `main`; draft PR #25 adds `gates`/`open-pr`. No
  protection. History mostly Cursor (reviewed by Claude).
- Changes: add `.github/workflows/ai-review.yml` with or after #25.
- Ruleset: five `gates / ...` + `ai-review / ai review`, 0 approvals.

### 6. NetNerd-Ventures/loom

- Today: all callers `@v1`; `review` caller (`cross-model-review.yml`,
  `required: false`, `FORGE_REVIEW_*_API_KEY`); ruleset "forge-ci: main"
  (0 approvals; requires the five `gates / ...` + `lint and build`).
- Changes: replace `.github/workflows/cross-model-review.yml` (job `review`)
  with `.github/workflows/ai-review.yml` (job `ai-review`). That drops the
  API-key review and its billing.
- Ruleset change (existing "forge-ci: main", after ai-review passed once):
  `required_status_checks` = `gates / typecheck`, `gates / unit tests`,
  `gates / migration drift`, `gates / gitleaks`, `gates / actionlint`,
  `lint and build`, `ai-review / ai review`. Equivalent render:
  `scripts/apply-rulesets.sh --repo NetNerd-Ventures/loom --mode single-tier
--integration main --production main --extra-gate "lint and build"
--no-merge-queue --dry-run`.

### 7. NetNerd-Ventures/council

- Today: `gates` (bun), `open-pr`, `status`, `review` (advisory) all `@v1`;
  own `ci.yml` (`verify`, `e2e`), `codeql`, `semgrep`, `zap-baseline`,
  `commercial-release`, `supabase-functions`, `supabase-migrations`. Ruleset
  "forge-ci: main": 0 approvals; five `gates / ...` + `verify` + `e2e`.
- Changes: replace the `review` caller with `ai-review.yml` (job
  `ai-review`).
- Ruleset change after ai-review passed once: required =
  five `gates / ...`, `verify`, `e2e`, `ai-review / ai review` (render:
  `--extra-gate verify --extra-gate e2e`).
- Blocker to raise with Andy: `supabase-functions.yml` and
  `supabase-migrations.yml` deploy to production on push to `main` outside
  forge-ci, so they are gated only by the merge (required checks), not by a
  deploy gate. Moving migrations to forge-ci `migrate.yml` is a separate
  change.
