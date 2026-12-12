# Review model chosen by the change — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The cross-model review picks a cheaper model for ordinary changes and keeps the stronger one for risky or large changes. For OpenAI that is `gpt-6.1-terra` (light, $1/$5 per million tokens) and `gpt-6.1-sol` (strong, $2/$10).

**Architecture:** An optional `lightModels` map and a `routing` block in `cross-model-review.config.json`. A pure `chooseTier(diff, config)` reads the changed paths and changed lines out of the diff and returns `light` or `strong` with a reason. `modelFor(vendor, tier, config)` returns `lightModels[vendor]` for the light tier when the vendor has one, else `models[vendor]`. `callVendor` and `review` take the tier; fallback vendors keep it. The comment, the step summary and the dry run name the tier and why. A config without `lightModels` behaves exactly as today.

**Tech Stack:** Node 22 ESM script, CommonJS test harness `test/_test-cross-model-review.cjs`, bash `test/run.sh`, actionlint, shellcheck.

**Spec:** Andy, 2026-12-12: make the forge-ci review model selection dynamic. Decisions: ordinary code goes to Terra (light); only changes that look risky or are large go to Sol (strong); only OpenAI gets a light model in this version.

## Global Constraints

- Routing rule, in order: every changed path matches `routing.lightPaths` (docs, Markdown, tests) → light. Else a changed path matches `routing.riskyPaths`, a changed `+`/`-` line matches `routing.riskyLines`, or the diff is over `routing.strongAboveBytes` → strong. Else light.
- Patterns are case-insensitive regular expressions from the config, so a consumer tunes them through the existing `config-path` input.
- Routing is a cost choice, not a gate: the review still runs and still blocks on critical/high findings at either tier. A PR that avoids the keywords gets the light model, not no review. Documented in the header comment and README.
- The reason names a path or the size, never the text of a matched line (a changed line can hold a secret).
- `lightModels` ids follow the existing rule: looked up in the vendor's docs, with a `lightLookedUp` date. `gpt-6.1-terra` was confirmed on developers.openai.com/api/docs/models/gpt-6.1-terra on 2026-12-12.
- No new dependency, no `${{ }}` in `run:`, secrets only in `env:`.

## Review Focus

- Backward compatibility: a consumer config with no `lightModels` loads and routes every review to `models[vendor]`, with no tier text in the comment.
- `loadConfig` rejects a `lightModels` entry for an unknown vendor, an empty id, a missing `lightLookedUp` date, a missing or invalid `routing` block, and a pattern that is not a valid regular expression.
- Fallback: when OpenAI fails on a light review, xAI is called with its own model (it has no light one).
- PR #14 and PR #25 edit the same script; this change adds functions and an argument instead of reshaping existing ones, so their rebase stays mechanical.

---

### Task 1: Config and tier selection

**Files:**
- Modify: `scripts/cross-model-review.config.json` (`lightModels`, `lightLookedUp`, `routing`, `_comment`)
- Modify: `scripts/cross-model-review.mjs` (`loadConfig`, new `chooseTier`, new `modelFor`)
- Test: `test/_test-cross-model-review.cjs`

**Interfaces:**
- Produces: `chooseTier(diff: string, config) -> { tier: 'light'|'strong', reason: string }` and `modelFor(vendor, tier, config) -> string`.

- [x] **Step 1: Write the failing tests** for config shape, validation, `chooseTier` (docs-only, tests-only, workflow path, risky line in an ordinary file, risky word only in context lines, size threshold, ordinary code, empty diff, config without `lightModels`) and `modelFor`.
- [x] **Step 2: Run them and see them fail**
- [x] **Step 3: Implement**
- [x] **Step 4: Gate**

**Gate:** `node test/_test-cross-model-review.cjs`

### Task 2: Use the tier for the call, the comment, the summary and the dry run

**Files:**
- Modify: `scripts/cross-model-review.mjs` (`callVendor`, `review`, `renderComment`, `renderSummary`, `main`, header comment)
- Test: `test/_test-cross-model-review.cjs`

- [x] **Step 1: Write the failing tests**: the comment and the summary name the tier and reason when present and stay unchanged when absent; the dry run prints `model tier:` and the light model for a docs-only change in a temporary consumer repo.
- [x] **Step 2: Run them and see them fail**
- [x] **Step 3: Implement**
- [x] **Step 4: Gate**

**Gate:** `node test/_test-cross-model-review.cjs`

### Task 3: Docs, state, full gate

**Files:**
- Modify: `README.md` (review section: model tiers, routing, tuning through `config-path`)
- Modify: `CHANGELOG.md` (Unreleased entry)
- Modify: `brain/STATE.md`

- [x] **Step 1: Write the docs**
- [ ] **Step 2: Full gate** (local sandbox: all JS harnesses but `_test-migrate-sh.cjs`, `test_hygiene.sh`, `test_cross_model_review_setup.sh`, actionlint and shellcheck pass; `_test-migrate-sh.cjs`, `test_open_pr.sh` and `test_apply_rulesets.sh` fail identically on unmodified `main` because the sandbox blocks their temp dirs. CI runs the full gate.)

**Gate:** `bash test/run.sh && actionlint .github/workflows/*.yml test/fixtures/*/.github/workflows/*.yml && shellcheck -x scripts/*.sh test/*.sh`

## Post-merge verification

- Andy: release as `v1.6.0` and move `v1` only on his go.
- On the first consumer PR after `v1` moves, the sticky comment names `gpt-6.1-terra` for an ordinary change and `gpt-6.1-sol` for a change touching auth or workflows.
