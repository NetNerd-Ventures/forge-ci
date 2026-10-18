# forge-ci

Reusable GitHub Actions workflows + the scripts they run, consumed by other
repos at a pinned tag (`uses: NetNerd-Ventures/forge-ci/.github/workflows/<wf>.yml@v1`).
Private repo (Actions access: organization); jobs that check it out mint
a `forge-ci-app` token (README "Why this repo is private"). Node 22, no npm dependencies, no `package.json`.

`scripts/cross-model-review.mjs` feeds a *consumer* repo's `<base>:CLAUDE.md`
to the reviewing model as "project rules" — not this file. Keep consumer
`CLAUDE.md` files short. This file is the canonical working notes for *this* repo.

## Context & handoff

Every tool (Claude Code, Codex, Cursor, Grok Bot, cloud agents) reads
`brain/STATE.md` first. At session end, update STATE.md (open threads, next
step, branch/PR) **in the same PR** as the work, and run the portfolio
reporter if it is available locally.

Repo is canonical for engineering facts, state, and ADRs. The wiki page
`LLM Wiki/Projects/forge-ci.md` (`[[Projects/forge-ci]]`) holds business
context and links here.

## Hard constraints

This repo **is** forge-ci (the provider). Do not add consumer caller
workflows, change existing workflows, or move release tags unless Andy asks.
Consumers pin `uses: ...@v1` with `forge-ci-ref: v1`. Only NetNerd-Ventures
repos can `uses:` this private repo. `open-pr` `auto-merge` stays `false`
unless Andy has standing approval for that repo; keep PRs draft; never merge
without his go for that PR.

Superpowers (obra/superpowers) is mandatory for code work: brainstorm → plan
→ TDD/execute, then review and verify. Finishing a branch may only open/keep
a draft PR or keep the branch.

Ponytail (DietrichGebert/ponytail) is mandatory in `full` mode: smallest
change that meets the criteria, reuse first, YAGNI. Its minimalism does not
skip tests.

Why: `LLM Wiki/Decisions/2026-10-17-ai-swe-hard-constraints.md`.

## Required skills

Guaranteed minimum:

- **Forge CI** — this repo *is* the workflows (`gates`, `open-pr`, `migrate`,
  `deploy-status`, `promote`, `cross-model-review`). Do not add a nested
  caller of itself.
- **Superpowers** (obra/superpowers; Claude: `superpowers@claude-plugins-official`)
- **Ponytail** (DietrichGebert/ponytail, `full` mode)
- **Forge** (Andy's Claude plugin `forge@andybass-forge`, repo andybass/forge:
  `/catchup`, `/wrap`, project-brain)

No repo-local `.claude/skills/*` extras.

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

- `.github/workflows/` — six `workflow_call` workflows: `gates`, `open-pr`,
  `cross-model-review`, `migrate`, `deploy-status`, `promote` (two-tier
  only), plus `self-test`. Design notes live as header comments in each file.
- `scripts/` — `migrate.sh`, `apply-rulesets.sh`, `check-migration-drift.cjs`,
  `wait-for-vercel-deploy.cjs`, `cross-model-review.mjs` (+ `.config.json`).
- `rulesets/` — `integration.json`, `production.json` templates rendered by
  `apply-rulesets.sh`.
- `test/fixtures/consumer-two-tier/`, `consumer-single-tier/` — canonical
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

No `docs/` directory. Non-trivial work gets a plan in `~/.claude/plans/`.
