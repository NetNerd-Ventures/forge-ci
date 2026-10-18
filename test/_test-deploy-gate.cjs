#!/usr/bin/env node
/**
 * Deploy gate: scripts/deploy-gate.mjs against a stubbed GitHub API.
 *
 *   node test/_test-deploy-gate.cjs
 *
 * No network. Every fail-closed branch of the gate has a case: the deploy
 * SHA must be the merge commit of exactly one merged PR into the base
 * branch, that PR's last head must carry a successful `ai-review / ai review`
 * check run, and that run must provably come from forge-ci's ai-review.yml
 * through the repo's unchanged caller workflow.
 */
const path = require('path');
const { pathToFileURL } = require('url');

const SCRIPT = path.join(__dirname, '..', 'scripts', 'deploy-gate.mjs');
let pass = 0;
const fail = [];
const eq = (got, exp, label) => {
  const g = JSON.stringify(got), e = JSON.stringify(exp);
  if (g === e) pass++;
  else fail.push(`${label}\n      got ${g}\n      exp ${e}`);
};

const REPO = 'NetNerd-Ventures/foundry';
const SHA = 'a'.repeat(40);
const HEAD = 'b'.repeat(40);
const PARENT = 'c'.repeat(40);
const CHECK = 'ai-review / ai review';
const FORGE = 'NetNerd-Ventures/forge-ci/.github/workflows/ai-review.yml@0123456789abcdef0123456789abcdef01234567';

const checkRun = (o = {}) => ({ id: 9, name: CHECK, status: 'completed', conclusion: 'success', completed_at: 'x', html_url: 'u', app: { slug: 'github-actions' }, check_suite: { id: 77 }, ...o });

function world(over = {}) {
  const w = {
    pulls: [{ number: 74, merged_at: '2026-10-18T19:00:00Z', merge_commit_sha: SHA, base: { ref: 'main' }, head: { sha: HEAD } }],
    checkRuns: [{ id: 9, name: CHECK, status: 'completed', conclusion: 'success', completed_at: '2026-10-18T18:00:00Z', html_url: 'https://github.com/x/runs/9', app: { slug: 'github-actions' }, check_suite: { id: 77 } }],
    runs: [{ id: 5, event: 'pull_request', head_sha: HEAD, path: '.github/workflows/ai-review.yml', referenced_workflows: [{ path: FORGE }] }],
    mergeCommit: { parents: [{ sha: PARENT }] },
    compare: { files: [{ filename: 'src/a.ts' }] },
    ...over,
  };
  const calls = [];
  const api = async (p) => {
    calls.push(p);
    if (p === `/repos/${REPO}/commits/${SHA}/pulls?per_page=100`) return w.pulls;
    if (p.startsWith(`/repos/${REPO}/commits/${HEAD}/check-runs?`)) {
      const page = Number(new URL(`https://x${p}`).searchParams.get('page'));
      const all = w.checkRuns;
      return { total_count: all.length, check_runs: all.slice((page - 1) * 100, page * 100) };
    }
    if (p === `/repos/${REPO}/actions/runs?check_suite_id=77`) return { workflow_runs: w.runs };
    if (p === `/repos/${REPO}/commits/${SHA}`) return w.mergeCommit;
    if (p === `/repos/${REPO}/compare/${PARENT}...${HEAD}`) return w.compare;
    throw new Error(`unexpected API call ${p}`);
  };
  return { api, calls, runs: w.runs };
}

(async () => {
  const { runGate } = await import(pathToFileURL(SCRIPT).href);
  const gate = (over, args = {}) => runGate({ repo: REPO, sha: SHA, baseBranch: 'main', checkName: CHECK, ...args, api: world(over).api });
  const run0 = world().runs;

  {
    const r = await gate({});
    eq([r.pass, r.pr, r.headSha, r.checkRunUrl], [true, 74, HEAD, 'https://github.com/x/runs/9'], 'pass: merged PR, successful forge-ci review on its head');
  }

  const failing = [
    ['direct push (no PR)', { pulls: [] }, /no merged pull request/],
    ['several PRs', { pulls: [{ number: 1, merged_at: 'x', merge_commit_sha: SHA, base: { ref: 'main' }, head: { sha: HEAD } }, { number: 2, merged_at: 'x', merge_commit_sha: SHA, base: { ref: 'main' }, head: { sha: HEAD } }] }, /2 merged pull requests/],
    ['unmerged PR', { pulls: [{ number: 74, merged_at: null, merge_commit_sha: SHA, base: { ref: 'main' }, head: { sha: HEAD } }] }, /no merged pull request/],
    ['wrong base', { pulls: [{ number: 74, merged_at: 'x', merge_commit_sha: SHA, base: { ref: 'staging' }, head: { sha: HEAD } }] }, /no merged pull request/],
    ['merge sha mismatch (commit inside a PR, not its merge)', { pulls: [{ number: 74, merged_at: 'x', merge_commit_sha: 'd'.repeat(40), base: { ref: 'main' }, head: { sha: HEAD } }] }, /no merged pull request/],
    ['no check run', { checkRuns: [] }, /no "ai-review \/ ai review" check run/],
    ['check run from another app', { checkRuns: [checkRun({ app: { slug: 'evil-app' } })] }, /not GitHub Actions/],
    ['workflow run from another event', { runs: [{ ...run0[0], event: 'workflow_dispatch' }] }, /event workflow_dispatch/],
    ['workflow run head mismatch', { runs: [{ ...run0[0], head_sha: 'e'.repeat(40) }] }, /head/],
    ['no forge-ci reference', { runs: [{ ...run0[0], referenced_workflows: [] }] }, /forge-ci/],
    ['look-alike forge-ci reference', { runs: [{ ...run0[0], referenced_workflows: [{ path: 'evil/forge-ci/.github/workflows/ai-review.yml@x' }, { path: 'NetNerd-Ventures/forge-ci/.github/workflows/ai-review.yml.bak@x' }] }] }, /forge-ci/],
    ['run from another caller file', { runs: [{ ...run0[0], path: '.github/workflows/evil.yml' }] }, /caller workflow/],
    ['no workflow run for the suite', { runs: [] }, /workflow run/],
    ['PR edited the caller workflow', { compare: { files: [{ filename: '.github/workflows/ai-review.yml' }] } }, /changed .github\/workflows\/ai-review.yml/],
    ['PR too large to prove the caller unchanged', { compare: { files: Array.from({ length: 300 }, (_, i) => ({ filename: `f${i}` })) } }, /cannot prove/],
  ];
  for (const conclusion of ['failure', 'skipped', 'neutral', 'cancelled', 'timed_out', 'action_required', null]) {
    failing.push([`latest conclusion ${conclusion}`, { checkRuns: [checkRun({ status: conclusion ? 'completed' : 'in_progress', conclusion, completed_at: conclusion ? 'x' : null })] }, /not success/]);
  }
  for (const [label, over, re] of failing) {
    const r = await gate(over);
    eq(r.pass, false, `fail: ${label}`);
    if (!re.test(r.reason)) fail.push(`fail: ${label} reason\n      got ${JSON.stringify(r.reason)}\n      exp match ${re}`);
    else pass++;
  }

  {
    // Latest by completed_at decides: an old success does not outvote a newer failure.
    const runs = [
      { id: 1, name: CHECK, status: 'completed', conclusion: 'success', completed_at: '2026-10-18T10:00:00Z', html_url: 'old', app: { slug: 'github-actions' }, check_suite: { id: 77 } },
      { id: 2, name: CHECK, status: 'completed', conclusion: 'failure', completed_at: '2026-10-18T12:00:00Z', html_url: 'new', app: { slug: 'github-actions' }, check_suite: { id: 77 } },
    ];
    eq((await gate({ checkRuns: runs })).pass, false, 'latest: newer failure beats older success');
    eq((await gate({ checkRuns: [...runs].reverse().map((r) => ({ ...r, conclusion: r.id === 2 ? 'success' : 'failure' })) })).pass, true, 'latest: newer success beats older failure');
  }
  {
    // Pagination: the decisive run is on page 2.
    const filler = Array.from({ length: 100 }, (_, i) => ({ id: 100 + i, name: CHECK, status: 'completed', conclusion: 'success', completed_at: '2026-10-18T10:00:00Z', html_url: 'old', app: { slug: 'github-actions' }, check_suite: { id: 77 } }));
    const late = { id: 999, name: CHECK, status: 'completed', conclusion: 'failure', completed_at: '2026-10-18T23:00:00Z', html_url: 'late', app: { slug: 'github-actions' }, check_suite: { id: 77 } };
    eq((await gate({ checkRuns: [...filler, late] })).pass, false, 'pagination: a failure on page 2 is seen');
  }
  {
    // Bad inputs fail before any API call.
    const w = world();
    const r = await runGate({ repo: REPO, sha: 'main', baseBranch: 'main', checkName: CHECK, api: w.api });
    eq([r.pass, w.calls.length], [false, 0], 'input: a non-SHA deploy ref fails without calling the API');
    const r2 = await runGate({ repo: 'not a repo', sha: SHA, baseBranch: 'main', checkName: CHECK, api: w.api });
    eq(r2.pass, false, 'input: malformed repo fails');
  }
  {
    // An API error is a failure, not a pass.
    const r = await runGate({ repo: REPO, sha: SHA, baseBranch: 'main', checkName: CHECK, api: async () => { throw new Error('HTTP 502'); } });
    eq([r.pass, /HTTP 502/.test(r.reason)], [false, true], 'api error fails closed with the cause');
  }

  if (fail.length) {
    console.error(`\n${fail.length} FAILED:\n  - ${fail.join('\n  - ')}\n`);
    console.log(`${pass} passed, ${fail.length} failed`);
    process.exit(1);
  }
  console.log(`${pass} passed, 0 failed`);
})().catch((err) => {
  console.error(err);
  console.log(`${pass} passed, 1 failed`);
  process.exit(1);
});
