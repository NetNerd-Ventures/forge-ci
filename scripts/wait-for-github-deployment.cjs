#!/usr/bin/env node
/**
 * Wait for the GitHub Deployment a consumer creates for one commit (the
 * "handoff" deploy contract) to reach a terminal status and exit accordingly,
 * so a push whose deploy never reports back is a red check, not a silent gap.
 * forge-ci does not deploy; the consumer's own pipeline does, and tells GitHub.
 *
 *   node scripts/wait-for-github-deployment.cjs --sha <40-hex> --environment <name> --unit <name>
 *                                               --paths <comma-separated repo paths>
 *                                               [--base <sha>] [--timeout-min 30] [--grace-min 3]
 *
 * Node 22, no dependencies (global fetch). Env: GITHUB_TOKEN (required; goes
 * into one Authorization header, never printed or put in a URL),
 * GITHUB_REPOSITORY (owner/repo, required), GITHUB_API_URL (default
 * https://api.github.com), REPO_ROOT (default process.cwd(); where the diff
 * against --paths runs, the caller's checkout, never this script's directory).
 *
 * The contract it relies on: the consumer creates a Deployment with
 * ref = the pushed SHA, environment = the target name, task "deploy" and an
 * optional payload.unit (default unit "app"), then posts in_progress and
 * exactly one terminal status: success (environment_url) or failure/error
 * (log_url).
 *
 * Polls every 20 s:
 *   GET /repos/{repo}/deployments?sha=&environment=&task=deploy&per_page=100
 *   GET /repos/{repo}/deployments/{id}/statuses?per_page=100  (newest matching record only)
 * The sha and environment are query filters AND re-checked on every record,
 * so a staging Deployment of the same SHA never satisfies a production check.
 * The newest matching record decides, so a re-run supersedes an earlier one.
 *
 * Outcomes (last stdout line is the verdict):
 *   READY <url>                      exit 0  latest status success, or latest
 *       inactive (GitHub's state for a success superseded by a newer
 *       Deployment) with an earlier success.
 *   SKIPPED no changes in <paths>    exit 0  the push did not touch --paths
 *       and no record exists after --grace-min (a record arriving later is
 *       not waited for). A record always beats the diff: a unit the push did
 *       not touch but the consumer deployed anyway, and which failed, is
 *       FAILED, not SKIPPED.
 *   FAILED <state> <url>             exit 1  latest status failure or error.
 *   TIMEOUT ...                      exit 1  still pending, or no record for a
 *       unit the push changed, after --timeout-min. No record for a unit the
 *       push changed is never green.
 *   UNKNOWN ...                      exit 2  a state this script does not
 *       understand (including inactive without an earlier success).
 *   usage, ERROR and HTTP errors     exit 2  transient 5xx/429 are retried.
 *
 * `promote-check --head <sha> --production-ref <ref> --environment <name> --units <json>`
 * is a one-shot subcommand used by promote.yml; see promoteCheck below.
 *
 * The diff is `git diff --quiet <base> <sha> -- <paths>` from REPO_ROOT, same
 * as wait-for-vercel-deploy.cjs (whose makeDiffEmpty it reuses), except that
 * an unknown --base never falls back to <sha>^: see makeSkipCheck.
 */
'use strict';

const { spawnSync } = require('child_process');
const { makeDiffEmpty, fetchJson, sleepUntil } = require('./wait-for-vercel-deploy.cjs');

/**
 * The SKIPPED thunk. Unlike Vercel, a unit with no record has nothing else to
 * vouch for the skip, so the diff must cover exactly the pushed commits: with
 * no base (first push) or a base this checkout lacks (force push), falling
 * back to <sha>^ could miss an earlier commit of the push, so the unit is
 * never skippable and a missing record times out red.
 */
function makeSkipCheck(base, sha, paths, cwd) {
  const known = base && spawnSync('git', ['cat-file', '-e', `${base}^{commit}`], { cwd }).status === 0;
  if (known) return makeDiffEmpty(base, sha, paths, cwd);
  let noted = false;
  return () => {
    if (!noted) console.log(`note: push base ${base || '(none)'} is unknown here, so ${paths.join(' ')} cannot be shown unchanged; no SKIPPED without a record`);
    noted = true;
    return false;
  };
}

const POLL_MS = 20_000;
const SHA40_RE = /^[0-9a-f]{40}$/;
const ZERO_SHA = /^0{40}$/;
const PENDING_STATES = ['queued', 'pending', 'in_progress'];

function parseArgs(argv) {
  const out = { sha: null, environment: null, unit: null, paths: null, base: null, timeoutMin: 30, graceMin: 3 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) throw new Error(`${a} needs a value`);
      return argv[++i];
    };
    switch (a) {
      case '--sha': out.sha = next(); break;
      case '--environment': out.environment = next(); break;
      case '--unit': out.unit = next(); break;
      case '--base': out.base = next(); break;
      case '--paths': out.paths = next().split(',').map((p) => p.trim()).filter(Boolean); break;
      case '--timeout-min': out.timeoutMin = Number(next()); break;
      case '--grace-min': out.graceMin = Number(next()); break;
      default: throw new Error(`Unknown argument: ${a}`);
    }
  }
  if (!out.sha) throw new Error('--sha is required');
  if (!out.environment) throw new Error('--environment is required');
  if (!out.unit) throw new Error('--unit is required');
  if (!out.paths || out.paths.length === 0) throw new Error('--paths is required');
  if (!SHA40_RE.test(out.sha)) throw new Error(`--sha must be 40 hex characters, got ${JSON.stringify(out.sha)}`);
  if (!Number.isFinite(out.timeoutMin) || out.timeoutMin <= 0) throw new Error('--timeout-min must be a positive number');
  if (!Number.isFinite(out.graceMin) || out.graceMin < 0) throw new Error('--grace-min must be a number >= 0');
  if (!out.base || ZERO_SHA.test(out.base)) out.base = null;
  return out;
}

/** The unit a Deployment is for: payload.unit (object or JSON string), else "app". */
function recordUnit(dep) {
  let p = dep.payload;
  if (typeof p === 'string') {
    try { p = JSON.parse(p); } catch { p = null; }
  }
  return p && typeof p.unit === 'string' && p.unit ? p.unit : 'app';
}

function recordMatches(dep, { sha, environment, unit }) {
  return dep.sha === sha && String(dep.environment).toLowerCase() === String(environment).toLowerCase() && dep.task === 'deploy' && recordUnit(dep) === unit;
}

/** Newest first: created_at, then id. */
const byNewest = (a, b) => (Date.parse(b.created_at) || 0) - (Date.parse(a.created_at) || 0) || (b.id - a.id);

function newestMatching(deps, target) {
  return deps.filter((d) => recordMatches(d, target)).sort(byNewest)[0] || null;
}

/** Reduce one Deployment and its statuses to a verdict kind. */
function classify(dep, statuses) {
  if (!dep) return { kind: 'none' };
  const sorted = [...statuses].sort(byNewest);
  const latest = sorted[0];
  if (!latest) return { kind: 'pending', state: 'created' };
  const ready = (s) => ({ kind: 'ready', url: s.environment_url || s.target_url || '(no environment_url)' });
  if (PENDING_STATES.includes(latest.state)) return { kind: 'pending', state: latest.state };
  if (latest.state === 'success') return ready(latest);
  if (latest.state === 'failure' || latest.state === 'error') {
    return { kind: 'failed', state: latest.state, url: latest.log_url || latest.target_url || '(no log_url)' };
  }
  if (latest.state === 'inactive') {
    const earlier = sorted.find((s) => s.state === 'success');
    if (earlier) return ready(earlier);
  }
  return { kind: 'unknown', state: String(latest.state) };
}

/**
 * The decision table. `diffEmpty` is a thunk, run only when the verdict
 * depends on it. Returns { action: 'exit', code, line } or { action: 'poll' }.
 * `environment` only words the no-record TIMEOUT line.
 */
function decide({ classification: c, diffEmpty, elapsedMs, graceMs, timeoutMs, sha, unit, environment, paths }) {
  const mins = Math.round(timeoutMs / 60_000);
  const timedOut = elapsedMs >= timeoutMs;
  switch (c.kind) {
    case 'ready':
      return { action: 'exit', code: 0, line: `READY ${c.url}` };
    case 'failed':
      return { action: 'exit', code: 1, line: `FAILED ${c.state} ${c.url}` };
    case 'pending':
      if (timedOut) return { action: 'exit', code: 1, line: `TIMEOUT deployment for ${unit} at ${sha} still ${c.state} after ${mins} min` };
      return { action: 'poll' };
    case 'none':
      // The diff is only consulted after the grace window: the consumer may
      // deploy untouched units too, and a record that appears must win.
      if (elapsedMs >= graceMs && diffEmpty()) {
        return { action: 'exit', code: 0, line: `SKIPPED no changes in ${paths.join(' ')}` };
      }
      if (!timedOut) return { action: 'poll' };
      return { action: 'exit', code: 1, line: `TIMEOUT no ${environment ? `${environment} ` : ''}deployment for ${unit} at ${sha} after ${mins} min` };
    default:
      return { action: 'exit', code: 2, line: `UNKNOWN deployment state ${c.state} for ${unit} at ${sha}` };
  }
}

// ── promote-check ──────────────────────────────────────────────────────────
// `promote-check --head <sha> --production-ref <ref> --environment <name> --units <json>`
// Polls every 20 s (--timeout-min, default 30) until every touched unit is
// terminal, because promote runs on the same push as the staging deploy.
// For each unit the promote touches, the newest staging Deployment whose SHA covers the unit's last touching commit (and is in the
// promoted history) must be green. Prints one line per unit, then
// `PROMOTE-GATE ok` (exit 0) or `PROMOTE-GATE FAILED <n> unit(s)` (exit 1).

function parsePromoteArgs(argv) {
  const out = { head: null, productionRef: null, environment: null, units: null, timeoutMin: 30 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) throw new Error(`${a} needs a value`);
      return argv[++i];
    };
    switch (a) {
      case '--head': out.head = next(); break;
      case '--production-ref': out.productionRef = next(); break;
      case '--environment': out.environment = next(); break;
      case '--timeout-min': out.timeoutMin = Number(next()); break;
      case '--units': {
        let u;
        try { u = JSON.parse(next()); } catch { throw new Error('--units is not valid JSON'); }
        if (!Array.isArray(u) || u.length === 0) throw new Error('--units must be a non-empty JSON array');
        out.units = u.map((x) => {
          const paths = String(x && x.paths || '').split(',').map((p) => p.trim()).filter(Boolean);
          if (!x || typeof x.name !== 'string' || !x.name || paths.length === 0) throw new Error('each unit needs name and paths');
          return { name: x.name, paths };
        });
        break;
      }
      default: throw new Error(`Unknown argument: ${a}`);
    }
  }
  for (const [k, flag] of [['head', '--head'], ['productionRef', '--production-ref'], ['environment', '--environment'], ['units', '--units']]) {
    if (!out[k]) throw new Error(`${flag} is required`);
  }
  if (!Number.isFinite(out.timeoutMin) || out.timeoutMin <= 0) throw new Error('--timeout-min must be a positive number');
  return out;
}

/** covers(sha): `last` is an ancestor of sha and sha is an ancestor of head. Unknown SHAs do not cover. */
function makeCovers(last, head, cwd) {
  const isAncestor = (a, b) => spawnSync('git', ['merge-base', '--is-ancestor', a, b], { cwd }).status === 0;
  return (sha) => isAncestor(last, sha) && isAncestor(sha, head);
}

/** Newest staging record of `unit` whose SHA covers. */
function pickCovering(deps, unit, covers) {
  return deps.filter((d) => d.task === 'deploy' && recordUnit(d) === unit && covers(d.sha)).sort(byNewest)[0] || null;
}

/**
 * results: [{touched, classification}]. Keeps polling while any touched unit is
 * pending or has no record, until timedOut; then those count as failed, as do
 * failed and unknown. Returns { action: 'poll' } or { action: 'done', failed }.
 */
function decidePromote(results, timedOut) {
  const open = (r) => r.touched && (r.classification.kind === 'pending' || r.classification.kind === 'none');
  if (!timedOut && results.some(open)) return { action: 'poll' };
  return { action: 'done', failed: results.filter((r) => r.touched && r.classification.kind !== 'ready').length };
}

function promoteLine(unit, { touched, classification: c, sha, last, timedOutMin = 0 }) {
  if (!touched) return `- \`${unit}\`: not touched`;
  const short = (s) => String(s).slice(0, 7);
  switch (c.kind) {
    case 'ready': return `- \`${unit}\`: success ${c.url} (${short(sha)})`;
    case 'failed': return `- \`${unit}\`: ${c.state} ${c.url} (${short(sha)})`;
    case 'pending': return `- \`${unit}\`: ${timedOutMin ? 'TIMEOUT still ' : ''}${c.state} (${short(sha)})`;
    case 'none': return `- \`${unit}\`: no staging deployment covers ${short(last)}${timedOutMin ? ` after ${timedOutMin} min` : ''}`;
    default: return `- \`${unit}\`: unknown state ${c.state} (${short(sha)})`;
  }
}

// promote.yml redirects stdout into the PR body, and fetchJson (shared with the
// Vercel script) logs retries with console.log. Send console.log to stderr here
// so stdout carries only the unit lines and the PROMOTE-GATE line.
async function promoteCheck(argv) {
  const realLog = console.log;
  console.log = console.error;
  try { return await promoteCheckBody(argv); } finally { console.log = realLog; }
}

/** API base, repo and headers from the environment; null (after saying why) when a required variable is missing. */
function githubEnv() {
  const token = process.env.GITHUB_TOKEN;
  const repo = process.env.GITHUB_REPOSITORY;
  if (!token) { console.error('GITHUB_TOKEN is not set'); return null; }
  if (!repo) { console.error('GITHUB_REPOSITORY is not set'); return null; }
  const api = (process.env.GITHUB_API_URL || 'https://api.github.com').replace(/\/+$/, '');
  const headers = { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' };
  return { api, repo, headers };
}

async function promoteCheckBody(argv) {
  const args = parsePromoteArgs(argv);
  const gh = githubEnv();
  if (!gh) return 2;
  const { api, repo, headers } = gh;
  const cwd = process.env.REPO_ROOT || process.cwd();
  const started = Date.now();
  const deadline = started + args.timeoutMin * 60_000;
  // The unit's last touching commit does not change between polls.
  const lasts = args.units.map((u) => {
    const gl = spawnSync('git', ['log', '-1', '--format=%H', `${args.productionRef}..${args.head}`, '--', ...u.paths], { cwd, encoding: 'utf8' });
    if (gl.status !== 0) throw new Error(`git log failed: ${String(gl.stderr).trim().slice(0, 200)}`);
    return gl.stdout.trim();
  });
  for (;;) {
    // ponytail: first 100 staging deployments; paginate if a consumer ever posts more between promotes
    const deps = await fetchJson(`${api}/repos/${repo}/deployments?${new URLSearchParams({
      environment: args.environment, task: 'deploy', per_page: '100',
    })}`, headers, deadline + 60_000);
    if (!Array.isArray(deps)) throw new Error('deployments response is not an array');
    const stagingOnly = deps.filter((d) => String(d.environment).toLowerCase() === args.environment.toLowerCase());
    const results = [];
    for (let i = 0; i < args.units.length; i++) {
      const last = lasts[i];
      if (!last) { results.push({ name: args.units[i].name, touched: false }); continue; }
      const dep = pickCovering(stagingOnly, args.units[i].name, makeCovers(last, args.head, cwd));
      const statuses = dep ? await fetchJson(`${api}/repos/${repo}/deployments/${dep.id}/statuses?per_page=100`, headers, deadline + 60_000) : [];
      if (!Array.isArray(statuses)) throw new Error('statuses response is not an array');
      results.push({ name: args.units[i].name, touched: true, classification: classify(dep, statuses), sha: dep && dep.sha, last });
    }
    const timedOut = Date.now() >= deadline;
    const verdict = decidePromote(results, timedOut);
    if (verdict.action === 'done') {
      for (const r of results) process.stdout.write(`${promoteLine(r.name, { ...r, timedOutMin: timedOut ? args.timeoutMin : 0 })}\n`);
      process.stdout.write(`${verdict.failed ? `PROMOTE-GATE FAILED ${verdict.failed} unit(s)` : 'PROMOTE-GATE ok'}\n`);
      return verdict.failed ? 1 : 0;
    }
    console.error(`${Math.round((Date.now() - started) / 1000)}s: waiting on staging deployments, polling again in ${POLL_MS / 1000}s`);
    await sleepUntil(POLL_MS, deadline);
  }
}

async function main() {
  if (process.argv[2] === 'promote-check') return promoteCheck(process.argv.slice(3));
  const args = parseArgs(process.argv.slice(2));
  const gh = githubEnv();
  if (!gh) return 2;
  const { api, repo, headers } = gh;
  // ponytail: first 100 deployments for one SHA; paginate if a consumer ever posts more
  const listUrl = `${api}/repos/${repo}/deployments?${new URLSearchParams({
    sha: args.sha, environment: args.environment, task: 'deploy', per_page: '100',
  })}`;
  const diffEmpty = makeSkipCheck(args.base, args.sha, args.paths, process.env.REPO_ROOT || process.cwd());
  const timeoutMs = args.timeoutMin * 60_000;
  const graceMs = args.graceMin * 60_000;
  const started = Date.now();
  const deadline = started + timeoutMs;
  console.log(`Waiting for ${args.environment} deployment of ${args.unit} at ${args.sha} (timeout ${args.timeoutMin} min, grace ${args.graceMin} min)`);

  for (;;) {
    const deps = await fetchJson(listUrl, headers, deadline);
    if (!Array.isArray(deps)) throw new Error('deployments response is not an array');
    const dep = newestMatching(deps, args);
    const statuses = dep ? await fetchJson(`${api}/repos/${repo}/deployments/${dep.id}/statuses?per_page=100`, headers, deadline) : [];
    if (!Array.isArray(statuses)) throw new Error('statuses response is not an array');
    const classification = classify(dep, statuses);
    const elapsedMs = Date.now() - started;
    const verdict = decide({
      classification, diffEmpty, elapsedMs, graceMs, timeoutMs,
      sha: args.sha, unit: args.unit, environment: args.environment, paths: args.paths,
    });
    if (verdict.action === 'exit') {
      console.log(verdict.line);
      return verdict.code;
    }
    console.log(`${Math.round(elapsedMs / 1000)}s: ${classification.kind}${classification.state ? ` (${classification.state})` : ''}, polling again in ${POLL_MS / 1000}s`);
    await sleepUntil(POLL_MS, deadline);
  }
}

module.exports = {
  parseArgs, recordUnit, recordMatches, newestMatching, classify, decide,
  parsePromoteArgs, makeCovers, pickCovering, promoteLine, decidePromote, makeSkipCheck,
};

// process.exitCode, not process.exit(): the last stdout line is the verdict.
if (require.main === module) {
  main().then(
    (code) => { process.exitCode = code; },
    (err) => {
      // Messages carry status codes, body snippets and git stderr only, never the token.
      console.error(`ERROR ${err.message}`);
      process.exitCode = 2;
    },
  );
}
