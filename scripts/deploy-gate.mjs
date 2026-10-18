#!/usr/bin/env node
/**
 * Deploy gate: a production deploy of <sha> proceeds only when the merged
 * PR's AI review passed. No human reviewer; fail closed everywhere.
 *
 *   1. <sha> is the merge_commit_sha of exactly one merged PR into the base
 *      branch (a direct push, an unmerged or non-main SHA has none).
 *   2. That PR's last head SHA has a `ai-review / ai review` check run whose
 *      latest run (by completed_at; an unfinished run counts as latest) is a
 *      GitHub Actions run with conclusion success.
 *   3. Provenance: the check run's workflow run was a pull_request run for
 *      that head, from the caller file .github/workflows/ai-review.yml, that
 *      referenced NetNerd-Ventures/forge-ci/.github/workflows/ai-review.yml@,
 *      and the PR did not change that caller file (so a PR cannot add a
 *      look-alike job next to a real forge-ci call and have it count).
 * There is no override input: workflow_dispatch runs are gated the same way.
 *
 *   node scripts/deploy-gate.mjs --sha <40-hex> [--base main] [--check-name "ai-review / ai review"]
 * Env: GITHUB_REPOSITORY, GITHUB_TOKEN (contents/pull-requests/checks/actions: read),
 * GITHUB_STEP_SUMMARY.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gh } from './cross-model-review.mjs';

export const FORGE_CI_AI_REVIEW = 'NetNerd-Ventures/forge-ci/.github/workflows/ai-review.yml@';
export const CALLER_WORKFLOW = '.github/workflows/ai-review.yml';
// The compare API lists at most 300 files; a full page cannot prove the caller is untouched.
const COMPARE_FILE_LIMIT = 300;

class GateError extends Error {}
const must = (cond, msg) => {
  if (!cond) throw new GateError(msg);
};

async function mergedPull(api, repo, sha, baseBranch) {
  const pulls = await api(`/repos/${repo}/commits/${sha}/pulls?per_page=100`);
  const merged = (pulls || []).filter((p) => p.merged_at && p.base?.ref === baseBranch && p.merge_commit_sha === sha);
  must(merged.length > 0, `no merged pull request into ${baseBranch} has merge commit ${sha} (direct push, unmerged or non-${baseBranch} SHA)`);
  must(merged.length === 1, `${merged.length} merged pull requests claim merge commit ${sha}; refusing to pick one`);
  return merged[0];
}

async function latestCheckRun(api, repo, headSha, checkName) {
  const runs = [];
  for (let page = 1; page <= 10; page += 1) {
    const q = new URLSearchParams({ check_name: checkName, filter: 'all', per_page: '100', page: String(page) });
    const batch = (await api(`/repos/${repo}/commits/${headSha}/check-runs?${q}`))?.check_runs || [];
    runs.push(...batch);
    if (batch.length < 100) break;
  }
  const named = runs.filter((r) => r.name === checkName);
  must(named.length > 0, `no "${checkName}" check run on the PR head ${headSha}`);
  // Unfinished runs sort as the newest: an in-flight re-run must not be outvoted by an older success.
  const key = (r) => r.completed_at || '9999';
  const latest = [...named].sort((a, b) => (key(a) < key(b) ? 1 : key(a) > key(b) ? -1 : b.id - a.id))[0];
  must(latest.app?.slug === 'github-actions', `the latest "${checkName}" check run is not GitHub Actions (app ${latest.app?.slug})`);
  must(latest.status === 'completed' && latest.conclusion === 'success', `the latest "${checkName}" check run conclusion is ${latest.conclusion ?? latest.status}, not success (${latest.html_url})`);
  return latest;
}

async function provenance(api, repo, pr, checkRun) {
  const head = pr.head.sha;
  const runs = (await api(`/repos/${repo}/actions/runs?check_suite_id=${checkRun.check_suite?.id}`))?.workflow_runs || [];
  must(runs.length === 1, `expected one workflow run for check suite ${checkRun.check_suite?.id}, found ${runs.length}`);
  const run = runs[0];
  must(run.event === 'pull_request', `the review ran on event ${run.event}, not pull_request`);
  must(run.head_sha === head, `the review ran on head ${run.head_sha}, not the merged PR head ${head}`);
  must(run.path === CALLER_WORKFLOW || String(run.path).startsWith(`${CALLER_WORKFLOW}@`), `the review ran from caller workflow ${run.path}, not ${CALLER_WORKFLOW}`);
  const refs = (run.referenced_workflows || []).map((w) => w.path);
  must(refs.some((p) => typeof p === 'string' && p.startsWith(FORGE_CI_AI_REVIEW)), `the review run did not call ${FORGE_CI_AI_REVIEW}<ref> (referenced: ${refs.join(', ') || 'none'})`);
  const parent = (await api(`/repos/${repo}/commits/${pr.merge_commit_sha}`))?.parents?.[0]?.sha;
  must(parent, `cannot read the parent of merge commit ${pr.merge_commit_sha}`);
  const files = (await api(`/repos/${repo}/compare/${parent}...${head}`))?.files || [];
  must(files.length < COMPARE_FILE_LIMIT, `cannot prove the PR left ${CALLER_WORKFLOW} unchanged: the compare lists ${files.length} files (API cap ${COMPARE_FILE_LIMIT})`);
  must(!files.some((f) => f.filename === CALLER_WORKFLOW || f.previous_filename === CALLER_WORKFLOW), `the PR changed ${CALLER_WORKFLOW}; a review whose caller the PR rewrote does not count (deploy the next merge, or a human deploys)`);
  return run;
}

/** Pure apart from api(path) -> parsed JSON. Never throws; returns the verdict. */
export async function runGate({ repo, sha, baseBranch, checkName, api }) {
  try {
    must(/^[\w.-]+\/[\w.-]+$/.test(repo || ''), `repository ${JSON.stringify(repo)} has an unexpected shape`);
    must(/^[0-9a-f]{40}$/.test(sha || ''), `deploy SHA ${JSON.stringify(sha)} is not a full 40-hex commit SHA`);
    const pr = await mergedPull(api, repo, sha, baseBranch);
    const checkRun = await latestCheckRun(api, repo, pr.head.sha, checkName);
    await provenance(api, repo, pr, checkRun);
    return { pass: true, reason: `PR #${pr.number} head ${pr.head.sha} passed "${checkName}" from forge-ci ai-review.yml`, pr: pr.number, headSha: pr.head.sha, checkRunUrl: checkRun.html_url };
  } catch (err) {
    return { pass: false, reason: err.message };
  }
}

export function parseGateArgs(argv) {
  const out = { sha: '', base: 'main', checkName: 'ai-review / ai review' };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--sha') out.sha = argv[++i];
    else if (argv[i] === '--base') out.base = argv[++i];
    else if (argv[i] === '--check-name') out.checkName = argv[++i];
    else throw new Error(`unknown argument ${argv[i]}`);
  }
  return out;
}

async function main() {
  const args = parseGateArgs(process.argv.slice(2));
  const api = (p) => gh(p, { timeoutMs: 30000 });
  const r = await runGate({ repo: process.env.GITHUB_REPOSITORY, sha: args.sha, baseBranch: args.base, checkName: args.checkName, api });
  const line = r.pass
    ? `DEPLOY GATE PASS: ${args.sha} = merge of PR #${r.pr}; head ${r.headSha} reviewed: ${r.checkRunUrl}`
    : `DEPLOY GATE FAIL: ${args.sha}: ${r.reason}`;
  console.log(r.pass ? line : `::error::${line}`);
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `## Deploy gate\n\n${line}\n`);
  return r.pass ? 0 : 1;
}

const isEntry = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isEntry) {
  main().then((code) => process.exit(code), (err) => {
    console.error(`::error::DEPLOY GATE FAIL: ${err.message}`);
    process.exit(1);
  });
}
