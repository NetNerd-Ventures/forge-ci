# Reviewer selection by configured keys — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The cross-model review uses only vendors whose API key is set. It prefers a vendor that did not write the change, and falls back to the authoring vendor only when no other vendor's key is configured.

**Architecture:** `chooseReviewer(aiVendors, config, available)` filters the existing cross-vendor order to `available` (the vendors whose key env var is non-empty). If that leaves nothing, the order becomes the available author vendors, and the result carries `selfReview: true`. `main()` computes `available` from `KEY_ENV` and adds a same-vendor note to the comment. Zero keys still fail the check.

**Tech Stack:** Node 22 ESM script, CommonJS test harness `test/_test-cross-model-review.cjs`, bash `test/run.sh`, actionlint, shellcheck.

**Spec:** Andy, 2026-12-08: "If the user configures more than one key, then the process should use that LLM to do the review, but only one key will result in the model that wrote the code is the one that does the code review."

## Global Constraints

- A missing review never reads as a clean one. With no key set, the check fails and the comment names the three secrets.
- A vendor that wrote the change reviews it only when no non-author vendor has a key. A configured independent vendor whose API fails does not hand the review back to the author; the check fails as today.
- A same-vendor review is labelled as one in the sticky comment and in the step summary.
- Secret values are never printed; only env var names.

## Review Focus

- One key, human-only change: that vendor reviews, and `selfReview` is false (there is no author vendor).
- Two keys, both of them authors (mixed Anthropic+OpenAI change, xAI unset): no reviewer, the check fails (Ruling after the security review: self-review only with exactly one key, so forged trailers cannot pick it).
- Key env var set to an empty string counts as not set.
- `--dry-run` prints the available vendors and whether the review would be same-vendor.
- PR #14 (`task/CMD-016-fail-closed-review`) edits the same file; this change keeps `chooseReviewer`'s existing shape so the rebase is mechanical.

---

### Task 1: Availability-aware reviewer selection

**Files:**
- Modify: `scripts/cross-model-review.mjs` (header comment, `chooseReviewer`, `main`)
- Test: `test/_test-cross-model-review.cjs` (reviewer selection section)

**Interfaces:**
- Produces: `chooseReviewer(aiVendors: string[], config, available: string[] = VENDORS) -> { primary: string|null, order: string[], selfReview: boolean }`, and `availableVendors(env) -> string[]` (vendors whose `KEY_ENV` var is non-empty, in `VENDORS` order).

- [x] **Step 1: Write the failing tests**

Existing assertions gain `selfReview: false` and keep their orders (default `available` = all three). New:
```js
eq(chooseReviewer(['anthropic'], config, ['anthropic', 'xai']), { primary: 'xai', order: ['xai'], selfReview: false }, 'two keys: the non-author key reviews');
eq(chooseReviewer(['anthropic'], config, ['anthropic']), { primary: 'anthropic', order: ['anthropic'], selfReview: true }, 'one key, the author: same-vendor review');
eq(chooseReviewer(['anthropic', 'openai'], config, ['anthropic', 'openai']), { primary: 'anthropic', order: ['anthropic', 'openai'], selfReview: true }, 'mixed, only author keys: self-review');
eq(chooseReviewer([], config, ['openai']), { primary: 'openai', order: ['openai'], selfReview: false }, 'human-only, one key: not a self-review');
eq(chooseReviewer(['anthropic'], config, []), { primary: null, order: [], selfReview: false }, 'no keys: nobody to ask');
eq(availableVendors({ ANTHROPIC_API_KEY: 'x', OPENAI_API_KEY: '', XAI_API_KEY: 'y' }), ['anthropic', 'xai'], 'empty string is not a key');
```
The invariant loop ("no author vendor ever appears in the order") is kept for the default `available` only.

- [x] **Step 2: Run to verify they fail**

Run: `node test/_test-cross-model-review.cjs`
Expected: FAIL on the new assertions (`availableVendors` is not exported; `selfReview` missing).

- [x] **Step 3: Implement**

In `chooseReviewer`, compute the existing order, then `order.filter(v => available.includes(v))`. If empty, `order = aiVendors.filter(v => available.includes(v))` with `selfReview = order.length > 0`. `primary = order[0] ?? null`. Keep the config guard on `fallback` including itself.
In `main()`: `const available = availableVendors(process.env)`. Dry run prints `available keys:` and `same-vendor review: yes|no`. When `order` is empty, throw `no review API key is set (ANTHROPIC_API_KEY, OPENAI_API_KEY, XAI_API_KEY); a missing review is not a clean review`. That reaches `reportFailure` like every other failed run. When `selfReview`, prepend to `note`: `Same-vendor review: <vendor> wrote this change and is the only vendor with a key configured. Add another vendor's key for an independent review.` Update the header comment's selection rules.

- [x] **Step 4: Run to verify they pass**

Run: `node test/_test-cross-model-review.cjs && bash test/run.sh`
Expected: all pass, 0 failed.

- [x] **Step 5: Commit**

`feat: review with the vendors whose keys are set; same-vendor only when no other key`

### Task 2: Docs

**Files:**
- Modify: `README.md` (cross-model-review input table and org-secrets list), `.github/workflows/cross-model-review.yml` (header comment), `CHANGELOG.md` (Unreleased), `brain/STATE.md`

- [x] **Step 1:** README: the three keys are each optional, at least one is needed; describe the selection rule in one paragraph (independent vendor first, same-vendor only when it holds the only key, no key fails).
- [x] **Step 2:** Workflow header comment: same rule, one line.
- [x] **Step 3:** CHANGELOG `## Unreleased` entry; STATE line for this branch.
- [x] **Step 4: Gate**

Run: `bash test/run.sh && actionlint && shellcheck scripts/*.sh test/*.sh`
Expected: 0 failed; no actionlint or shellcheck output.

- [x] **Step 5: Commit**

`docs: review keys are optional; selection rule by configured keys`

## Post-merge verification

- On a repo with only `FORGE_REVIEW_ANTHROPIC_API_KEY`, a Claude-authored ready PR gets a comment that says "Same-vendor review".
