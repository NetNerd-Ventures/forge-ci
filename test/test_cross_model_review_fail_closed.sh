# shellcheck shell=bash
# CMD-016: the opt-in `fail-closed` input. Off (the default) must leave the
# job exactly as v1.3.3; on, a draft never reports the real check name and a
# merge-queue run fails instead of passing unreviewed.

wf=.github/workflows/cross-model-review.yml
wf_text=$(cat "$wf")

assert_eq "1" "$(grep -cE '^      fail-closed: +\{ type: boolean, default: false \}$' "$wf")" "fail-closed is declared boolean, default false"

job_name=$(grep -E '^    name: ' "$wf")
assert_contains "$job_name" "inputs.fail-closed && github.event_name == 'pull_request' && github.event.pull_request.draft" "the draft name is conditioned on fail-closed, the event and draft"
assert_contains "$job_name" "'cross-model review (draft, not reviewed)'" "the draft form of the job name"
assert_contains "$job_name" "|| 'cross-model review' }}" "every other run keeps the real name"

# Prints the body of the `run: |` block of the step called $1.
step_run() {
  awk -v step="$1" '
    $0 ~ "^ +- name: " step "$" { hit=1; next }
    hit && !inrun && /^ +- / { exit }
    hit && match($0, /^ *run: \|/) { inrun=1; ind=RLENGTH - 6; next }
    inrun && $0 !~ /^[[:space:]]*$/ { match($0, /^ */); if (RLENGTH <= ind) exit; print }
  ' "$wf"
}

mq=$(step_run "Merge queue")
assert_contains "$mq" "merge queue is not supported with fail-closed" "the merge-queue step names the reason"
assert_eq "0" "$(FAIL_CLOSED=false bash -c "$mq" >/dev/null 2>&1; echo $?)" "merge queue passes with fail-closed false (v1.3.3 behaviour)"
assert_eq "0" "$(FAIL_CLOSED='' bash -c "$mq" >/dev/null 2>&1; echo $?)" "merge queue passes with fail-closed unset"
assert_eq "1" "$(FAIL_CLOSED=true bash -c "$mq" >/dev/null 2>&1; echo $?)" "merge queue fails with fail-closed true"
# shellcheck disable=SC2016 # literal workflow text, not an expansion
assert_eq "2" "$(grep -c 'FAIL_CLOSED: ${{ inputs.fail-closed }}' "$wf")" "fail-closed reaches the merge-queue and review steps through env"

# S-F14-1: under fail-closed, an event other than pull_request or merge_group
# would skip every step and pass under the real name; the first step fails it.
first_step=$(awk '/^    steps:/ { s=1; next } s && /^      - name: / { sub(/^      - name: /, ""); print; exit }' "$wf")
assert_eq "Unsupported event" "$first_step" "the unsupported-event step is the first step"
ue_if=$(awk '/^      - name: Unsupported event$/ { hit=1; next } hit && /^        if: / { sub(/^        if: /, ""); print; exit }' "$wf")
assert_eq "inputs.fail-closed && github.event_name != 'pull_request' && github.event_name != 'merge_group'" "$ue_if" "the unsupported-event step runs only under fail-closed on other events"
ue=$(step_run "Unsupported event")
assert_eq "1" "$(EVENT_NAME=push bash -c "$ue" >/dev/null 2>&1; echo $?)" "the unsupported-event step fails"
assert_contains "$(EVENT_NAME=push bash -c "$ue" 2>&1)" "::error::fail-closed: event push is not supported" "the unsupported-event step names the event"
# shellcheck disable=SC2016 # literal workflow text, not an expansion
assert_contains "$wf_text" 'EVENT_NAME: ${{ github.event_name }}' "the event reaches the step through env"

rv=$(step_run "Review the diff against the base branch")
# shellcheck disable=SC2016 # literal workflow text, not an expansion
assert_contains "$rv" '[ "$FAIL_CLOSED" != "true" ] || args+=(--fail-closed)' "the script gets --fail-closed only when the input is true"

# S-F14-3: the PR-head checkout does not persist GITHUB_TOKEN in .git/config;
# the one base fetch gets it through GIT_CONFIG_* env for that command only.
assert_eq "2" "$(grep -c 'uses: actions/checkout@' "$wf")" "two checkouts (PR head, forge-ci)"
assert_eq "2" "$(grep -c 'persist-credentials: false' "$wf")" "neither checkout persists credentials"
head_co=$(awk '/uses: actions\/checkout@/ { n++ } n == 1 && /^ +- / && seen { exit } n == 1 { seen=1; print }' "$wf")
assert_contains "$head_co" "persist-credentials: false" "the PR-head checkout sets persist-credentials: false"
stub=$(mktemp -d)
cat > "$stub/git" <<'STUB'
#!/usr/bin/env bash
{ printf 'git %s\n' "$*"; printf 'count=%s key=%s value=%s\n' "${GIT_CONFIG_COUNT-}" "${GIT_CONFIG_KEY_0-}" "${GIT_CONFIG_VALUE_0-}"; } >> "$STUB_LOG"
STUB
cat > "$stub/node" <<'STUB'
#!/usr/bin/env bash
{ printf 'node %s\n' "$*"; printf 'count=%s\n' "${GIT_CONFIG_COUNT-}"; } >> "$STUB_LOG"
STUB
chmod +x "$stub/git" "$stub/node"
rv_out=$(env -u GIT_CONFIG_COUNT -u GIT_CONFIG_KEY_0 -u GIT_CONFIG_VALUE_0 PATH="$stub:$PATH" STUB_LOG="$stub/log" GITHUB_TOKEN=tok123 GITHUB_SERVER_URL=https://github.com \
  PR_BASE_REF=main REQUIRED=true CONFIG_PATH='' FAIL_CLOSED=false bash -c "$rv" 2>&1; echo "exit=$?")
want_auth=$(printf 'x-access-token:tok123' | base64 -w0)
assert_contains "$rv_out" "exit=0" "review step runs with the stubbed git and node"
assert_contains "$rv_out" "::add-mask::$want_auth" "the derived header value is masked"
assert_eq "git fetch --no-tags origin main
count=1 key=http.https://github.com/.extraheader value=AUTHORIZATION: basic $want_auth
node .forge-ci/scripts/cross-model-review.mjs --base origin/main
count=" "$(cat "$stub/log")" "only the fetch gets the credential, via env, scoped to the server; node does not"
assert_eq "" "$(grep -n 'tok123' "$stub/log" | grep -v 'value=' || true)" "the token never appears in a command line"
rm -rf "$stub"
# Nothing after the fetch needs a git credential: the script only runs local git.
assert_eq "diff
log
show" "$(grep -oE "git\(\['[a-z-]+'" scripts/cross-model-review.mjs | sed -E "s/git\(\['//; s/'//" | sort -u)" "the review script runs only local git subcommands"

# S-F14-2: the labeler allowlist is a string input, default empty (= label
# honoured from anyone, as v1.3.3), reaching the script through env only.
assert_eq "1" "$(grep -cE "^      override-allowlist: +\{ type: string, default: '' \}$" "$wf")" "override-allowlist is declared string, default empty"
# shellcheck disable=SC2016 # literal workflow text, not an expansion
assert_eq "1" "$(grep -c 'OVERRIDE_ALLOWLIST: ${{ inputs.override-allowlist }}' "$wf")" "override-allowlist reaches the review step through env"
assert_eq "" "$(grep -nE '^      (issues|checks|statuses|actions):' "$wf" || true)" "no permission added for the label removal or the events lookup"
assert_eq "contents: read
pull-requests: write" "$(awk '/^    permissions:/ { p=1; next } p && /^      [a-z-]+:/ { sub(/^ +/, ""); print; next } p { exit }' "$wf")" "job permissions stay contents read, pull-requests write"

# Acceptance 4: the fail-closed forms are a distinct name and a failure,
# never a conclusion GitHub counts as passing.
assert_eq "" "$(grep -nE 'neutral|skipped|continue-on-error|check-runs' "$wf" || true)" "no neutral, skipped, continue-on-error or check-runs"
assert_eq "" "$(grep -nE '^    if:' "$wf" || true)" "no job-level if on the real job"
assert_contains "$wf_text" "cross-model review (draft, not reviewed)" "workflow carries the draft name"

fc=test/fixtures/consumer-fail-closed/.github/workflows/cross-model-review.yml
assert_file "$fc" "fail-closed caller fixture exists"
assert_eq "      fail-closed: true" "$(diff test/fixtures/consumer-single-tier/.github/workflows/cross-model-review.yml "$fc" | sed -n 's/^> //p')" "the fail-closed fixture is the single-tier caller plus one line"
for fixture in consumer-single-tier consumer-two-tier; do
  assert_eq "" "$(grep -n 'fail-closed' "test/fixtures/$fixture/.github/workflows/cross-model-review.yml" || true)" "$fixture caller does not set fail-closed"
done
