# Public forge-ci: checkout without the App token — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Once `NetNerd-Ventures/forge-ci` is public, its reusable workflows check themselves out with the caller's own `GITHUB_TOKEN`, so a repo in any organization (first: `fsmgmt`) can run gates, cross-model review, migrate and deploy-status without a forge-ci GitHub App.

**Architecture:** Four workflows (`gates.yml` drift job, `cross-model-review.yml`, `migrate.yml`, `deploy-status.yml`) drop the "Mint a read-only token for forge-ci" step and the `token:` line on the `.forge-ci/` checkout; `actions/checkout` then defaults to `github.token`, which can read any public repo. `repository: NetNerd-Ventures/forge-ci` stays fixed (the caller's owner is not the workflow's owner). `open-pr.yml` and `promote.yml` keep their App: they need an App identity to open PRs that trigger gates and to be the promote PR's author.

**Tech Stack:** GitHub Actions YAML, bash test harness (`test/lib.sh`, `test/run.sh`), actionlint 1.7.7, shellcheck.

**Spec:** Decisions made with Andy on 2026-12-08 (audit + "make forge-ci public"): one public forge-ci for every org, no per-org copies (the `wip/caller-owner-checkout` approach was rejected and deleted). No separate spec file.

## Global Constraints

- Worktree `/Users/andybass/worktrees/forge-ci-public-checkout`, branch `wip/public-checkout` from `origin/main`. Commit at every passing gate; push / draft PR only with Andy's go.
- **Ordering:** this merges only after the repo is public. Never move the `v1` tag or cut a release tag (AGENTS.md) — that is the post-merge human step, and it must happen after the visibility flip, or every NetNerd caller's drift/review/migrate/deploy-status checkout fails.
- Every gate: `bash test/run.sh` (`0 failed`), `actionlint .github/workflows/*.yml test/fixtures/*/.github/workflows/*.yml`, `shellcheck -x scripts/*.sh test/*.sh`.
- Keep `app-id` / `app-private-key` declared (`required: false`) on `gates.yml`, `cross-model-review.yml`, `deploy-status.yml`: existing callers pass them, and a caller passing an undeclared secret fails validation. Comment them "unused since 1.4.0; kept so existing callers stay valid".
- Keep `persist-credentials: false` and `ref: ${{ inputs.forge-ci-ref }}` on every `.forge-ci/` checkout.
- Do not touch `open-pr.yml` or `promote.yml` token logic.

## Review Focus

- A caller still passing `app-id`/`app-private-key` (every existing NetNerd repo): must stay valid — covered by the fixtures in `test/fixtures/consumer-*` still passing actionlint (Task 1 Step 4).
- A caller passing **no** app secrets (fsmgmt): the four workflows must contain no step that reads `secrets.app-id` or `secrets.FORGE_CI_APP_*` — Task 1 hygiene assertion.
- `cross-model-review.yml` on a draft PR: the checkout keeps its existing `if:` (draft PRs skip) — Task 1 hygiene assertion that the `if:` line survives.
- `migrate.yml` with `secrets: inherit`: still reads `DATABASE_URL`; only the App lines go — Task 1 assertion `FORGE_CI_APP` absent from `migrate.yml`.
- A future revert to private: README states the token step is the thing to restore (Task 2).

---

### Task 1: Drop the App token from the four `.forge-ci/` checkouts

**Files:**
- Modify: `.github/workflows/gates.yml:120-139`, `.github/workflows/cross-model-review.yml:75-95`, `.github/workflows/migrate.yml:96-113`, `.github/workflows/deploy-status.yml:96-113`
- Test: `test/test_hygiene.sh:14-17`

**Interfaces:**
- Produces: workflows whose `.forge-ci/` checkout is `repository: NetNerd-Ventures/forge-ci`, no `token:`; no step id `forge-ci-token` anywhere.

- [ ] **Step 1: Replace the hygiene assertion** at `test/test_hygiene.sh:14-17` ("every checkout of it must carry the minted app token") with:

```bash
# forge-ci is public: its own checkout uses the caller's GITHUB_TOKEN, never an App.
for wf in gates cross-model-review migrate deploy-status; do
  body="$(cat ".github/workflows/$wf.yml")"
  assert_contains "$body" "repository: NetNerd-Ventures/forge-ci" "$wf checks out NetNerd-Ventures/forge-ci"
  assert_eq "0" "$(grep -c 'forge-ci-token' <<< "$body")" "$wf mints no forge-ci App token"
done
assert_eq "0" "$(grep -c 'FORGE_CI_APP' .github/workflows/migrate.yml)" "migrate reads no FORGE_CI_APP_* secret"
assert_contains "$(cat .github/workflows/cross-model-review.yml)" "github.event.pull_request.draft == false" "cross-model-review still skips draft PRs"
```

- [ ] **Step 2: Run it, expect FAIL** — `bash test/run.sh 2>&1 | grep -E 'FAIL|failed'` → four "mints no forge-ci App token" failures and the migrate one.

- [ ] **Step 3: Edit the four workflows.** Delete the "Mint a read-only token for forge-ci" step and its "forge-ci is private…" comment; delete the `token: ${{ steps.forge-ci-token.outputs.token }}` line from the following checkout. Add the "unused since 1.4.0" comment on the `app-id`/`app-private-key` declarations in `gates.yml`, `cross-model-review.yml`, `deploy-status.yml`.

- [ ] **Step 4: Gate** — `bash test/run.sh` → `0 failed`; actionlint and shellcheck (Global Constraints) clean, including `test/fixtures/consumer-*` callers that still pass app secrets.

- [ ] **Step 5: Commit** — `feat(workflows): check forge-ci out with the caller's GITHUB_TOKEN (public repo)`

### Task 2: README, CHANGELOG, AGENTS, STATE

**Files:**
- Modify: `README.md:14-25` ("Why this repo is private…"), `README.md:265-290` (Consumer prerequisites), `README.md:310-349` (Secrets), `CHANGELOG.md` (Unreleased), `AGENTS.md` (line 6 "a `forge-ci-app` token"), `brain/STATE.md`

- [ ] **Step 1:** Replace the "Why this repo is private" section with **"Public repo, any organization"**: forge-ci is public (MIT); any repo, in any org, can `uses:` it at a tag; the four script-running workflows check forge-ci out with the caller's `GITHUB_TOKEN`; an App is needed only for `open-pr.yml` (PRs that trigger gates) and `promote.yml` (promote PR author), created and installed by the consumer's own org, with `FORGE_CI_APP_ID` / `FORGE_CI_APP_PRIVATE_KEY` as that org's secrets. One sentence: if this repo ever goes private again, restore the token step (see 1.3.x).
- [ ] **Step 2:** In "Consumer prerequisites" and "Secrets", mark the App secrets as needed for `open-pr` / `promote` only; in AGENTS.md drop the private-repo/App-token sentence.
- [ ] **Step 3:** CHANGELOG `## Unreleased` (proposed 1.4.0): the four checkouts no longer mint an App token; `app-id`/`app-private-key` stay declared but unused on gates, cross-model-review and deploy-status. STATE.md: in-flight line for this branch, and the post-merge order below.
- [ ] **Step 4: Gate** — `bash test/run.sh` → `0 failed`; `grep -n 'is private' README.md AGENTS.md` → no hits.
- [ ] **Step 5: Commit** — `docs: forge-ci is public; App only for open-pr and promote`

---

## Post-merge verification (human only)

1. PR #15 merged and the repo made public (`gh repo edit NetNerd-Ventures/forge-ci --visibility public --accept-visibility-change-consequences`), wiki off. **Before** this branch's release.
2. Merge this branch; tag `v1.4.0`; move `v1` to it (tag policy in README).
3. On one NetNerd consumer (e.g. foundry): the next PR's `gates / migration drift` and `review / cross-model review` checks go green with the existing callers unchanged.
