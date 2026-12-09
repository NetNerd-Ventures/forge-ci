#!/usr/bin/env node
/**
 * scripts/wait-for-github-deployment.cjs: the pure parts.
 *
 *   node test/_test-wait-for-github-deployment.cjs
 *
 * Offline. Fixtures use the REST shape of GET /repos/{repo}/deployments
 * (`id, sha, ref, task, environment, payload, created_at`) and of
 * .../statuses (`id, state, environment_url, log_url, target_url, created_at`).
 * The poll loop is a thin shell around the exported functions.
 */
const path = require('path');

const mod = require(path.resolve(__dirname, '..', 'scripts', 'wait-for-github-deployment.cjs'));
const { parseArgs, recordUnit, recordMatches, newestMatching, classify, decide } = mod;

let pass = 0;
const fail = [];
const ok = (cond, label, detail) => {
  if (cond) pass++;
  else fail.push(`${label}${detail === undefined ? '' : `\n      ${detail}`}`);
};
const eq = (got, exp, label) => {
  const g = JSON.stringify(got), e = JSON.stringify(exp);
  if (g === e) pass++;
  else fail.push(`${label}\n      got ${g}\n      exp ${e}`);
};
const throws = (fn, re, label) => {
  try { fn(); fail.push(`${label}\n      did not throw`); }
  catch (err) { if (re.test(err.message)) pass++; else fail.push(`${label}\n      threw ${err.message}`); }
};

const SHA = 'df2020b4964c37de7029918e87265fa68485c65d';
const OTHER = '9b985469ae3a02d55910504aa7f42c4ee94fd367';
const dep = (o = {}) => ({
  id: 1, sha: SHA, ref: SHA, task: 'deploy', environment: 'production', payload: { unit: 'app' },
  created_at: '2026-12-09T10:00:00Z', ...o,
});
const st = (o = {}) => ({ id: 1, state: 'success', environment_url: null, log_url: null, target_url: null, created_at: '2026-12-09T10:01:00Z', ...o });
const target = { sha: SHA, environment: 'production', unit: 'app' };

// ── parseArgs ──────────────────────────────────────────────────────────────

const base = ['--sha', SHA, '--environment', 'production', '--unit', 'app', '--paths', 'apps/web/, infra/'];
const without = (flag) => { const i = base.indexOf(flag); return [...base.slice(0, i), ...base.slice(i + 2)]; };
{
  const a = parseArgs(base);
  eq(a, { sha: SHA, environment: 'production', unit: 'app', paths: ['apps/web/', 'infra/'], base: null, timeoutMin: 30, graceMin: 3 }, 'parseArgs defaults');
  eq(parseArgs([...base, '--base', '0'.repeat(40)]).base, null, 'all-zero --base becomes null');
  eq(parseArgs([...base, '--base', OTHER, '--timeout-min', '5', '--grace-min', '1']).base, OTHER, 'parseArgs keeps --base');
  for (const flag of ['--sha', '--environment', '--unit', '--paths']) {
    throws(() => parseArgs(without(flag)), new RegExp(`${flag} is required`), `missing ${flag} throws`);
  }
  throws(() => parseArgs(['--sha', 'abc', ...without('--sha')]), /--sha must be 40/, 'short sha throws');
  throws(() => parseArgs([...base, '--nope', 'x']), /Unknown argument: --nope/, 'unknown flag throws');
  throws(() => parseArgs([...base, '--timeout-min', '0']), /--timeout-min/, 'bad timeout throws');
}

// ── recordUnit ─────────────────────────────────────────────────────────────

eq(recordUnit(dep({ payload: { unit: 'api' } })), 'api', 'unit from payload object');
eq(recordUnit(dep({ payload: '{"unit":"worker"}' })), 'worker', 'unit from JSON string payload');
eq(recordUnit(dep({ payload: {} })), 'app', 'app when payload has no unit');
eq(recordUnit({ ...dep(), payload: undefined }), 'app', 'app when payload absent');
eq(recordUnit(dep({ payload: '' })), 'app', 'app when payload is empty string');
eq(recordUnit(dep({ payload: 'not json' })), 'app', 'app when payload is a non-JSON string');

// ── recordMatches ──────────────────────────────────────────────────────────

ok(recordMatches(dep(), target), 'matching record matches');
ok(!recordMatches(dep({ environment: 'staging' }), target), 'environment mismatch: staging record never satisfies production');
ok(!recordMatches(dep({ sha: OTHER }), target), 'different sha does not match');
ok(!recordMatches(dep({ task: 'deploy:migrations' }), target), 'different task does not match');
ok(!recordMatches(dep({ payload: { unit: 'api' } }), target), 'different unit does not match');

// ── newestMatching ─────────────────────────────────────────────────────────

{
  const old = dep({ id: 5, created_at: '2026-12-09T10:00:00Z' });
  const neu = dep({ id: 4, created_at: '2026-12-09T11:00:00Z' });
  eq(newestMatching([old, neu], target).id, 4, 'newest by created_at wins');
  const tie = dep({ id: 9, created_at: '2026-12-09T10:00:00Z' });
  eq(newestMatching([old, tie], target).id, 9, 'id breaks a created_at tie');
  const newerStaging = dep({ id: 99, environment: 'staging', created_at: '2026-12-09T12:00:00Z' });
  eq(newestMatching([old, newerStaging], target).id, 5, 'non-matching newer record ignored');
  eq(newestMatching([newerStaging], target), null, 'null when none match');
  eq(newestMatching([], target), null, 'null on empty list');
}

// ── classify ───────────────────────────────────────────────────────────────

eq(classify(null, []), { kind: 'none' }, 'no record is none');
eq(classify(dep(), []), { kind: 'pending', state: 'created' }, 'no statuses is pending/created');
for (const s of ['queued', 'pending', 'in_progress']) {
  eq(classify(dep(), [st({ state: s })]), { kind: 'pending', state: s }, `${s} is pending`);
}
eq(classify(dep(), [st({ environment_url: 'https://e' })]), { kind: 'ready', url: 'https://e' }, 'success uses environment_url');
eq(classify(dep(), [st({ target_url: 'https://t' })]), { kind: 'ready', url: 'https://t' }, 'success falls back to target_url');
eq(classify(dep(), [st()]), { kind: 'ready', url: '(no environment_url)' }, 'success with no url');
for (const s of ['failure', 'error']) {
  eq(classify(dep(), [st({ state: s, log_url: 'https://l' })]), { kind: 'failed', state: s, url: 'https://l' }, `${s} uses log_url`);
}
eq(classify(dep(), [st({ state: 'failure', target_url: 'https://t' })]), { kind: 'failed', state: 'failure', url: 'https://t' }, 'failure falls back to target_url');
eq(classify(dep(), [st({ state: 'failure' })]), { kind: 'failed', state: 'failure', url: '(no log_url)' }, 'failure with no url');
eq(
  classify(dep(), [st({ id: 2, state: 'inactive', created_at: '2026-12-09T10:05:00Z' }), st({ id: 1, environment_url: 'https://e' })]),
  { kind: 'ready', url: 'https://e' }, 'inactive after success is ready',
);
eq(classify(dep(), [st({ state: 'inactive' })]), { kind: 'unknown', state: 'inactive' }, 'inactive without success is unknown');
eq(classify(dep(), [st({ state: 'weird' })]), { kind: 'unknown', state: 'weird' }, 'other state is unknown');
eq(
  classify(dep(), [
    st({ id: 1, state: 'in_progress', created_at: '2026-12-09T10:01:00Z' }),
    st({ id: 3, state: 'failure', log_url: 'https://l', created_at: '2026-12-09T10:03:00Z' }),
    st({ id: 2, state: 'success', created_at: '2026-12-09T10:02:00Z' }),
  ]),
  { kind: 'failed', state: 'failure', url: 'https://l' }, 'statuses sorted newest first, not trusted in API order',
);

// ── decide ─────────────────────────────────────────────────────────────────

{
  const MIN = 60_000;
  const d = (classification, over = {}) => decide({
    classification, diffEmpty: () => { throw new Error('diffEmpty must not run'); },
    elapsedMs: 1 * MIN, graceMs: 3 * MIN, timeoutMs: 30 * MIN, sha: SHA, unit: 'app', environment: 'production', paths: ['apps/web/', 'infra/'], ...over,
  });
  eq(d({ kind: 'ready', url: 'https://e' }), { action: 'exit', code: 0, line: 'READY https://e' }, 'ready');
  eq(d({ kind: 'failed', state: 'failure', url: 'https://l' }), { action: 'exit', code: 1, line: 'FAILED failure https://l' }, 'failed');
  eq(d({ kind: 'pending', state: 'in_progress' }), { action: 'poll' }, 'pending before timeout polls');
  eq(
    d({ kind: 'pending', state: 'in_progress' }, { elapsedMs: 30 * MIN }),
    { action: 'exit', code: 1, line: `TIMEOUT deployment for app at ${SHA} still in_progress after 30 min` }, 'pending at timeout',
  );
  eq(d({ kind: 'none' }), { action: 'poll' }, 'none before grace polls without diff');
  eq(d({ kind: 'none' }, { elapsedMs: 5 * MIN, diffEmpty: () => true }), { action: 'exit', code: 0, line: 'SKIPPED no changes in apps/web/ infra/' }, 'none after grace, empty diff, skipped');
  eq(d({ kind: 'none' }, { elapsedMs: 5 * MIN, diffEmpty: () => false }), { action: 'poll' }, 'none after grace with changes polls');
  eq(
    d({ kind: 'none' }, { elapsedMs: 30 * MIN, diffEmpty: () => false }),
    { action: 'exit', code: 1, line: `TIMEOUT no production deployment for app at ${SHA} after 30 min` }, 'none at timeout with changes',
  );
  eq(d({ kind: 'failed', state: 'failure', url: 'u' }, { diffEmpty: () => true }).code, 1, 'record beats empty diff');
  const u = d({ kind: 'unknown', state: 'weird' });
  eq([u.action, u.code, /^UNKNOWN /.test(u.line)], ['exit', 2, true], 'unknown exits 2');
}

// ── report ─────────────────────────────────────────────────────────────────

console.log(`\n${pass} passed, ${fail.length} failed`);
if (fail.length) {
  for (const f of fail) console.log(`  FAIL ${f}`);
  process.exit(1);
}
