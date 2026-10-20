# shellcheck shell=bash
# FDY-008: a pnpm caller with a lockfile and no packageManager field must
# not make cross-model-review install pnpm. The review job holds vendor
# API keys and never installs JS deps; setup-node cache is off.

fix=test/fixtures/pnpm-lock-only-caller
assert_file "$fix/pnpm-lock.yaml" "FDY-008 fixture has pnpm-lock.yaml"
assert_file "$fix/package.json" "FDY-008 fixture has package.json"
assert_file "$fix/.github/workflows/cross-model-review.yml" "FDY-008 fixture calls cross-model-review"
assert_eq "" "$(grep -n packageManager "$fix/package.json" || true)" "FDY-008 fixture has no packageManager field"

wf=.github/workflows/cross-model-review.yml
assert_eq "" "$(grep -n 'uses: pnpm/action-setup' "$wf" || true)" "review workflow does not install pnpm"
assert_eq "" "$(grep -n 'detect-package-manager' "$wf" || true)" "review workflow does not detect a package manager"
assert_eq "" "$(grep -nE '^[[:space:]]+cache:' "$wf" || true)" "review workflow does not set setup-node cache"
assert_contains "$(cat "$wf")" "package-manager-cache: false" "review workflow disables setup-node auto-cache"
assert_eq "1" "$(grep -c 'uses: actions/setup-node@' "$wf")" "review workflow has one setup-node step"

# The setup-node with: block is only node-version + package-manager-cache.
# It does not name pnpm, a lockfile, or packageManager.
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
package-manager-cache" "$setup_keys" "FDY-008: setup-node inputs do not depend on pnpm"
