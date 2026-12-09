# forge-ci

Reusable GitHub Actions workflows + the scripts they run, consumed by other
repos at a pinned tag (`uses: NetNerd-Ventures/forge-ci/.github/workflows/<wf>.yml@v1`).
Public repo (MIT); jobs that check it out use the caller's `GITHUB_TOKEN`
(README "Public repo, any organization"). Node 22, no npm dependencies, no `package.json`.

This file is also data: `scripts/cross-model-review.mjs` feeds a consumer's
`<base>:CLAUDE.md`, with any `@AGENTS.md` line replaced by `<base>:AGENTS.md`,
to the reviewing model as "project rules". Keep it short
and about working in this repo.

## Context & handoff

Every tool (Claude Code, Codex, Cursor, Grok Bot, cloud agents) reads this file, then
`brain/STATE.md`. At session end, update STATE.md (open threads, next step, branch/PR)
**in the same PR** as the work, and run the portfolio reporter if it is available locally.
This repo is canonical for engineering facts, state, and ADRs. The wiki page holds business
context and links here: `LLM Wiki/Projects/software-development-factory.md` (Obsidian `[[Projects/software-development-factory]]`).
forge-ci has no page of its own; the registry files it under Software Development Factory.

`brain/Decisions/` is not in this checkout. Do not invent decision notes; if one is needed,
ask Andy to commit the laptop copy.

## Hard constraints

Forge CI via NetNerd-Ventures/forge-ci reusable workflows `@v1` (`forge-ci-ref: v1`); keep
`open-pr` `auto-merge: false`; org repos only. PRs stay draft; no merge, deploy, or
migrate-to-prod without Andy's go for that PR. Superpowers is mandatory for all code work.
Ponytail is mandatory in `full` mode (do not switch it off). Why: wiki Decision
`LLM Wiki/Decisions/2026-10-17-ai-swe-hard-constraints.md`. Do not paste that block here.

This repo **is** Forge CI: it publishes the reusable workflows other org repos call.
Its own CI is `.github/workflows/self-test.yml`. Never move the `v1` tag, cut a release tag,
or merge without Andy's go. Consumers pin `@v1`; a change here reaches every caller when
`v1` moves.

## Required skills

Guaranteed minimum:

- **Forge CI** (workflows) — this repo publishes the workflows; `self-test.yml` is its own CI
- **Superpowers** (obra/superpowers) — Claude: `superpowers@claude-plugins-official`;
  Codex: `superpowers@superpowers-dev`
- **Ponytail** (DietrichGebert/ponytail) — `ponytail@ponytail`, default `full` mode
- **Forge** (Andy's Claude plugin `forge@netnerd-forge`, repo NetNerd-Ventures/forge: `/catchup`,
  `/wrap`, project-brain)

## Commands

```bash
bash test/run.sh                                   # all JS harnesses + shell tests (what CI runs)
node test/_test-migrate-sh.cjs                     # one harness; same for _test-*.cjs
actionlint .github/workflows/*.yml test/fixtures/*/.github/workflows/*.yml
shellcheck -x scripts/*.sh test/*.sh
```

CI (`.github/workflows/self-test.yml`) runs exactly those three on every
push/PR. actionlint v1.7.7 pinned there; `.actionlint.yaml` is the config.

## Layout

- `.github/workflows/` — seven `workflow_call` workflows: `gates`, `open-pr`,
  `cross-model-review`, `migrate`, `deploy-status`, `deployment-status`
  (handoff targets), `promote` (two-tier only), plus `self-test`. Design notes live as header comments in each file.
- `scripts/` — `migrate.sh`, `apply-rulesets.sh`, `check-migration-drift.cjs`,
  `wait-for-vercel-deploy.cjs`, `wait-for-github-deployment.cjs`, `cross-model-review.mjs` (+ `.config.json`).
- `rulesets/` — `integration.json`, `production.json` templates rendered by
  `apply-rulesets.sh`.
- `test/fixtures/consumer-two-tier/`, `consumer-single-tier/`, `consumer-handoff/` — canonical
  caller workflows; `fake-gh/` stubs `gh`. `test/lib.sh` = shell assertions.
- `README.md` — the consumer-facing contract (inputs tables, secrets,
  prerequisites, two modes). `CHANGELOG.md` — one entry per release tag.

## Rules scripts must follow

- Scripts run from a nested `.forge-ci/scripts/` checkout with the consumer
  repo as cwd. Locate the consumer via `REPO_ROOT` (default `process.cwd()`
  / `$PWD`), never via the script's own parent directory.
  `apply-rulesets.sh` is the exception: it is run by a human from this repo
  and finds `rulesets/` relative to itself.
- Every reusable workflow declares `forge-ci-ref`; workflows that run
  scripts check forge-ci out at that ref. `test/test_hygiene.sh` asserts this.
- No `${{ }}` inside any `run:` block; event data arrives through `env:`.
  `test_hygiene.sh` scans for it.
- No source-project strings (the extracted-from project's names, app names) anywhere but
  `CHANGELOG.md`; hygiene test greps for them.
- Third-party actions are pinned to a full SHA with a `# vN` comment.
- Secrets are only ever in `env:`; never echoed, never in URLs, no `set -x`.
- Every script change gets a case in its `test/_test-*.cjs` harness
  (`shellcheck` SC2015-style findings fail CI, so no `a && b || c`).

## Env var names

`REPO_ROOT`, `MIGRATIONS_DIR`, `MIGRATION_LEDGER_TABLE`, `MIGRATE_ENV_FILE`,
`MIGRATE_LOGS_DIR`, `MIGRATE_TRACKED_REF`, `DATABASE_URL`, `VERCEL_TOKEN`,
`GITHUB_TOKEN`, `GITHUB_STEP_SUMMARY`. Defaults documented in each script's
header comment.

## Branches and releases

- Single branch `main`; no integration branch. Commits are conventional
  (`feat(gates):`, `fix(migrate):`, `ci:`, `docs:`, `test:`).
- Release = CHANGELOG entry + immutable `v1.x.y` tag + force-move `v1`
  (`git tag -f v1 v1.x.y`). No release workflow; tagging is manual and only
  when asked. Consumers pin `@v1` and `with: forge-ci-ref: v1`.

## Plans

Non-trivial work gets a plan in `docs/plans/`; finished ones move to `docs/plans/completed/`.
