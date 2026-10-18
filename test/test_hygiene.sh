# shellcheck shell=bash
# Extraction hygiene: no source-project leftovers, both fixture modes exist,
# and no event data leaks into run: blocks outside env:.

# No source-project-specific value may survive extraction (CHANGELOG.md excepted).
hits=$(grep -rniE 'lolliforce|LF_CI_APP|agency-admin|agency-portal|jr-law|platform/supabase|@lolliforce/ui' \
  --exclude=CHANGELOG.md --exclude=test_hygiene.sh --exclude-dir=.git --exclude-dir=node_modules . || true)
assert_eq "" "$hits" "no source-project-specific strings remain"

for wf in gates open-pr cross-model-review ai-review deploy-gate migrate deploy-status promote; do
  assert_file ".github/workflows/$wf.yml" "workflow $wf exists"
  assert_contains "$(cat ".github/workflows/$wf.yml")" "forge-ci-ref:" "$wf declares forge-ci-ref"
done
# forge-ci is private: every checkout of it must carry the minted app token.
for wf in gates cross-model-review ai-review deploy-gate migrate deploy-status; do
  assert_contains "$(cat ".github/workflows/$wf.yml")" "token: \${{ steps.forge-ci-token.outputs.token }}" "$wf checks out forge-ci with the app token"
done
for wf in gates open-pr cross-model-review ai-review deploy-gate migrate deploy-status; do
  assert_file "test/fixtures/consumer-single-tier/.github/workflows/$wf.yml" "single-tier caller $wf"
done
assert_eq "" "$(ls test/fixtures/consumer-single-tier/.github/workflows/promote.yml 2>/dev/null)" "single-tier has no promote caller"

# No ${{ }} inside any run: block (event data must arrive through env:).
# A run: | block ends at the first non-blank line whose indentation is <= the
# indentation of the "run: |" line itself -- not at the first line starting
# with "- ", which also matches a markdown list item inside a heredoc body
# (e.g. a PR-body "- [ ] ..." line), and would end the block early.
bad=$(awk '
FNR==1 { inrun=0 }
inrun && $0 !~ /^[[:space:]]*$/ {
  match($0, /^[[:space:]]*/)
  if (RLENGTH <= runIndent) inrun=0
}
match($0, /^[[:space:]]*run: \|/) {
  match($0, /^[[:space:]]*/)
  runIndent = RLENGTH
  inrun = 1
  next
}
inrun && /\$\{\{/ { print FILENAME": "$0 }
' .github/workflows/*.yml || true)
assert_eq "" "$bad" "no expression interpolation inside run blocks"

assert_contains "$(cat .github/workflows/gates.yml)" "pnpm install --frozen-lockfile" "gates supports pnpm"
assert_contains "$(cat .github/workflows/gates.yml)" "uses: pnpm/action-setup@" "gates pins pnpm/action-setup"

assert_contains "$(cat .github/workflows/migrate.yml)" "--bootstrap --yes" "migrate supports bootstrap dispatch"
for fixture in consumer-single-tier consumer-two-tier; do
  assert_contains "$(cat "test/fixtures/$fixture/.github/workflows/migrate.yml")" "workflow_dispatch:" "$fixture migrate declares workflow_dispatch"
  assert_contains "$(cat "test/fixtures/$fixture/.github/workflows/migrate.yml")" "inputs.bootstrap" "$fixture migrate forwards bootstrap"
done

# The AI review check name is a ruleset context and the deploy gate's input:
# `ai-review / ai review` = caller job id + this job name. Freeze it: exactly
# one job, named `ai review`, so there is only ever one check from it.
air=.github/workflows/ai-review.yml
assert_eq "1" "$(awk '/^jobs:/{j=1;next} j && /^  [A-Za-z0-9_-]+:[[:space:]]*$/{n++} END{print n+0}' "$air")" "ai-review.yml has exactly one job"
assert_eq "1" "$(grep -cE '^    name: ai review$' "$air")" "ai-review.yml job name is frozen as 'ai review'"
assert_eq "1" "$(grep -c 'secrets.GITHUB_TOKEN' "$air")" "ai-review.yml: GITHUB_TOKEN reaches exactly one step (the poster)"
assert_eq "$(grep -c 'uses: actions/checkout@' "$air")" "$(grep -c 'persist-credentials: false' "$air")" "ai-review.yml: every checkout drops credentials"
assert_eq "1" "$(grep -cE '^    name: deploy gate$' .github/workflows/deploy-gate.yml)" "deploy-gate.yml job name is frozen as 'deploy gate'"
for fixture in consumer-single-tier consumer-two-tier; do
  assert_contains "$(cat "test/fixtures/$fixture/.github/workflows/ai-review.yml")" "  ai-review:" "$fixture ai-review caller job id is ai-review"
done
assert_contains "$(cat test/fixtures/consumer-single-tier/.github/workflows/deploy-gate.yml)" "  deploy-gate:" "deploy-gate caller job id is deploy-gate"
