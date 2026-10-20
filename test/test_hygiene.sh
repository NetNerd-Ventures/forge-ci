# shellcheck shell=bash
# Extraction hygiene: no source-project leftovers, both fixture modes exist,
# and no event data leaks into run: blocks outside env:.

# No source-project-specific value may survive extraction (CHANGELOG.md excepted).
hits=$(grep -rniE 'lolliforce|LF_CI_APP|agency-admin|agency-portal|jr-law|platform/supabase|@lolliforce/ui' \
  --exclude=CHANGELOG.md --exclude=test_hygiene.sh --exclude-dir=.git --exclude-dir=node_modules . || true)
assert_eq "" "$hits" "no source-project-specific strings remain"

for wf in gates open-pr cross-model-review migrate deploy-status promote; do
  assert_file ".github/workflows/$wf.yml" "workflow $wf exists"
  assert_contains "$(cat ".github/workflows/$wf.yml")" "forge-ci-ref:" "$wf declares forge-ci-ref"
done
# forge-ci is private: every checkout of it must carry the minted app token.
for wf in gates cross-model-review migrate deploy-status; do
  assert_contains "$(cat ".github/workflows/$wf.yml")" "token: \${{ steps.forge-ci-token.outputs.token }}" "$wf checks out forge-ci with the app token"
done
for wf in gates open-pr cross-model-review migrate deploy-status; do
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

cmr_yml=$(cat .github/workflows/cross-model-review.yml)
assert_contains "$cmr_yml" "uses: pnpm/action-setup@" "cross-model-review pins pnpm/action-setup"
assert_contains "$cmr_yml" "detect-package-manager.sh" "cross-model-review detects the caller package manager"
assert_contains "$cmr_yml" "pnpm-version:" "cross-model-review declares optional pnpm-version"
assert_contains "$cmr_yml" "cache: \${{ steps.pm.outputs.cache }}" "cross-model-review caches only the detected manager"
assert_contains "$cmr_yml" "package-manager-cache: false" "cross-model-review disables auto-cache on the pnpm setup-node path"
assert_eq "2" "$(grep -c "uses: actions/setup-node@" .github/workflows/cross-model-review.yml)" "cross-model-review has a pnpm setup-node path and an unchanged npm path"
cmr_setup_node_line=$(grep -n "uses: actions/setup-node@" .github/workflows/cross-model-review.yml | head -n1 | cut -d: -f1)
cmr_pnpm_setup_line=$(grep -n "uses: pnpm/action-setup@" .github/workflows/cross-model-review.yml | head -n1 | cut -d: -f1)
cmr_order=0
if [ "$cmr_pnpm_setup_line" -lt "$cmr_setup_node_line" ]; then
  cmr_order=1
fi
assert_eq "1" "$cmr_order" "cross-model-review runs pnpm/action-setup before setup-node"

assert_contains "$(cat .github/workflows/migrate.yml)" "package-manager-cache: false" "migrate disables setup-node auto-cache"
assert_contains "$(cat .github/workflows/deploy-status.yml)" "package-manager-cache: false" "deploy-status disables setup-node auto-cache"

assert_file "test/fixtures/package-managers/pnpm-lock/pnpm-lock.yaml" "pnpm lock fixture"
assert_file "test/fixtures/package-managers/pnpm-field/package.json" "pnpm packageManager fixture"
assert_file "test/fixtures/package-managers/npm/package-lock.json" "npm fixture"

assert_contains "$(cat .github/workflows/migrate.yml)" "--bootstrap --yes" "migrate supports bootstrap dispatch"
for fixture in consumer-single-tier consumer-two-tier; do
  assert_contains "$(cat "test/fixtures/$fixture/.github/workflows/migrate.yml")" "workflow_dispatch:" "$fixture migrate declares workflow_dispatch"
  assert_contains "$(cat "test/fixtures/$fixture/.github/workflows/migrate.yml")" "inputs.bootstrap" "$fixture migrate forwards bootstrap"
done
