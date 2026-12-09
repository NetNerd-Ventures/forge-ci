# Deploy targets: Vercel + Supabase, or a watched handoff — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** forge-ci 1.5.0 supports two deploy targets: Vercel + Supabase (built in, unchanged) and a handoff, where the consumer's own workflow deploys and migrates and forge-ci only watches the result through GitHub Deployments and makes failures loud.

**Architecture:** A new script, `scripts/wait-for-github-deployment.cjs`, applies the Vercel script's decision table to GitHub Deployments, reusing that script's diff and retry helpers. A new reusable workflow, `deployment-status.yml`, runs it once per unit and files a `deploy-failure` issue on the production branch. `promote.yml` gets an opt-in staging gate that reads the same Deployments through its existing App token. `deploy-status.yml` and `migrate.yml` do not change.

**Tech Stack:** GitHub Actions YAML (reusable workflows), Node 22 with no dependencies (global `fetch`), bash, actionlint 1.7.7, shellcheck.

**Spec:** Andy's brief of 2026-12-09 (this session). It replaces `docs/plans/2026-12-08-deploy-targets.md` (now marked superseded) and the forge spec `docs/specs/2026-12-08-deploy-targets-design.md` that plan argued from.

## Decisions taken in this plan (Andy: confirm or overrule)

1. **New workflow, not a mode of `deploy-status.yml`.** GitHub validates a called workflow's job `permissions:` against the caller's grant when the run is created, before any `if:` is evaluated. A job asking for `deployments: read` under a caller that grants only `contents: read` + `issues: write` fails the whole run at startup ("The nested job … is requesting 'deployments: read', but is only allowed 'deployments: none'"), even if that job would have been skipped. I cannot prove otherwise offline, so per the brief: `deployment-status.yml`.
2. **The same rule binds `promote.yml`.** Existing promote callers grant only `contents: read` (`test/fixtures/consumer-two-tier/.github/workflows/promote.yml`), so the promote job cannot ask for `deployments: read` either. The staging gate reads Deployments with the App token promote already mints. **Prerequisite:** the `forge-ci-app` GitHub App needs repository permission *Deployments: read*. Andy: check the App's settings; if you would rather not widen the App, the alternative is a separate reusable workflow for the gate (say so before Task 4).
3. **`promote.yml` gets two more inputs than the brief names**, both needed to know which units a promote touched: `units` (same JSON as `deployment-status.yml`) and `staging-environment` (default `staging`). Defaults keep existing callers unchanged.
4. **"The head SHA" in the promote gate** is read as: for each unit whose paths changed in `origin/<production>..origin/<integration>`, the newest staging Deployment of that unit whose `sha` lies between the last commit that touched the unit and the integration tip (inclusive). A Deployment's `ref` is the *pushed* SHA, which is often later than the commit that touched the unit, and an untouched unit gets no Deployment on later pushes; requiring a Deployment at exactly the tip SHA would fail every promote whose last push left a unit alone.
5. **`units` defaults to `[{"name":"app","paths":"."}]`**, and a Deployment with no `payload.unit` counts as unit `app`. That is the "single one for the whole app" case of the contract.
6. **Plans live in `docs/plans/`** (Andy's brief). `AGENTS.md` says "No `docs/` directory … plans in `~/.claude/plans/`"; Task 6 corrects that line.

## Global Constraints

- Worktree `/Users/andybass/worktrees/forge-ci-deploy-handoff`, branch `feat/deploy-handoff` from `origin/main` (`9396589`). Commit at every passing gate. No push, no PR, no tag, no `v1` move without Andy's go.
- Gate, every task: `bash test/run.sh 2>&1 | tail -3` shows `0 failed` and exit 0; `actionlint .github/workflows/*.yml test/fixtures/*/.github/workflows/*.yml` prints nothing; `shellcheck -x scripts/*.sh test/*.sh` prints nothing.
- Existing callers change nothing: no input removed, renamed or made required; `deploy-status.yml`, `migrate.yml` and `promote.yml` request no permission they do not request today.
- forge-ci does not deploy, migrate, or hold cloud credentials. No `id-token`, no `actions/migrate`, no `deploy-aws-ecs.yml`, no `scripts/deploy-ecs.cjs`, no cloud-specific action anywhere.
- `deployment-status.yml` has no `secrets:` block and uses `GITHUB_TOKEN` only.
- No `${{ }}` inside any `run:` block. Event data and inputs arrive through `env:`.
- Scripts find the consumer through `REPO_ROOT` (default `process.cwd()`). No npm dependencies.
- Third-party actions pinned to a full SHA with a `# vN` comment; reuse the SHAs already in `deploy-status.yml`.
- Fixtures use `example-*` names only and no account ids.
- Every script change gets cases in its `test/_test-*.cjs` harness, written first.

## Review Focus

- A staging Deployment of the same SHA must never satisfy a production check: the query filters by `environment` and every record is re-checked. Task 1, case "environment mismatch".
- The newest Deployment for the SHA decides (a re-run supersedes an earlier failure, and vice versa). Task 1, case "newest wins".
- A unit the push did not touch, but which the consumer deploys anyway and that fails, must be red, not SKIPPED: a record always beats the diff. Task 1, case "record beats empty diff".
- `inactive` (GitHub's state for a success superseded by a newer Deployment) on the newest record: READY if the record has an earlier `success`, otherwise UNKNOWN. Task 1.
- Promote gate on a promote that touched no unit: lists every unit as "not touched" and passes. Task 4.

---

### Task 1: `scripts/wait-for-github-deployment.cjs`

**Files:**
- Create: `scripts/wait-for-github-deployment.cjs`, `test/_test-wait-for-github-deployment.cjs`
- Modify: `scripts/wait-for-vercel-deploy.cjs` (generalize `fetchDeployments` into an exported `fetchJson`; export `sleepUntil`)

**Interfaces:**
- Consumes from `wait-for-vercel-deploy.cjs` (`require('./wait-for-vercel-deploy.cjs')`): `makeDiffEmpty(base, sha, paths, cwd)`, `sleepUntil(ms, deadline)`, and the new `fetchJson(url, headers, deadline) -> parsed body` (the old `fetchDeployments` loop with the Vercel wording removed; Vercel's `main` becomes `(await fetchJson(url, { Authorization: … }, deadline)).deployments`).
- CLI: `wait-for-github-deployment.cjs --sha <40-hex> --environment <name> --unit <name> --paths <csv> [--base <sha>] [--timeout-min 30] [--grace-min 3]`. Env: `GITHUB_TOKEN` (required, header only), `GITHUB_REPOSITORY` (`owner/repo`, required), `GITHUB_API_URL` (default `https://api.github.com`), `REPO_ROOT`. Last stdout line is the verdict. Exit 0 READY/SKIPPED, 1 FAILED/TIMEOUT, 2 UNKNOWN/usage/HTTP.
- Polls every 20 s: `GET /repos/{repo}/deployments?sha=&environment=&task=deploy&per_page=100`, then `GET /repos/{repo}/deployments/{id}/statuses?per_page=100` for the newest matching record only.
- Exports: `parseArgs(argv)`, `recordUnit(dep) -> string`, `recordMatches(dep, {sha, environment, unit}) -> bool`, `newestMatching(deps, target) -> dep|null`, `classify(dep|null, statuses) -> {kind, state?, url?}`, `decide({classification, diffEmpty, elapsedMs, graceMs, timeoutMs, sha, unit, paths}) -> {action:'exit', code, line} | {action:'poll'}`. `classify` and `decide` are also used by Task 4.

- [x] **Step 1: Write the harness** in the style of `test/_test-wait-for-vercel-deploy.cjs` (`ok`, `eq`, `throws`, pass count, non-zero exit on any failure). Fixture records use the REST shape: `{ id, sha, ref, task, environment, payload, created_at }` and statuses `{ id, state, environment_url, log_url, target_url, created_at }`. Cases:
  - `parseArgs`: each required flag missing throws naming it; `--sha abc` (not 40 hex) throws; an all-zero `--base` becomes `null`; unknown flag throws.
  - `recordUnit`: `payload.unit` from an object; from a JSON string payload; `'app'` when absent, when payload is `''`, or when payload is a non-JSON string.
  - `recordMatches`: true only when `sha`, `environment`, `task === 'deploy'` and unit all match. **Environment mismatch:** a `staging` record for the same SHA does not match `production`. Different unit does not match.
  - `newestMatching`: **newest wins** by `created_at`, then `id`; ignores non-matching records even when newer; `null` on none.
  - `classify`: no record → `none`; no statuses → `pending`/`created`; latest `queued`/`pending`/`in_progress` → `pending`; `success` → `ready` with `environment_url` (falls back to `target_url`, then `(no environment_url)`); `failure`/`error` → `failed` with `log_url` (falls back to `target_url`, then `(no log_url)`); latest `inactive` with an earlier `success` → `ready`; latest `inactive` without one → `unknown`; any other state → `unknown`. Statuses are sorted newest-first by `created_at`, `id`, not trusted in API order.
  - `decide`: `ready` → `READY <url>` 0; `failed` → `FAILED <state> <url>` 1; `pending` before timeout → poll, at timeout → `TIMEOUT deployment for <unit> at <sha> still <state> after N min` 1; `none` before grace → poll, without calling `diffEmpty`; `none` after grace with empty diff → `SKIPPED no changes in <paths>` 0; `none` after grace with changes, before timeout → poll; `none` at timeout with changes → `TIMEOUT no <environment> deployment for <unit> at <sha> after N min` 1; **record beats empty diff:** `failed` with `diffEmpty = () => true` is still FAILED; `unknown` → `UNKNOWN …` 2.
  - Vercel harness still passes unchanged (it runs in `test/run.sh`).
- [x] **Step 2: Run, expect FAIL** — `node test/_test-wait-for-github-deployment.cjs` → "Cannot find module".
- [x] **Step 3: Implement.** Header comment in the Vercel script's style: usage, env, the endpoints, the outcome table, the contract fields it relies on. The token appears only in the `Authorization` header; error messages carry status codes and body snippets only. `process.exitCode`, not `process.exit()`. The `none` branch checks the diff only after `--grace-min`, because a consumer may deploy untouched units too and the record must win if it appears. Add `// ponytail: first 100 deployments for one SHA; paginate if a consumer ever posts more`.
- [x] **Step 4: Gate** (three commands).
- [x] **Step 5: Commit** — `feat(deployment-status): wait-for-github-deployment.cjs watches the handoff contract`

### Task 2: Drift check accepts Drizzle-style files

**Files:**
- Test: `test/_test-check-migration-drift.cjs` (`makeCase` gains an optional `migrationsDir` argument, default `supabase/migrations`)
- Modify only if the cases fail: `scripts/check-migration-drift.cjs`; always: its header comment

- [x] **Step 1: Write cases.** `makeCase(['0000_brave_lion.sql', '0001_add_site.sql'], 'db/migrations')` plus a non-SQL `meta/_journal.json`; run with no args and `env: { MIGRATIONS_DIR: 'db/migrations' }`. Assert exit 0, no `Bad filename`, no `Gaps`, no `Duplicate`. Second case: `0000_a.sql`, `0002_c.sql` warns `Gaps in the sequence: 001` and still exits 0.
- [x] **Step 2: Run** — `node test/_test-check-migration-drift.cjs`. Expected from reading `FILENAME_RE = /^(\d{3,})([a-z]?)_([a-z0-9_]+)\.sql$/`: PASS without a script change. If it fails, fix the script (smallest change) and keep the case.
- [x] **Step 3: Document.** One paragraph in the script's header: offline mode accepts any `NNN…_lower_snake.sql` directory via `MIGRATIONS_DIR` (Drizzle's `0000_name.sql` included); `--check-db` reads the Supabase `_migration_log` ledger only, and handoff consumers own their ledger and must not pass `--check-db`.
- [x] **Step 4: Gate.**
- [x] **Step 5: Commit** — `test(drift): offline check accepts Drizzle-style migrations in db/migrations`

### Task 3: `deployment-status.yml`

**Files:**
- Create: `.github/workflows/deployment-status.yml`
- Test: `test/test_hygiene.sh`

**Interfaces:**
- Inputs: `forge-ci-ref` (string, required), `integration-branch` (string, required), `production-branch` (string, `main`), `environments` (string, `{"staging":"staging","production":"production"}`), `units` (string, `[{"name":"app","paths":"."}]`), `timeout-minutes` (number, `30`). No `secrets:`.
- Caller job id `status`; job name `deployment status (<unit>)`. The caller grants `contents: read`, `deployments: read`, `issues: write`.

- [x] **Step 1: Failing tests** in `test/test_hygiene.sh`:
  - add `deployment-status` to the `forge-ci-ref` loop and to the "checks out NetNerd-Ventures/forge-ci, mints no App token" loop;
  - `deployment-status.yml` contains `deployments: read`, `deploy-failure`, `package-manager-cache: false`, `wait-for-github-deployment.cjs`; `0` matches of `secrets\.` and of `^    secrets:`;
  - `0` matches of `id-token` across `.github/workflows/*.yml`;
  - `deploy-status.yml`, `migrate.yml` and `promote.yml` request no new permissions: the set of keys under every `permissions:` block (awk over indented `key: read|write` lines following `permissions:`) equals `contents issues` for the first two and `contents` for promote.
- [x] **Step 2: Run, expect FAIL** — `bash test/run.sh 2>&1 | tail -3`.
- [x] **Step 3: Implement**, mirroring `deploy-status.yml` step for step: checkout (`fetch-depth: 0`); forge-ci checkout at `forge-ci-ref`, `persist-credentials: false`; setup-node 22 with `package-manager-cache: false`; **Resolve target** (production branch → `production` key, integration branch → `staging` key, checked in that order so single-tier maps to production; refuse any other ref; read the environment name from `ENVIRONMENTS` with `node -e` and fail if the key is missing; refuse `TIMEOUT_MIN` > 55); **Wait for deployment** (the `set +e` / `PIPESTATUS` / `tee` / step-summary block from `deploy-status.yml`, with `GITHUB_TOKEN: ${{ github.token }}`, `GITHUB_REPOSITORY`, `REPO_ROOT`, `SHA`, `BASE: ${{ github.event.before }}`, unit name and paths in `env:`); **Open or update failure issue** (same github-script, `if: failure() && github.ref_name == inputs.production-branch`, title `deploy failed on <branch>: <unit> (<shortSha>)`, body says the consumer's deploy did not report success and quotes the verdict, label description names `deployment-status.yml`). Job `timeout-minutes: 60`; matrix `fromJSON(inputs.units)`, `fail-fast: false`. Header comment in the house style: why, design bullets (contract, SHA + environment match, record beats diff, no record is never green, no secrets, why a separate workflow — decision 1), prerequisites (caller grants the three permissions; the consumer's deploy workflow follows the contract), live gate (the brief's).
- [x] **Step 4: Gate.**
- [x] **Step 5: Commit** — `feat(deployment-status): reusable workflow for handoff deploy targets`

### Task 4: Promote staging gate

**Files:**
- Modify: `scripts/wait-for-github-deployment.cjs` (subcommand), `test/_test-wait-for-github-deployment.cjs`, `.github/workflows/promote.yml`
- Test: `test/test_hygiene.sh`

**Interfaces:**
- CLI: `wait-for-github-deployment.cjs promote-check --head <sha> --production-ref <ref> --environment <name> --units <json>`. Same env as Task 1. Polls every 20 s up to `--timeout-min` (default 30) until every touched unit is terminal (ruled during execution: promote runs on the same push as the staging deploy, so a single read was red on nearly every push). Prints one markdown line per unit, then a last line `PROMOTE-GATE ok` (exit 0) or `PROMOTE-GATE FAILED <n> unit(s)` (exit 1); exit 2 on usage or HTTP errors.
- Per unit: `last = git log -1 --format=%H <production-ref>..<head> -- <paths>`; empty → `` - `web`: not touched ``. Otherwise list `GET /repos/{repo}/deployments?environment=&task=deploy&per_page=100`, keep records for the unit whose `sha` satisfies `git merge-base --is-ancestor <last> <sha>` and `git merge-base --is-ancestor <sha> <head>`, take the newest, fetch its statuses, `classify`. Lines: `` - `web`: success <url> (abc1234) ``; `` - `api`: failure <log_url> (abc1234) ``; `` - `worker`: no staging deployment covers def5678 ``. Only `ready` passes.
- Exports added: `promoteLine(unit, {touched, classification, sha}) -> string`, `pickCovering(deps, unit, covers) -> dep|null` where `covers(sha) -> bool`.
- `promote.yml` inputs added: `require-staging-deployment` (boolean, `false`), `units` (string, `[{"name":"app","paths":"."}]`), `staging-environment` (string, `staging`).

- [x] **Step 1: Failing cases** in the harness: `pickCovering` picks the newest covering record of the unit and ignores other units and non-covering SHAs; `promoteLine` for not touched / ready / failed / none; a real throwaway git repo (as the Vercel harness does for `makeDiffEmpty`) with three commits where the unit is touched in commit 1 and the Deployment is on commit 3: `covers` is true for commit 3, false for a SHA outside the range. Hygiene: `promote.yml` contains `require-staging-deployment`, `inputs.require-staging-deployment`, and still contains no `deployments:` permission (Task 3's permission assertion).
- [x] **Step 2: Run, expect FAIL.**
- [x] **Step 3: Implement.** Script: the subcommand, with a `ponytail:` note on the 100-record window. `promote.yml`: add the three inputs; two steps before "Open, refresh or close", both `if: inputs.require-staging-deployment`: forge-ci checkout at `forge-ci-ref` into `.forge-ci` (`persist-credentials: false`) and setup-node 22 (`package-manager-cache: false`). In the main script, after `tip=…` and only when `REQUIRE_STAGING == 'true'`: run `promote-check` with `GITHUB_TOKEN="$GH_TOKEN"` (the App token; decision 2), write its output to `$tmp/staging.md`, capture its status in `gate_status` with `set +e`/`set -e` (no `a && b || c`). Add a `### Staging deployments` section to the body from that file. After the PR is created or refreshed and auto-merge checked, `exit "$gate_status"`. With the input false nothing changes: no section, `gate_status=0`. Add a design bullet to the header comment.
- [x] **Step 4: Gate.**
- [x] **Step 5: Commit** — `feat(promote): opt-in require-staging-deployment gate`

### Task 5: Fixture consumer `consumer-handoff`

**Files:**
- Create: `test/fixtures/consumer-handoff/.github/workflows/{gates,open-pr,cross-model-review,promote,deployment-status,deploy}.yml`
- Test: `test/test_hygiene.sh`

- [x] **Step 1: Failing tests:** the six files exist; `gates.yml` contains `package-manager: pnpm` and `migrations-dir: db/migrations`; `open-pr.yml` contains `auto-merge: false`; `promote.yml` contains `require-staging-deployment: true`; `deployment-status.yml` contains `deployments: read` and three `"name":` entries; `deploy.yml` contains `deployments: write`, `required_contexts`, `auto_merge`, `in_progress`, `log_url`, `environment_url`; no fixture file matches `id-token|aws-actions|azure/|google-github-actions|[0-9]{12}`.
- [x] **Step 2: Run, expect FAIL.**
- [x] **Step 3: Write the fixtures.** `gates`, `open-pr`, `cross-model-review`, `promote`: copies of `consumer-two-tier` with the inputs above (promote adds `units` for `web`, `api`, `worker` with `apps/web`, `apps/api`, `apps/worker`). No `migrate.yml` and no `deploy-status.yml` (the consumer migrates in its own deploy). `deployment-status.yml`: `on: push` to `staging` and `main`; permissions `contents: read`, `deployments: read`, `issues: write`; job `status` calling `deployment-status.yml@v1` with `forge-ci-ref: v1`, `integration-branch: staging`, the three units. `deploy.yml`: `on: push` to `staging` and `main`; permissions `contents: read`, `deployments: write`; a matrix job over the three units with steps: checkout; "Create deployment" (`gh api repos/$GH_REPO/deployments --input -` with a body from `jq -n`: `ref` = `$SHA`, `environment` = `staging`/`production` by branch, `task: "deploy"`, `auto_merge: false`, `required_contexts: []`, `payload: {unit}`; id to `$GITHUB_OUTPUT`); "Report in_progress"; "Deploy (placeholder)" — a comment naming where the consumer's IaC deploy and its own migrations go, `run: echo "deploy $UNIT"`; "Report success" (`if: success()`, `environment_url` placeholder `https://example-$UNIT.example.com`); "Report failure" (`if: failure()`, `log_url` = run URL built in shell from `GITHUB_SERVER_URL`, `GITHUB_REPOSITORY`, `GITHUB_RUN_ID`). Values only through `env:`. A header comment: this file shows the contract and nothing else; per-unit path filtering is the consumer's choice.
- [x] **Step 4: Gate** (actionlint covers the new fixture tree through its glob).
- [x] **Step 5: Commit** — `test: consumer-handoff fixture with the deployment contract stub`

### Task 6: README, CHANGELOG, AGENTS, STATE

**Files:**
- Modify: `README.md` (new `## Deploy targets` between `## Two modes` and `## Workflows`; new `### deployment-status.yml` after `### deploy-status.yml`; promote input table; `### migrate.yml` one line pointing handoff consumers away), `CHANGELOG.md`, `AGENTS.md` (Layout: seven reusable workflows plus self-test, the new script, the third fixture; Plans: `docs/plans/`), `brain/STATE.md`
- Test: `test/test_hygiene.sh`

- [x] **Step 1: Failing test:** README contains `## Deploy targets`, `deployment-status.yml`, `require-staging-deployment`, `payload.unit`, and the `## Deploy targets` heading's line number lies between those of `## Two modes` and `## Workflows`; CHANGELOG contains `## 1.5.0`.
- [x] **Step 2: Run, expect FAIL.**
- [x] **Step 3: Write.** README: the targets table (vercel vs handoff: who deploys, who migrates, what forge-ci watches); the contract **word for word** from the brief (the three bullets under "The consumer's deploy workflow, on every push to the integration branch or the production branch:" plus "That is the entire contract."); the `deployment-status.yml` input table and its required permissions; the three new promote inputs with the App's *Deployments: read* prerequisite; the drift note (offline accepts Drizzle files; never `--check-db` on a handoff consumer). CHANGELOG `## 1.5.0` (undated): new workflow, new script, promote gate, fixture, drift note, and "No existing caller changes: `deploy-status.yml` and `migrate.yml` are untouched; promote's new inputs default off." STATE: open thread for this branch; "Waiting on someone": Andy approves the App permission (decision 2); note that NetNerd-Ventures/forge needs `deploy.target: vercel | handoff` in `.forge/config.json`, with the generator emitting the handoff caller set and the `deploy.yml` stub (not edited from this session); bump "Last pruned".
- [x] **Step 4: Gate.**
- [x] **Step 5: Commit** — `docs: deploy targets and deployment-status.yml (1.5.0)`

Then `ponytail-review` on the branch diff and `superpowers:requesting-code-review`; fix findings, re-run the gate, commit.

---

## Separate PR: review rules from AGENTS.md

Branch `fix/review-rules-agents-md` from `origin/main`, own worktree, only after Andy's go on the plan above. Closes the STATE.md open task.

### Task 7: `cross-model-review.mjs` falls back to `AGENTS.md`

**Files:**
- Modify: `scripts/cross-model-review.mjs:585` and the `PROJECT RULES (from CLAUDE.md)` label at `:246`
- Test: `test/_test-cross-model-review.cjs`

**Interfaces:**
- Export `projectRules(show) -> { file, text }` where `show(path) -> string|null` reads `<base>:<path>` (null when missing). Rules: `CLAUDE.md` when it exists and has content beyond `@AGENTS.md` import lines and blank lines; otherwise `AGENTS.md` if it exists; otherwise `{ file: 'CLAUDE.md', text: '' }` (today's behaviour). `buildPrompt` labels the section with `file`.

- [ ] **Step 1: Failing cases:** CLAUDE.md with real rules → CLAUDE.md; CLAUDE.md that is only `@AGENTS.md` → AGENTS.md; CLAUDE.md missing → AGENTS.md; both missing → empty CLAUDE.md; CLAUDE.md `@AGENTS.md` plus one extra line → CLAUDE.md. Prompt label names the chosen file.
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement**; `--dry-run` prints `rules from:      <file>`.
- [ ] **Step 4: Gate.** Update STATE.md (remove the open task), CHANGELOG under 1.5.0.
- [ ] **Step 5: Commit** — `fix(cross-model-review): read AGENTS.md when CLAUDE.md is only an import`

## Post-merge verification (human only)

1. Andy: push, draft PR, `/second-opinion` before it leaves draft; `self-test` green.
2. Andy: grant `forge-ci-app` *Deployments: read* before any consumer sets `require-staging-deployment: true`.
3. Live gate, on a handoff consumer pinned to the branch: a push to the integration branch whose deploy workflow posts success for each touched unit shows every status job green with `READY <url>`; a unit whose deploy posts failure turns red with the log URL; a unit the push did not touch shows `SKIPPED`.
4. Andy: merge, date the CHANGELOG entry, tag `v1.5.0`, move `v1`.
