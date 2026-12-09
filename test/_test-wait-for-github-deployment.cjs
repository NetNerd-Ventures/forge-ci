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
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const mod = require(path.resolve(__dirname, '..', 'scripts', 'wait-for-github-deployment.cjs'));
const { parseArgs, recordUnit, recordMatches, newestMatching, classify, decide, promoteLine, pickCovering, makeCovers, parsePromoteArgs, decidePromote, makeSkipCheck } = mod;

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
ok(recordMatches(dep({ environment: 'Production' }), target), 'environment names are case-insensitive');
ok(!recordMatches(dep({ environment: 'production' }), { ...target, environment: 'staging' }), 'production record never matches staging');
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

// ── promote-check ──────────────────────────────────────────────────────────

{
  const A = 'a'.repeat(40), B = 'b'.repeat(40), C = 'c'.repeat(40);
  const deps = [
    dep({ id: 1, sha: A, created_at: '2026-12-09T09:00:00Z' }),
    dep({ id: 2, sha: B, created_at: '2026-12-09T10:00:00Z' }),
    dep({ id: 3, sha: C, created_at: '2026-12-09T11:00:00Z' }),
    dep({ id: 4, sha: B, payload: { unit: 'api' }, created_at: '2026-12-09T12:00:00Z' }),
  ];
  eq(pickCovering(deps, 'app', (s) => s !== C).id, 2, 'pickCovering: newest covering record of the unit');
  eq(pickCovering(deps, 'api', () => true).id, 4, 'pickCovering: other units ignored');
  eq(pickCovering(deps, 'app', () => false), null, 'pickCovering: nothing covers');
  eq(pickCovering(deps, 'worker', () => true), null, 'pickCovering: unit without records');

  eq(promoteLine('web', { touched: false }), '- `web`: not touched', 'promoteLine not touched');
  eq(promoteLine('web', { touched: true, classification: { kind: 'ready', url: 'https://s' }, sha: A }), `- \`web\`: success https://s (${A.slice(0, 7)})`, 'promoteLine ready');
  eq(promoteLine('api', { touched: true, classification: { kind: 'failed', state: 'failure', url: 'https://l' }, sha: A }), `- \`api\`: failure https://l (${A.slice(0, 7)})`, 'promoteLine failed');
  eq(promoteLine('worker', { touched: true, classification: { kind: 'none' }, last: B }), `- \`worker\`: no staging deployment covers ${B.slice(0, 7)}`, 'promoteLine none');
  ok(/in_progress/.test(promoteLine('web', { touched: true, classification: { kind: 'pending', state: 'in_progress' }, sha: A })), 'promoteLine pending names state');

  eq(parsePromoteArgs(['--head', A, '--production-ref', 'origin/main', '--environment', 'staging', '--units', '[{"name":"web","paths":"apps/web"}]']),
    { head: A, productionRef: 'origin/main', environment: 'staging', units: [{ name: 'web', paths: ['apps/web'] }], timeoutMin: 30 }, 'parsePromoteArgs');
  eq(parsePromoteArgs(['--head', A, '--production-ref', 'o/m', '--environment', 's', '--units', '[{"name":"a","paths":"."}]', '--timeout-min', '5']).timeoutMin, 5, 'parsePromoteArgs --timeout-min');
  throws(() => parsePromoteArgs(['--head', A, '--production-ref', 'o/m', '--environment', 's', '--units', '[{"name":"a","paths":"."}]', '--timeout-min', '0']), /--timeout-min/, 'parsePromoteArgs bad timeout');

  const R = (kind, extra = {}) => ({ touched: true, classification: { kind, ...extra } });
  const NT = { touched: false };
  eq(decidePromote([NT, R('ready'), R('failed', { state: 'failure' }), R('unknown')], false), { action: 'done', failed: 2 }, 'decidePromote: all terminal is done, failed+unknown counted');
  eq(decidePromote([R('ready'), NT], false), { action: 'done', failed: 0 }, 'decidePromote: ready and untouched pass');
  eq(decidePromote([R('ready'), R('pending', { state: 'in_progress' })], false), { action: 'poll' }, 'decidePromote: pending before deadline polls');
  eq(decidePromote([R('none')], false), { action: 'poll' }, 'decidePromote: no record before deadline polls');
  eq(decidePromote([R('ready'), R('pending', { state: 'in_progress' }), R('none')], true), { action: 'done', failed: 2 }, 'decidePromote: open units at deadline fail');
  eq(promoteLine('web', { touched: true, classification: { kind: 'pending', state: 'in_progress' }, sha: A, timedOutMin: 30 }), `- \`web\`: TIMEOUT still in_progress (${A.slice(0, 7)})`, 'promoteLine pending timeout');
  eq(promoteLine('worker', { touched: true, classification: { kind: 'none' }, last: B, timedOutMin: 30 }), `- \`worker\`: no staging deployment covers ${B.slice(0, 7)} after 30 min`, 'promoteLine none timeout');
  throws(() => parsePromoteArgs(['--head', A]), /--production-ref is required/, 'parsePromoteArgs requires flags');

  // Throwaway repo: unit touched in c1 (apps/web), deployment on c3; c0 is production.
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'wfgd-promote-'));
  const g = (...a) => spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...a], { cwd: repo, encoding: 'utf8' });
  const commit = (file, body, msg) => {
    fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    fs.writeFileSync(path.join(repo, file), body);
    g('add', '.'); g('commit', '-qm', msg);
    return g('rev-parse', 'HEAD').stdout.trim();
  };
  g('init', '-q', '-b', 'main');
  const c0 = commit('README', '0', 'zero');
  g('branch', 'prod');
  const c1 = commit('apps/web/a.txt', '1', 'one');
  commit('docs/d.txt', '2', 'two');
  const c3 = commit('docs/e.txt', '3', 'three');
  eq(g('log', '-1', '--format=%H', `prod..${c3}`, '--', 'apps/web').stdout.trim(), c1, 'last touching commit is c1');
  const covers = makeCovers(c1, c3, repo);
  ok(covers(c3) === true, 'covers: deployment on head covers');
  ok(covers(c1) === true, 'covers: deployment on the touching commit covers');
  ok(covers(c0) === false, 'covers: older than the touching commit does not');
  ok(covers('f'.repeat(40)) === false, 'covers: unknown SHA is not covering, no crash');
  fs.rmSync(repo, { recursive: true, force: true });
}

// ── promote-check stdout is only unit lines + verdict ──────────────────────

async function promoteStdoutCase() {
  const http = require('http');
  const { spawn } = require('child_process');
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'wfgd-stdout-'));
  const g = (...a) => spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...a], { cwd: repo, encoding: 'utf8' });
  g('init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(repo, 'README'), '0'); g('add', '.'); g('commit', '-qm', 'zero'); g('branch', 'prod');
  fs.mkdirSync(path.join(repo, 'apps/web'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'apps/web/a'), '1'); g('add', '.'); g('commit', '-qm', 'one');
  const head = g('rev-parse', 'HEAD').stdout.trim();
  let first = true;
  const server = http.createServer((req, res) => {
    if (first) { first = false; res.writeHead(503, { 'retry-after': '1' }); res.end('x'); return; }
    res.writeHead(200, { 'content-type': 'application/json' });
    if (req.url.includes('/statuses')) res.end(JSON.stringify([st({ environment_url: 'https://e' })]));
    else res.end(JSON.stringify([dep({ sha: head, environment: 'Staging', payload: { unit: 'web' } })]));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const out = await new Promise((resolve) => {
    const c = spawn('node', [path.resolve(__dirname, '..', 'scripts', 'wait-for-github-deployment.cjs'), 'promote-check',
      '--head', head, '--production-ref', 'prod', '--environment', 'staging', '--units', '[{"name":"web","paths":"apps/web"}]'], {
      env: { ...process.env, GITHUB_TOKEN: 't', GITHUB_REPOSITORY: 'o/r', GITHUB_API_URL: `http://127.0.0.1:${server.address().port}`, REPO_ROOT: repo },
    });
    let stdout = ''; let stderr = '';
    c.stdout.on('data', (d) => { stdout += d; }); c.stderr.on('data', (d) => { stderr += d; });
    c.on('close', (code) => resolve({ code, stdout, stderr }));
  });
  server.close();
  fs.rmSync(repo, { recursive: true, force: true });
  eq(out.stdout.trim().split('\n'), [`- \`web\`: success https://e (${head.slice(0, 7)})`, 'PROMOTE-GATE ok'], 'promote-check stdout: unit lines and verdict only, case-insensitive env');
  ok(/retry 1\//.test(out.stderr), 'promote-check retry log went to stderr');
}

// ── makeSkipCheck: SKIPPED only when the push range is known ────────────────
// A web change followed by a docs-only commit, pushed together. With the real
// push base the web paths changed; falling back to <sha>^ would see only the
// docs commit and wrongly allow SKIPPED for a unit that has no record.
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skip-check-'));
  const g = (...a) => spawnSync('git', a, { cwd: dir, encoding: 'utf8' });
  g('init', '-q'); g('config', 'user.email', 't@example.com'); g('config', 'user.name', 't');
  const commit = (file, msg) => {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), msg);
    g('add', '-A'); g('commit', '-qm', msg);
    return g('rev-parse', 'HEAD').stdout.trim();
  };
  const c0 = commit('README.md', 'c0');
  commit('apps/web/index.js', 'c1');
  const c2 = commit('docs/notes.md', 'c2');
  const quiet = (fn) => { const l = console.log; console.log = () => {}; try { return fn(); } finally { console.log = l; } };
  eq(quiet(() => makeSkipCheck(c0, c2, ['apps/web'], dir)()), false, 'skip check: known base, web changed in range -> not skippable');
  eq(quiet(() => makeSkipCheck(c0, c2, ['apps/api'], dir)()), true, 'skip check: known base, api untouched -> skippable');
  eq(quiet(() => makeSkipCheck(null, c2, ['apps/api'], dir)()), false, 'skip check: no base (first push) -> never skippable');
  eq(quiet(() => makeSkipCheck(OTHER, c2, ['apps/api'], dir)()), false, 'skip check: base not in checkout (force push) -> never skippable');
  fs.rmSync(dir, { recursive: true, force: true });
}

// ── report ─────────────────────────────────────────────────────────────────

promoteStdoutCase().then(() => {
  console.log(`\n${pass} passed, ${fail.length} failed`);
  if (fail.length) {
    for (const f of fail) console.log(`  FAIL ${f}`);
    process.exit(1);
  }
});
