> **Superseded 2026-12-09** by [2026-12-09-deploy-handoff.md](2026-12-09-deploy-handoff.md): forge-ci watches a handoff contract instead of deploying to ECS or migrating.

# Deploy targets: ECS deploy and migrate on the consumer's runner — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** forge-ci 1.5.0 can deploy an app to an existing AWS ECS service and apply migrations to a database that is not reachable from GitHub-hosted runners (Aurora PostgreSQL in private subnets), while every existing Vercel + Supabase caller keeps working unchanged.

**Architecture:** Migrate logic moves from `migrate.yml` into a composite action, `actions/migrate`, loaded from the `.forge-ci/` checkout. `migrate.yml` becomes a thin wrapper over it (GitHub-hosted runners, existing callers). A consumer with a private database runs the same action in a job of its own on a runner inside the network, because a called workflow cannot use self-hosted runners across organizations. A new reusable workflow, `deploy-aws-ecs.yml`, assumes a per-environment IAM role through GitHub OIDC, builds and pushes the image, rolls the ECS service with `scripts/deploy-ecs.cjs` and turns the rollout into a verdict. OIDC lives only in the new workflow, because a called workflow cannot raise its caller's token permissions.

**Tech Stack:** GitHub Actions YAML (reusable workflows and one composite action), Node 22 without dependencies, bash, AWS CLI v2 as preinstalled on GitHub-hosted runners, actionlint 1.7.7, shellcheck.

**Spec:** `docs/specs/2026-12-08-deploy-targets-design.md` in `NetNerd-Ventures/forge`. Status there is "Draft for review": do not start Task 1 before Andy approves it. Its "Open decisions" 1 and 2 change Tasks 4-6 and Task 2 respectively.

## Global Constraints

- Worktree `/Users/andybass/worktrees/forge-ci-deploy-targets`, branch `feat/deploy-targets` from `origin/main` (`9396589`). Commit at every passing gate; push / draft PR only with Andy's go. Never move `v1` or cut a tag.
- Every gate: `bash test/run.sh` (`0 failed`), `actionlint .github/workflows/*.yml test/fixtures/*/.github/workflows/*.yml`, `shellcheck -x scripts/*.sh test/*.sh`.
- Existing callers stay valid. No input is removed, renamed or made required on an existing workflow. `migrate.yml` requests no permission it does not request today; in particular no `id-token`.
- No `${{ }}` inside any `run:` block, in workflows and in `actions/*/action.yml`. Event data and inputs arrive through `env:`.
- The one new third-party action (`aws-actions/configure-aws-credentials`) is pinned to a full commit SHA with a `# vN` comment. Look the SHA up from the release at implementation time and name the release in `CHANGELOG.md`.
- No real account ids, ARNs, organization or project names anywhere. Use `111111111111` and `example-*`.
- Secrets only in `env:`, never echoed, never in a URL, no `set -x`.

## Review Focus

- `bootstrap` is a string inside the action. A dispatch with `bootstrap=false` must dry-run and must not bootstrap; with `bootstrap=true` it must bootstrap and must not dry-run or apply. Task 1 hygiene assertion plus the Task 3 smoke.
- An existing caller that grants only `contents: read` and `issues: write` must still start `migrate.yml`. Task 2 assertion: no `id-token` in `migrate.yml`; Task 6 assertion: `id-token` in `deploy-aws-ecs.yml` only.
- `database-url` reaches only the four steps that connect (dry run, apply, bootstrap, drift) and the guard that tests its length. Task 1.
- A circuit-breaker rollback leaves the service stable on the old image. `decide()` must return red when the primary deployment is not the new task definition. Task 4, the ROLLED_BACK cases.
- Re-running a green deploy of the same commit: no rebuild, no new task-definition revision, READY. Task 4 and Task 5.
- A ref that is neither branch is refused before any credential is requested. Task 5 step order.
- A failing step inside the action still files the `migrate-failure` issue. Task 0 spike A, Task 1.

---

### Task 0: Spikes, no code merged

Each answers a question the plan cannot settle offline. Record the three results in `brain/STATE.md`. A "no" stops the plan and goes back to the spec.

- [ ] **A. Composite behaviour.** Needs Andy's go to push a throwaway branch. A temporary workflow with one job that checks this repo out into `.forge-ci/` and uses a throwaway composite action at `./.forge-ci/<path>`. The composite has: a failing step followed by an `if: failure()` step; an `actions/github-script` step; a boolean-looking input passed as `${{ false }}` and echoed. Expect: the `failure()` step runs, the script step runs with the job token, the input arrives as the string `false`. Delete the branch afterwards.
- [ ] **B. Real ECS shapes.** Read-only, against the existing service: `aws ecs describe-services --cluster <c> --services <s>` and `aws ecs describe-task-definition --task-definition <arn>`. Save both under `test/fixtures/aws/`, with account id, names and ARNs replaced by the example values. Note in STATE.md: `deploymentController.type`, whether `rolloutState` is present on `deployments[]`, and whether the circuit breaker with rollback is on. If `rolloutState` is absent, Task 4's decision table has to be rebuilt on `aws ecs describe-service-deployments` before any code is written.
- [ ] **C. actionlint and the local action path.** Write the Task 6 fixture `deploy.yml` first and run actionlint 1.7.7 on it. If it rejects `uses: ./.forge-ci/actions/migrate` because the path does not resolve from this repo's root, commit a root symlink `.forge-ci -> .` and re-run; `grep -r` in `test_hygiene.sh` does not follow symlinks. If it accepts the path, add no symlink.

**Gate:** three results in `brain/STATE.md`.

### Task 1: `actions/migrate`, the composite action

**Files:**
- Create: `actions/migrate/action.yml`
- Test: `test/test_hygiene.sh` (new block after line 66; widen the awk scan's file list at line 45)

**Interfaces:**
- Produces: a composite action with inputs `integration-branch` (required), `production-branch` (default `main`), `migrations-dir` (default `supabase/migrations`), `ledger-table` (default `_migration_log`), `runbook-path` (default `docs/runbooks/developer-workflow.md`), `bootstrap` (default `'false'`), `database-url` (required), `forge-ci-path` (default `.forge-ci`). No outputs.
- Requires of the calling job: the consumer repo checked out with `fetch-depth: 0`; forge-ci present at `forge-ci-path`; permissions `contents: read`, `issues: write`.

- [ ] **Step 1: Failing tests** in `test/test_hygiene.sh`:
  - `assert_file actions/migrate/action.yml`.
  - `0` matches of `secrets\.` in the action.
  - `0` matches of `!inputs.bootstrap` and of `&& inputs.bootstrap$`; the action contains `inputs.bootstrap == 'true'` and `inputs.bootstrap != 'true'`.
  - the count of `run: |` lines equals the count of `shell: bash` lines.
  - the action contains `--bootstrap --yes`, `package-manager-cache: false` and `migrate-failure`.
  - the `${{ }}`-in-`run:` awk scan takes `actions/*/action.yml` as well as `.github/workflows/*.yml`.
- [ ] **Step 2: Run, expect FAIL** — `bash test/run.sh 2>&1 | tail -3`.
- [ ] **Step 3: Implement.** Move `migrate.yml` lines 103-345 (the setup-node step with its comment, through "Open or update failure issue") into `runs.steps`, keeping step names, ids, order and comments. Translate, and change nothing else:

  | In `migrate.yml` | In the action |
  |---|---|
  | `${{ secrets.DATABASE_URL }}` | `${{ inputs.database-url }}` |
  | `!inputs.bootstrap` | `inputs.bootstrap != 'true'` |
  | `inputs.bootstrap` as a condition | `inputs.bootstrap == 'true'` |
  | `.forge-ci/scripts/...` | `"$FORGE_CI"/scripts/...`, with `FORGE_CI: ${{ inputs.forge-ci-path }}` in `env:` |
  | every `run:` step | add `shell: bash` |
  | `ENVIRONMENT:` expression in the guard step | keep; it only words the error message |

  "Install psql": keep today's `apt-get` install when `apt-get` exists, calling it through `sudo` only when the job is not root; when there is no `apt-get`, accept a `psql` already on `PATH`; otherwise fail with "psql is not installed and this runner has no apt-get".
  Reword the guard's message to "DATABASE_URL is not set: pass it as the `database-url` input from the `<env>-db` environment secret".
- [ ] **Step 4: Gate** — the three commands, `0 failed`.
- [ ] **Step 5: Commit** — `feat(migrate): composite action actions/migrate`

### Task 2: `migrate.yml` runs the action

If Andy chose the "two homes" alternative in the spec's open decision 2, skip Step 3 here and instead add a test that the action's step names and `run:` bodies equal `migrate.yml`'s after the Task 1 translations.

**Files:**
- Modify: `.github/workflows/migrate.yml:3-60` (header comment), `:103-345` (steps)
- Test: `test/test_hygiene.sh:59` and `:62`

- [ ] **Step 1: Change the tests.** Lines 59 and 62 assert `package-manager-cache: false` and `--bootstrap --yes` in `migrate.yml`; point both at `actions/migrate/action.yml` (Task 1 already asserts them there, so delete the two lines). Add: `migrate.yml` contains `uses: ./.forge-ci/actions/migrate`; `0` matches of `id-token` in `migrate.yml`; `migrate.yml` still contains `environment:` and `cancel-in-progress: false`.
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement.** Keep lines 62-101 as they are (trigger, inputs, permissions, job header, the two checkouts). Replace lines 103-345 with one step:

  ```yaml
        - uses: ./.forge-ci/actions/migrate
          with:
            integration-branch: ${{ inputs.integration-branch }}
            production-branch: ${{ inputs.production-branch }}
            migrations-dir: ${{ inputs.migrations-dir }}
            ledger-table: ${{ inputs.ledger-table }}
            runbook-path: ${{ inputs.runbook-path }}
            bootstrap: ${{ inputs.bootstrap }}
            database-url: ${{ secrets.DATABASE_URL }}
  ```

  In the header comment, add one design bullet: the steps live in `actions/migrate` so a consumer can run them on its own runner, and a failure before the action starts is a red run without an issue.
- [ ] **Step 4: Gate.**
- [ ] **Step 5: Commit** — `refactor(migrate): migrate.yml wraps actions/migrate`

### Task 3: Self-test runs the action against Postgres

**Files:**
- Create: `test/fixtures/migrations/001_init.sql`, `test/fixtures/migrations/002_add_column.sql`
- Modify: `.github/workflows/self-test.yml` (new job after `test`)

- [ ] **Step 1: Add the job** `action smoke`, `if: github.event_name == 'push'` (on a pull request the ref is not a branch the dry run's worktree guard can resolve): `services: postgres` (image `postgres:16`, password `postgres`, health check), `permissions: contents: read, issues: write`. Steps: checkout with `fetch-depth: 0`; install `postgresql-client`; apply the fixtures once with `scripts/migrate.sh staging --yes --json` (`REPO_ROOT`, `MIGRATIONS_DIR=test/fixtures/migrations`, `DATABASE_URL` in `env:`); then

  ```yaml
        - uses: ./actions/migrate
          with:
            forge-ci-path: .
            integration-branch: ${{ github.ref_name }}
            production-branch: never-production
            migrations-dir: test/fixtures/migrations
            database-url: postgresql://postgres:postgres@localhost:5432/postgres
  ```

  Expected on any push: target `staging`, apply skipped or zero pending, drift line `0 orphans, 0 unapplied`, job green. Watch the first push of a new branch: `github.event.before` is all zeros there, which consumers never see on their long-lived deploy branches; if `dorny/paths-filter` rejects it, note that in the job's comment rather than changing the action.
- [ ] **Step 2: Gate** — the three commands locally. The job itself is proven by the first push (Post-merge 1).
- [ ] **Step 3: Commit** — `ci: self-test runs actions/migrate against a Postgres service`

### Task 4: `scripts/deploy-ecs.cjs`

**Files:**
- Create: `scripts/deploy-ecs.cjs`, `test/_test-deploy-ecs.cjs`
- Uses: `test/fixtures/aws/*.json` from Task 0 B

**Interfaces:**
- CLI: `deploy-ecs.cjs settings --target <staging|production>` reads the JSON in env `AWS_SETTINGS` and prints `region=`, `role-arn=`, `ecr-repository=`, `cluster=`, `service=`, `container=` lines for `$GITHUB_OUTPUT`.
- CLI: `deploy-ecs.cjs deploy --cluster <c> --service <s> --container <n> --image <uri@digest> [--timeout 1200] [--interval 15]`. Last stdout line is the verdict. Exit 0 only on READY; 1 on a red verdict; 2 on usage or a setting error.
- Exports when required as a module: `parseArgs`, `selectSettings`, `nextTaskDefinition`, `decide`.

- [ ] **Step 1: Write the harness first**, in the style of `test/_test-wait-for-vercel-deploy.cjs` (`ok`, `eq`, `throws`, pass count, non-zero exit on any failure):
  - `selectSettings`: returns the six keys for a target; throws `missing pipeline.app.aws.production.cluster` for an empty key; throws `no settings for staging` on a single-tier JSON; throws on invalid JSON without printing the input.
  - `nextTaskDefinition(current, container, image)`: drops `taskDefinitionArn`, `revision`, `status`, `requiresAttributes`, `compatibilities`, `registeredAt`, `registeredBy`, `deregisteredAt`; replaces only the named container's image; leaves a sidecar untouched; throws `container "web" not found; task definition has: app, proxy`; returns `{ unchanged: true }` when the container already runs that image.
  - `decide(service, newArn)`, one case per row: READY; FAILED with the reason; ROLLED_BACK (a FAILED deployment on `newArn` exists and the primary is an older revision); SUPERSEDED (primary is a different, newer revision); WAIT; INVALID for no service, status not `ACTIVE`, no primary deployment, `deploymentController.type` other than `ECS`.
  - `parseArgs`: unknown flag and missing required flag both throw.
- [ ] **Step 2: Run, expect FAIL** — `node test/_test-deploy-ecs.cjs`.
- [ ] **Step 3: Implement.** Pure functions first. The CLI calls `aws ... --output json` through `execFileSync` with an argument array, never a shell string. `deploy`: describe the service, `decide` once to refuse an INVALID service before changing anything; describe the task definition; `nextTaskDefinition`; unless unchanged, `register-task-definition --cli-input-json file://<tmp>` and `update-service --task-definition <newArn>`; poll `describe-services` until `decide` is terminal or the timeout passes (TIMEOUT, red). Verdict line: `READY <taskDefinitionArn> <image>`, or `<VERDICT> <detail>`.
- [ ] **Step 4: Gate.**
- [ ] **Step 5: Commit** — `feat(deploy): deploy-ecs.cjs rolls an ECS service and decides the verdict`

### Task 5: `deploy-aws-ecs.yml`

**Files:**
- Create: `.github/workflows/deploy-aws-ecs.yml`
- Test: `test/test_hygiene.sh:10` and `:15` (add `deploy-aws-ecs` to both loops)

**Interfaces:**
- Inputs: `forge-ci-ref` (required), `integration-branch` (required), `production-branch` (default `main`), `aws` (required, JSON keyed by `staging` / `production`), `dockerfile` (default `Dockerfile`), `context` (default `.`), `build-args` (default empty; newline-separated `KEY=value`, not for secrets), `runner` (default `ubuntu-latest`), `runbook-path` (default `docs/runbooks/developer-workflow.md`). No `secrets:` block.
- Check run: `deploy / deploy` with the caller job id `deploy`.

- [ ] **Step 1: Failing tests** — the two loops; the workflow contains `id-token: write`, `production-app`, `staging-app`, `cancel-in-progress: false`, `deploy-failure`.
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement** one job `deploy`: `runs-on: ${{ inputs.runner }}`, `timeout-minutes: 30`, permissions `contents: read`, `issues: write`, `id-token: write`, environment and concurrency keyed on the ref exactly as `migrate.yml` does with `-app` / `deploy-`. Header comment in the house style: design bullets, prerequisites, live gate. Steps, in this order:
  1. checkout (fetch-depth 1); checkout forge-ci at `forge-ci-ref` into `.forge-ci`, `persist-credentials: false`; setup-node 22, `package-manager-cache: false`.
  2. "Resolve target": the same mapping step as `migrate.yml:113-127`.
  3. "Read AWS settings": `AWS_SETTINGS: ${{ inputs.aws }}` and `TARGET` in `env:`; `node .forge-ci/scripts/deploy-ecs.cjs settings --target "$TARGET" >> "$GITHUB_OUTPUT"`.
  4. `aws-actions/configure-aws-credentials@<sha> # vN` with `role-to-assume` and `aws-region` from step 3 and `role-session-name: forge-ci-deploy`.
  5. "Build and push image": resolve the repository URI with `aws ecr describe-repositories`; if `aws ecr describe-images --image-ids imageTag="$SHA"` succeeds, skip the build; otherwise `aws ecr get-login-password | docker login --username AWS --password-stdin "$registry"`, `docker build -f "$DOCKERFILE"` with one `--build-arg` per line of `BUILD_ARGS`, `docker push`. Output `ref=<uri>@<digest>` with the digest read back from ECR.
  6. "Deploy": run `deploy-ecs.cjs deploy`, `tee` the output, write the last line to `$GITHUB_STEP_SUMMARY` and to the step output `line`, exit with the script's status (the `set +e` / `PIPESTATUS` pattern from `deploy-status.yml`).
  7. "Open or update failure issue": `if: failure() && github.ref_name == inputs.production-branch`, the `deploy-status.yml` script with label `deploy-failure`, title `deploy failed on <branch>: <service> (<shortSha>)`, body naming the failed step and the verdict line.
- [ ] **Step 4: Gate.**
- [ ] **Step 5: Commit** — `feat(deploy): deploy-aws-ecs.yml`

### Task 6: Fixture consumer and hygiene

**Files:**
- Create: `test/fixtures/consumer-aws-ecs/.github/workflows/{gates,open-pr,cross-model-review,deploy}.yml`
- Test: `test/test_hygiene.sh`

- [ ] **Step 1: Failing tests:** the four fixture files exist; `deploy.yml` contains `needs: migrate`, `uses: ./.forge-ci/actions/migrate`, `database-url: ${{ secrets.DATABASE_URL }}`, `workflow_dispatch:` and `if: github.event_name == 'push'`; across `.github/workflows/*.yml`, `id-token` appears in `deploy-aws-ecs.yml` only; in the fixture `deploy.yml`, `id-token: write` appears once, under the `deploy` job.
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Write the fixtures.** `gates`, `open-pr`, `cross-model-review`: copies of `consumer-single-tier` with `migrations-dir: db/migrations`. `deploy.yml`: `on: push: branches: [main]` plus the `workflow_dispatch` bootstrap input from the migrate fixtures; workflow permissions `contents: read`; job `migrate` (a normal job: `runs-on: codebuild-example-migrate-${{ github.run_id }}-${{ github.run_attempt }}`, `timeout-minutes: 15`, permissions `contents: read` and `issues: write`, `environment: production-db`, concurrency `migrate-production` never cancelled, the two checkouts, then the action with `integration-branch: main`, `migrations-dir: db/migrations`, `bootstrap`, `database-url`); job `deploy` (`needs: migrate`, `if: github.event_name == 'push'`, permissions `contents: read`, `issues: write`, `id-token: write`, `uses: NetNerd-Ventures/forge-ci/.github/workflows/deploy-aws-ecs.yml@v1` with `forge-ci-ref: v1`, `integration-branch: main` and an `aws` JSON of example values).
- [ ] **Step 4: Gate.**
- [ ] **Step 5: Commit** — `test: consumer-aws-ecs fixture and id-token hygiene`

### Task 7: README, CHANGELOG, AGENTS, STATE

**Files:**
- Modify: `README.md` (intro lines 7-12; new `## Deploy targets` between "Two modes" and `## Workflows`, line 102; `### actions/migrate` after `### migrate.yml`; `### deploy-aws-ecs.yml` after `### deploy-status.yml`; "Consumer prerequisites"; "Secrets"), `CHANGELOG.md` (new `## 1.5.0` entry, undated until release), `AGENTS.md` (lines 62-64 layout: seven workflows and `actions/`; the `${{ }}` rule covers the action; lines 107-109: plans live in `docs/plans/`), `brain/STATE.md`
- Test: `test/test_hygiene.sh`

- [ ] **Step 1: Failing test:** README contains `deploy-aws-ecs.yml`, `actions/migrate`, `What must already exist`, `environment:production-app` and `Called workflows`.
- [ ] **Step 2: Write.** README: the targets table from the spec; both input tables read from the files; "What must already exist" for `aws-ecs` (OIDC provider; trust policy JSON with `sub` `repo:<owner>/<repo>:environment:production-app`; the role's actions: `ecr:GetAuthorizationToken`, `ecr:DescribeRepositories`, `ecr:DescribeImages`, the ECR push actions on the repository, `ecs:DescribeServices`, `ecs:DescribeTaskDefinition`, `ecs:RegisterTaskDefinition`, `ecs:UpdateService`, `iam:PassRole` on the task and execution roles; ECS rolling controller; circuit breaker recommended); a "Private database" subsection (why the migrate job lives in the caller: called workflows and self-hosted runners; the runner's identity holds nothing; not on public repositories; bootstrap is `gh workflow run deploy.yml -f bootstrap=true --ref <branch>`); the `-app` environments. CHANGELOG: what is new, that no existing caller changes, the one behaviour change (no issue when a checkout fails before the action), the pinned action release.
- [ ] **Step 3: Gate.**
- [ ] **Step 4: Commit** — `docs: deploy targets, actions/migrate, deploy-aws-ecs (1.5.0)`

## Post-merge verification (human only)

1. Push the branch on Andy's go; `self-test` green including `action smoke`. Open a draft PR; `/second-opinion` before it leaves draft.
2. Before `v1` moves, point one existing Vercel + Supabase consumer's `migrate.yml` at the branch (`@feat/deploy-targets` and `forge-ci-ref: feat/deploy-targets`) on a throwaway branch of that consumer: a push touching a migration applies it, a dispatch is a dry run. Revert the pin.
3. On the AWS consumer: push to the integration branch. `migrate` runs on the in-network runner and the ledger advances; `deploy` ends `READY` with the task definition and digest in the summary. Push a commit that fails the container health check: red, and on the production branch a `deploy-failure` issue. Dispatch from a feature branch: refused before any credential step.
4. Merge, `CHANGELOG.md` date, tag `v1.5.0`, move `v1`. Andy only.
