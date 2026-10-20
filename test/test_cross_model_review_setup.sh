# shellcheck shell=bash
# FDY-008: pnpm callers — lockfile only, or lockfile plus packageManager —
# must not make cross-model-review install pnpm. The review job holds vendor
# API keys and never installs JS deps; setup-node cache is off.

lock_only=test/fixtures/pnpm-lock-only-caller
assert_file "$lock_only/pnpm-lock.yaml" "lockfile-only fixture has pnpm-lock.yaml"
assert_file "$lock_only/package.json" "lockfile-only fixture has package.json"
assert_file "$lock_only/.github/workflows/cross-model-review.yml" "lockfile-only fixture calls cross-model-review"
assert_eq "" "$(grep -n packageManager "$lock_only/package.json" || true)" "lockfile-only fixture has no packageManager field"

field=test/fixtures/pnpm-lock-and-field-caller
assert_file "$field/pnpm-lock.yaml" "Foundry-style fixture has pnpm-lock.yaml"
assert_file "$field/package.json" "Foundry-style fixture has package.json"
assert_file "$field/.github/workflows/cross-model-review.yml" "Foundry-style fixture calls cross-model-review"
assert_contains "$(cat "$field/package.json")" '"packageManager": "pnpm@' "Foundry-style fixture has packageManager pnpm@…"

wf=.github/workflows/cross-model-review.yml
assert_eq "" "$(grep -n 'uses: pnpm/action-setup' "$wf" || true)" "review workflow does not install pnpm"
assert_eq "" "$(grep -n 'detect-package-manager' "$wf" || true)" "review workflow does not detect a package manager"
assert_eq "" "$(grep -nE '^[[:space:]]+cache:' "$wf" || true)" "review workflow does not set setup-node cache"
assert_contains "$(cat "$wf")" "package-manager-cache: false" "review workflow disables setup-node auto-cache"
assert_eq "1" "$(grep -c 'uses: actions/setup-node@' "$wf")" "review workflow has one setup-node step"

# The setup-node with: block is only node-version + package-manager-cache.
# Same for both fixtures: setup does not read a lockfile or packageManager.
setup_keys=$(awk '
  /uses: actions\/setup-node@/ { hit=1 }
  hit && /^[[:space:]]+with:/ { inwith=1; next }
  inwith && $0 ~ /^[[:space:]]+[a-z0-9-]+:/ {
    match($0, /^[[:space:]]+/)
    key=substr($0, RLENGTH+1)
    sub(/:.*$/, "", key)
    print key
  }
  inwith && $0 ~ /^[[:space:]]+- / { exit }
' "$wf")
assert_eq "node-version
package-manager-cache" "$setup_keys" "FDY-008 lockfile-only: setup-node inputs do not depend on pnpm"
assert_eq "node-version
package-manager-cache" "$setup_keys" "FDY-008 Foundry-style: setup-node inputs do not depend on pnpm"
