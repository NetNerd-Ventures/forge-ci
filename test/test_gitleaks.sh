# shellcheck shell=bash
# scripts/run-gitleaks.sh: range selection, config discovery, leak exit.

_gl_dir=
_gl_cleanup() { [ -n "${_gl_dir:-}" ] && rm -rf "$_gl_dir"; }
trap _gl_cleanup EXIT
_gl_dir=$(mktemp -d)

fake="$_gl_dir/fake-gitleaks"
cat > "$fake" <<'EOF'
#!/usr/bin/env bash
printf '%s\n' "$@" > "${GITLEAKS_ARGS_FILE:?}"
exit "${GITLEAKS_FAKE_EXIT:-0}"
EOF
chmod +x "$fake"

repo="$_gl_dir/repo"
mkdir -p "$repo"
git -C "$repo" init -q
git -C "$repo" config user.email t@example.com
git -C "$repo" config user.name t

_gl() { # env-assignments via the environment; extra args unused
  GITLEAKS_BIN="$fake" REPO_ROOT="$repo" bash scripts/run-gitleaks.sh
}

# PR range
GITLEAKS_ARGS_FILE="$_gl_dir/args" \
  GITHUB_EVENT_NAME=pull_request \
  PR_BASE_SHA=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa \
  PR_HEAD_SHA=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb \
  _gl
args=$(cat "$_gl_dir/args")
assert_contains "$args" "--redact" "PR scan passes --redact"
assert_contains "$args" "--verbose" "PR scan is verbose (redacted findings)"
assert_contains "$args" "--no-banner" "PR scan suppresses the banner"
assert_contains "$args" "--exit-code" "PR scan sets --exit-code"
assert_contains "$args" "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa..bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" "PR scan is base..head"
case "$args" in *"--config"*) _fail "PR scan must not pass --config without a toml" ;; *) _pass ;; esac

# Missing PR SHAs fail closed (no silent empty scan).
if GITLEAKS_ARGS_FILE="$_gl_dir/args" \
  GITHUB_EVENT_NAME=pull_request \
  PR_BASE_SHA='' PR_HEAD_SHA='' \
  _gl 2>"$_gl_dir/err"; then
  _fail "missing PR SHAs must fail"
else
  _pass
fi
assert_contains "$(cat "$_gl_dir/err")" "missing or invalid" "missing PR SHAs explain the failure"

# Push range
GITLEAKS_ARGS_FILE="$_gl_dir/args" \
  GITHUB_EVENT_NAME=push \
  PUSH_BEFORE=cccccccccccccccccccccccccccccccccccccccc \
  PUSH_AFTER=dddddddddddddddddddddddddddddddddddddddd \
  _gl
assert_contains "$(cat "$_gl_dir/args")" \
  "cccccccccccccccccccccccccccccccccccccccc..dddddddddddddddddddddddddddddddddddddddd" \
  "push scan is before..after"

# New branch (forty-zero before) with no origin/HEAD → tip only.
GITLEAKS_ARGS_FILE="$_gl_dir/args" \
  GITHUB_EVENT_NAME=push \
  PUSH_BEFORE=0000000000000000000000000000000000000000 \
  PUSH_AFTER=eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee \
  _gl
assert_contains "$(cat "$_gl_dir/args")" "-1 eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee" "new ref without origin/HEAD scans the tip"

# merge_group range
GITLEAKS_ARGS_FILE="$_gl_dir/args" \
  GITHUB_EVENT_NAME=merge_group \
  MERGE_GROUP_BASE_SHA=ffffffffffffffffffffffffffffffffffffffff \
  MERGE_GROUP_HEAD_SHA=1111111111111111111111111111111111111111 \
  _gl
assert_contains "$(cat "$_gl_dir/args")" \
  "ffffffffffffffffffffffffffffffffffffffff..1111111111111111111111111111111111111111" \
  "merge_group scan is base..head"

# Full-history omits --log-opts even on a push.
GITLEAKS_ARGS_FILE="$_gl_dir/args" \
  GITHUB_EVENT_NAME=push \
  GITLEAKS_FULL_HISTORY=true \
  PUSH_BEFORE=cccccccccccccccccccccccccccccccccccccccc \
  PUSH_AFTER=dddddddddddddddddddddddddddddddddddddddd \
  _gl
case "$(cat "$_gl_dir/args")" in
  *"--log-opts"*) _fail "full-history must not pass --log-opts" ;;
  *) _pass ;;
esac

# Local run (no event) is full history.
GITLEAKS_ARGS_FILE="$_gl_dir/args" \
  GITHUB_EVENT_NAME='' \
  _gl
case "$(cat "$_gl_dir/args")" in
  *"--log-opts"*) _fail "local run must not pass --log-opts" ;;
  *) _pass ;;
esac

# workflow_dispatch without the flag scans HEAD only.
GITLEAKS_ARGS_FILE="$_gl_dir/args" \
  GITHUB_EVENT_NAME=workflow_dispatch \
  _gl
assert_contains "$(cat "$_gl_dir/args")" "--log-opts" "dispatch without full-history still scopes the scan"
assert_contains "$(cat "$_gl_dir/args")" "-1" "dispatch without full-history scans HEAD"

# New branch with origin/HEAD: unique commits since the fork point.
git -C "$repo" checkout -q -B main
git -C "$repo" commit --allow-empty -q -m init
git -C "$repo" update-ref refs/remotes/origin/main HEAD
git -C "$repo" symbolic-ref refs/remotes/origin/HEAD refs/remotes/origin/main
fork=$(git -C "$repo" rev-parse HEAD)
git -C "$repo" checkout -q -b feature
git -C "$repo" commit --allow-empty -q -m feat
GITLEAKS_ARGS_FILE="$_gl_dir/args" \
  GITHUB_EVENT_NAME=push \
  PUSH_BEFORE=0000000000000000000000000000000000000000 \
  PUSH_AFTER=eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee \
  _gl
assert_contains "$(cat "$_gl_dir/args")" "${fork}..HEAD" "new ref vs origin/HEAD scans merge-base..HEAD"

# Optional .gitleaks.toml is forwarded.
echo '[allowlist]' > "$repo/.gitleaks.toml"
GITLEAKS_ARGS_FILE="$_gl_dir/args" \
  GITHUB_EVENT_NAME=push \
  PUSH_BEFORE=cccccccccccccccccccccccccccccccccccccccc \
  PUSH_AFTER=dddddddddddddddddddddddddddddddddddddddd \
  _gl
assert_contains "$(cat "$_gl_dir/args")" "--config" "toml config is passed"
assert_contains "$(cat "$_gl_dir/args")" ".gitleaks.toml" "toml path is .gitleaks.toml"
rm -f "$repo/.gitleaks.toml"

# Leaks fail the script.
if GITLEAKS_ARGS_FILE="$_gl_dir/args" \
  GITLEAKS_FAKE_EXIT=1 \
  GITHUB_EVENT_NAME=push \
  PUSH_BEFORE=cccccccccccccccccccccccccccccccccccccccc \
  PUSH_AFTER=dddddddddddddddddddddddddddddddddddddddd \
  _gl 2>/dev/null; then
  _fail "leak exit code must fail the script"
else
  _pass
fi

# Invalid SHA (not 40 hex) fails closed.
if GITLEAKS_ARGS_FILE="$_gl_dir/args" \
  GITHUB_EVENT_NAME=push \
  PUSH_BEFORE=not-a-sha \
  PUSH_AFTER=dddddddddddddddddddddddddddddddddddddddd \
  _gl 2>"$_gl_dir/err"; then
  _fail "invalid push SHA must fail"
else
  _pass
fi

# Workflow contract: no gitleaks-action, checksum pin, fetch-depth 0, no secrets.
assert_contains "$(cat .github/workflows/gates.yml)" "gitleaks-full-history" "gates declares the full-history input"
assert_contains "$(cat .github/workflows/gates.yml)" "bash .forge-ci/scripts/run-gitleaks.sh" "gates runs the pinned script"
assert_contains "$(cat .github/workflows/gates.yml)" "fetch-depth: 0" "gates checks out with fetch-depth 0"
assert_contains "$(cat scripts/run-gitleaks.sh)" "sha256sum --check --strict" "installer verifies the tarball checksum"
assert_contains "$(cat scripts/run-gitleaks.sh)" "--redact" "scan redacts secret values"
assert_contains "$(cat scripts/run-gitleaks.sh)" "8.30.1" "CLI version is pinned"
assert_contains "$(cat scripts/run-gitleaks.sh)" "551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb" "tarball SHA-256 is pinned"
assert_eq "" "$(grep -nE 'uses:[[:space:]]*.*gitleaks' .github/workflows/*.yml || true)" "does not use a gitleaks GitHub Action"
assert_eq "" "$(awk '/^  gitleaks:/{p=1} p && /^  [a-z]/{if (!/^  gitleaks:/) p=0} p && /^[[:space:]]*secrets:/{print}' .github/workflows/gates.yml)" "gitleaks job declares no secrets"

for fixture in consumer-single-tier consumer-two-tier; do
  assert_contains "$(cat "test/fixtures/$fixture/.github/workflows/gates.yml")" "workflow_dispatch:" "$fixture gates declares workflow_dispatch"
  assert_contains "$(cat "test/fixtures/$fixture/.github/workflows/gates.yml")" "gitleaks-full-history" "$fixture gates forwards gitleaks-full-history"
  assert_eq "" "$(grep -n 'secrets:' "test/fixtures/$fixture/.github/workflows/gates.yml" || true)" "$fixture gates caller passes no secrets"
done
