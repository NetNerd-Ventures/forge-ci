# shellcheck shell=bash
# Extraction hygiene: no source-project leftovers, both fixture modes exist,
# and no event data leaks into run: blocks outside env:.

# No source-project-specific value may survive extraction (CHANGELOG.md excepted).
hits=$(grep -rniE 'lolliforce|LF_CI_APP|agency-admin|agency-portal|jr-law|platform/supabase|@lolliforce/ui' \
  --exclude=CHANGELOG.md --exclude=test_hygiene.sh --exclude-dir=.git --exclude-dir=node_modules --exclude-dir=.superpowers . || true)
assert_eq "" "$hits" "no source-project-specific strings remain"

for wf in gates open-pr cross-model-review migrate deploy-status deployment-status promote; do
  assert_file ".github/workflows/$wf.yml" "workflow $wf exists"
  assert_contains "$(cat ".github/workflows/$wf.yml")" "forge-ci-ref:" "$wf declares forge-ci-ref"
done
# forge-ci is public: its own checkout uses the caller's GITHUB_TOKEN, never an App.
for wf in gates cross-model-review migrate deploy-status deployment-status; do
  body="$(cat ".github/workflows/$wf.yml")"
  assert_contains "$body" "repository: NetNerd-Ventures/forge-ci" "$wf checks out NetNerd-Ventures/forge-ci"
  assert_eq "0" "$(grep -c 'forge-ci-token' <<< "$body")" "$wf mints no forge-ci App token"
done
assert_eq "0" "$(grep -c 'FORGE_CI_APP' .github/workflows/migrate.yml)" "migrate reads no FORGE_CI_APP_* secret"
assert_contains "$(cat .github/workflows/cross-model-review.yml)" "github.event.pull_request.draft == false" "cross-model-review still skips draft PRs"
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
assert_eq "" "$(grep -n 'pnpm/action-setup' .github/workflows/cross-model-review.yml || true)" "cross-model-review does not install pnpm"
assert_eq "" "$(grep -n 'detect-package-manager' .github/workflows/cross-model-review.yml || true)" "cross-model-review does not detect a package manager"
assert_eq "" "$(grep -n 'pnpm-version' .github/workflows/cross-model-review.yml || true)" "cross-model-review has no pnpm-version input"
assert_eq "" "$(grep -nE '^[[:space:]]+cache:' .github/workflows/cross-model-review.yml || true)" "cross-model-review does not set setup-node cache"
assert_contains "$cmr_yml" "package-manager-cache: false" "cross-model-review disables setup-node auto-cache"
assert_eq "1" "$(grep -c "uses: actions/setup-node@" .github/workflows/cross-model-review.yml)" "cross-model-review has one setup-node step"

assert_contains "$(cat .github/workflows/migrate.yml)" "package-manager-cache: false" "migrate disables setup-node auto-cache"
assert_contains "$(cat .github/workflows/deploy-status.yml)" "package-manager-cache: false" "deploy-status disables setup-node auto-cache"

assert_contains "$(cat .github/workflows/migrate.yml)" "--bootstrap --yes" "migrate supports bootstrap dispatch"
for fixture in consumer-single-tier consumer-two-tier; do
  assert_contains "$(cat "test/fixtures/$fixture/.github/workflows/migrate.yml")" "workflow_dispatch:" "$fixture migrate declares workflow_dispatch"
  assert_contains "$(cat "test/fixtures/$fixture/.github/workflows/migrate.yml")" "inputs.bootstrap" "$fixture migrate forwards bootstrap"
done

# deployment-status: handoff contract, GITHUB_TOKEN only, no cloud identity.
ds_yml=$(cat .github/workflows/deployment-status.yml 2>/dev/null || true)
for needle in "deployments: read" "deploy-failure" "package-manager-cache: false" "wait-for-github-deployment.cjs"; do
  assert_contains "$ds_yml" "$needle" "deployment-status contains $needle"
done
# Matrix units fail concurrently on a first production failure; a losing
# createLabel race (422 already_exists) must not drop that unit's issue.
assert_contains "$ds_yml" "createErr.status !== 422" "deployment-status tolerates a concurrent label creation"
assert_contains "$(cat .github/workflows/deploy-status.yml)" "createErr.status !== 422" "deploy-status tolerates a concurrent label creation"
assert_eq "0" "$(grep -c 'secrets\.' <<< "$ds_yml")" "deployment-status reads no secrets"
assert_eq "0" "$(grep -c '^    secrets:' <<< "$ds_yml")" "deployment-status declares no secrets block"
assert_eq "0" "$(cat .github/workflows/*.yml | grep -c 'id-token')" "no workflow requests id-token"

# Pre-existing workflows request no permission beyond what they did before.
perm_keys() { # file -> sorted unique keys under every permissions: block
  awk '
  /^[[:space:]]*permissions:[[:space:]]*$/ { match($0, /^[[:space:]]*/); pi = RLENGTH; inp = 1; next }
  inp {
    if ($0 ~ /^[[:space:]]*$/) next
    match($0, /^[[:space:]]*/)
    if (RLENGTH <= pi) { inp = 0; next }
    if ($0 ~ /^[[:space:]]+[a-z-]+:[[:space:]]*(read|write|none)/) { k = $1; sub(/:$/, "", k); print k }
  }' "$1" | sort -u | tr '\n' ' ' | sed 's/ $//'
}
assert_eq "contents issues" "$(perm_keys .github/workflows/deploy-status.yml)" "deploy-status permissions unchanged"
assert_eq "contents issues" "$(perm_keys .github/workflows/migrate.yml)" "migrate permissions unchanged"
assert_eq "contents" "$(perm_keys .github/workflows/promote.yml)" "promote permissions unchanged"
promote_yml=$(cat .github/workflows/promote.yml)
for needle in "require-staging-deployment" "inputs.require-staging-deployment" "promote-check" "package-manager-cache: false"; do
  assert_contains "$promote_yml" "$needle" "promote contains $needle"
done

# consumer-handoff fixture: the consumer deploys and migrates itself; forge-ci only watches Deployments.
ho=test/fixtures/consumer-handoff/.github/workflows
for wf in gates open-pr cross-model-review promote deployment-status deploy; do
  assert_file "$ho/$wf.yml" "handoff caller $wf"
done
assert_eq "" "$(ls "$ho/migrate.yml" "$ho/deploy-status.yml" 2>/dev/null)" "handoff has no migrate or deploy-status caller"
assert_contains "$(cat "$ho/gates.yml" 2>/dev/null)" "package-manager: pnpm" "handoff gates uses pnpm"
assert_contains "$(cat "$ho/gates.yml" 2>/dev/null)" "migrations-dir: db/migrations" "handoff gates migrations-dir"
assert_contains "$(cat "$ho/open-pr.yml" 2>/dev/null)" "auto-merge: false" "handoff open-pr states auto-merge: false"
assert_contains "$(cat "$ho/promote.yml" 2>/dev/null)" "require-staging-deployment: true" "handoff promote requires staging deployment"
ho_ds=$(cat "$ho/deployment-status.yml" 2>/dev/null || true)
assert_contains "$ho_ds" "deployments: read" "handoff deployment-status grants deployments: read"
assert_eq "3" "$(grep -o '"name":' <<< "$ho_ds" | wc -l | tr -d ' ')" "handoff deployment-status declares three units"
ho_dep=$(cat "$ho/deploy.yml" 2>/dev/null || true)
for needle in "deployments: write" "required_contexts" "auto_merge" "in_progress" "log_url" "environment_url" "cancelled()" "steps.deployment.outputs.id != ''"; do
  assert_contains "$ho_dep" "$needle" "handoff deploy contains $needle"
done
promote_yml=$(cat .github/workflows/promote.yml)
assert_contains "$promote_yml" "Vercel builds \\\`\$PRODUCTION\\\`, \\\`migrate\\\` applies any pending migrations to the production database, and \\\`deploy-status\\\` verifies the deploy." "promote body keeps the Vercel text when require-staging is off"
assert_contains "$promote_yml" "\\\`deployment-status\\\` verifies each unit." "promote body has handoff text when require-staging is on"
assert_contains "$promote_yml" "status / deployment status (*)" "promote checklist names the handoff check"
assert_eq "" "$(grep -rnE 'id-token|aws-actions|azure/|google-github-actions|\b[0-9]{12}\b' test/fixtures/consumer-handoff 2>/dev/null || true)" "handoff fixture has no cloud identity or account ids"

# Docs: README documents the deploy targets between "Two modes" and "Workflows"; CHANGELOG has 1.5.0.
readme=$(cat README.md)
for needle in "## Deploy targets" "deployment-status.yml" "require-staging-deployment" "payload.unit"; do
  assert_contains "$readme" "$needle" "README contains $needle"
done
ln_two=$(grep -n '^## Two modes$' README.md | head -1 | cut -d: -f1)
ln_dt=$(grep -n '^## Deploy targets$' README.md | head -1 | cut -d: -f1)
ln_wf=$(grep -n '^## Workflows$' README.md | head -1 | cut -d: -f1)
assert_eq "yes" "$([ "${ln_two:-0}" -gt 0 ] && [ "${ln_dt:-0}" -gt "${ln_two:-0}" ] && [ "${ln_dt:-0}" -lt "${ln_wf:-0}" ] && echo yes || echo no)" "README: Deploy targets sits between Two modes and Workflows"
assert_contains "$(cat CHANGELOG.md)" "## 1.5.0" "CHANGELOG has a 1.5.0 entry"
