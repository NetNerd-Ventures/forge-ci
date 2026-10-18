# shellcheck shell=bash
# open-pr.yml: drafts by default, optional integration-branch and app secrets,
# PR template optional. The "Open the PR" run block is executed for real
# against a throwaway git repo with test/fixtures/fake-gh on PATH.

op_wf=.github/workflows/open-pr.yml
op_yml=$(cat "$op_wf")

assert_contains "$op_yml" "auto-merge:         { type: boolean, default: false }" "open-pr auto-merge defaults to false"
assert_contains "$op_yml" "ready-for-review:   { type: boolean, default: false }" "open-pr ready-for-review input defaults to false"
assert_contains "$op_yml" "integration-branch: { type: string, required: false, default: '' }" "open-pr integration-branch is optional"
assert_contains "$op_yml" "inputs.integration-branch || github.event.repository.default_branch" "open-pr falls back to the default branch"
assert_contains "$op_yml" "app-id:          { required: false }" "open-pr app-id secret is optional"
assert_contains "$op_yml" "app-private-key: { required: false }" "open-pr app-private-key secret is optional"
# checkout + token + open in open-pr; token + enable in enable-auto-merge.
assert_eq "5" "$(grep -c "if: steps.secrets.outputs.ok == 'true'" "$op_wf")" "every step after the secret check is gated on it"
assert_eq "" "$(grep -n 'gh pr ready' "$op_wf")" "open-pr never marks a PR ready"

# Prints the body of the first `run: |` block after the step named $1.
_op_run_block() {
  awk -v step="$1" '
    index($0, "- name: " step) { found=1; next }
    found && !inrun && match($0, /^[[:space:]]*run: \|/) { inrun=1; ind=RLENGTH - 6; next }
    inrun && $0 !~ /^[[:space:]]*$/ { match($0, /^[[:space:]]*/); if (RLENGTH <= ind) exit }
    inrun { print substr($0, ind + 3) }
  ' "$op_wf"
}

# _op_open <branch> <ready-for-review> <with-template> -> prints the gh log, then
# the step's stdout, then the PR body.
_op_open() {
  local tmp script rc root=$PWD
  tmp=$(mktemp -d)
  script=$(_op_run_block "Open the PR")
  (
    set -e
    git init -q --bare "$tmp/origin.git"
    git clone -q "$tmp/origin.git" "$tmp/work" 2>/dev/null
    cd "$tmp/work"
    git config user.email t@example.com
    git config user.name t
    git config commit.gpgsign false
    git checkout -q -b main
    if [ "$3" = "yes" ]; then
      mkdir -p .github
      printf 'Summary\n<!-- migrations: -->\n' > .github/pull_request_template.md
    fi
    git commit -q --allow-empty -m base
    git push -q origin main
    git checkout -q -b "$1"
    mkdir -p supabase/migrations
    echo 'select 1;' > supabase/migrations/0001_x.sql
    git add . && git commit -q -m "feat: x"
    : > "$tmp/out"
    env PATH="$root/test/fixtures/fake-gh:$PATH" FAKE_GH_LOG="$tmp/gh.log" \
      GITHUB_OUTPUT="$tmp/out" BRANCH="$1" BASE=main DRAFT_PREFIX=wip/ \
      READY_FOR_REVIEW="$2" MIGRATIONS_DIR=supabase/migrations \
      bash -c "$script" > "$tmp/stdout" 2>&1
  )
  rc=$?
  # set -e would be ignored in a subshell on the left of ||, so check after.
  [ "$rc" -eq 0 ] || echo "run failed"
  cat "$tmp/gh.log" "$tmp/stdout" "$tmp/work/pr-body.md" 2>/dev/null
  rm -rf "$tmp"
}

# _op_secrets <app-id> <app-private-key> -> step stdout, then its outputs.
_op_secrets() {
  local tmp
  tmp=$(mktemp -d)
  APP_ID="$1" APP_PRIVATE_KEY="$2" GITHUB_OUTPUT="$tmp/out" \
    bash -c "$(_op_run_block "Check the forge-ci-app secrets")" 2>&1
  cat "$tmp/out"
  rm -rf "$tmp"
}
out=$(_op_secrets "" "key")
assert_contains "$out" "::warning::FORGE_CI_APP_ID / FORGE_CI_APP_PRIVATE_KEY" "missing app secret warns by name"
assert_contains "$out" "ok=false" "missing app secret skips the job"
out=$(_op_secrets "123" "key")
assert_eq "ok=true" "$out" "both app secrets present: no warning, ok=true"

out=$(_op_open cursor/fix false yes)
assert_contains "$out" "pr create --base main --head cursor/fix --title=feat: x --body-file pr-body.md --draft" "non-wip branch opens as draft by default"
assert_contains "$out" "- \`supabase/migrations/0001_x.sql\`" "template marker replaced with migrations list"

out=$(_op_open cursor/fix true yes)
assert_contains "$out" "--body-file pr-body.md" "ready-for-review still opens the PR"
case "$out" in *"--draft"*) _fail "ready-for-review on a non-wip branch opens ready" ;; *) _pass ;; esac

out=$(_op_open wip/thing true yes)
assert_contains "$out" "--body-file pr-body.md --draft" "wip/ branch stays draft even with ready-for-review"

out=$(_op_open cursor/fix false no)
assert_contains "$out" "::notice::no .github/pull_request_template.md" "missing template emits a notice"
assert_contains "$out" "- \`supabase/migrations/0001_x.sql\`" "missing template still lists migrations"
case "$out" in *"run failed"*) _fail "missing template must not fail the step" ;; *) _pass ;; esac
