#!/usr/bin/env node
/**
 * scripts/detect-package-manager.sh: pnpm vs npm/yarn from a consumer checkout.
 *
 *   node test/_test-detect-package-manager.cjs
 *
 * Offline. Runs the real script against the fixtures under
 * test/fixtures/package-managers/ plus a few temp trees for combinations
 * the committed fixtures do not cover (yarn.lock + packageManager, empty
 * tree, REPO_ROOT vs cwd).
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const SCRIPT = path.join(ROOT, 'scripts', 'detect-package-manager.sh');
const FIX = path.join(__dirname, 'fixtures', 'package-managers');

let pass = 0;
const fail = [];
const eq = (got, exp, label) => {
  const g = JSON.stringify(got), e = JSON.stringify(exp);
  if (g === e) pass++;
  else fail.push(`${label}\n      got ${g}\n      exp ${e}`);
};

const run = (repoRoot, cwd, extraEnv) => {
  const outFile = path.join(os.tmpdir(), `dpm-${process.pid}-${pass}.out`);
  const env = { ...process.env, GITHUB_OUTPUT: outFile, ...(extraEnv || {}) };
  if (repoRoot !== undefined) env.REPO_ROOT = repoRoot;
  else delete env.REPO_ROOT;
  const res = spawnSync('bash', [SCRIPT], {
    cwd: cwd || ROOT,
    env,
    encoding: 'utf8',
  });
  const output = fs.existsSync(outFile) ? fs.readFileSync(outFile, 'utf8') : '';
  try { fs.unlinkSync(outFile); } catch { /* ignore */ }
  return {
    status: res.status,
    stdout: (res.stdout || '').trim(),
    stderr: (res.stderr || '').trim(),
    output,
  };
};

const fields = (text) => {
  const out = {};
  for (const line of text.split('\n')) {
    const i = line.indexOf('=');
    if (i === -1) continue;
    out[line.slice(0, i)] = line.slice(i + 1);
  }
  return out;
};

{
  const r = run(path.join(FIX, 'pnpm-lock'));
  eq(r.status, 0, 'pnpm-lock fixture exits 0');
  eq(r.stdout, 'pnpm', 'pnpm-lock.yaml means pnpm');
  eq(fields(r.output), { manager: 'pnpm', cache: 'pnpm' }, 'pnpm-lock writes cache=pnpm');
}

{
  const r = run(path.join(FIX, 'pnpm-field'));
  eq(r.status, 0, 'pnpm-field fixture exits 0');
  eq(r.stdout, 'pnpm', 'packageManager pnpm@… means pnpm');
  eq(fields(r.output), { manager: 'pnpm', cache: '' }, 'pnpm-field has no lockfile so cache is empty');
}

{
  const r = run(path.join(FIX, 'npm'));
  eq(r.status, 0, 'npm fixture exits 0');
  eq(r.stdout, 'npm', 'package-lock.json without pnpm signals means npm');
  eq(fields(r.output), { manager: 'npm', cache: '' }, 'npm writes empty cache');
}

{
  const r = run(path.join(FIX, 'yarn'));
  eq(r.status, 0, 'yarn fixture exits 0');
  eq(r.stdout, 'yarn', 'yarn.lock without pnpm signals means yarn');
  eq(fields(r.output), { manager: 'yarn', cache: '' }, 'yarn writes empty cache');
}

{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dpm-empty-'));
  const r = run(tmp);
  eq(r.status, 0, 'empty tree exits 0');
  eq(r.stdout, 'npm', 'empty tree is npm');
  fs.rmSync(tmp, { recursive: true, force: true });
}

{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dpm-npm-field-'));
  fs.writeFileSync(path.join(tmp, 'package.json'), JSON.stringify({
    packageManager: 'npm@10.9.0',
  }));
  const r = run(tmp);
  eq(r.stdout, 'npm', 'packageManager npm@… is npm');
  eq(fields(r.output).cache, '', 'packageManager npm@… does not set cache');
  fs.rmSync(tmp, { recursive: true, force: true });
}

{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dpm-both-'));
  fs.writeFileSync(path.join(tmp, 'yarn.lock'), '# yarn lockfile v1\n');
  fs.writeFileSync(path.join(tmp, 'package.json'), JSON.stringify({
    packageManager: 'pnpm@10.28.0',
  }));
  const r = run(tmp);
  eq(r.stdout, 'pnpm', 'packageManager pnpm@… wins over yarn.lock');
  eq(fields(r.output).cache, '', 'pnpm-from-field + yarn.lock still has no pnpm lockfile');
  fs.rmSync(tmp, { recursive: true, force: true });
}

{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dpm-root-'));
  fs.writeFileSync(path.join(tmp, 'pnpm-lock.yaml'), 'lockfileVersion: "9.0"\n');
  const decoy = fs.mkdtempSync(path.join(os.tmpdir(), 'dpm-cwd-'));
  fs.writeFileSync(path.join(decoy, 'package-lock.json'), '{}\n');
  const r = run(tmp, decoy);
  eq(r.stdout, 'pnpm', 'REPO_ROOT wins over cwd');
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.rmSync(decoy, { recursive: true, force: true });
}

if (fail.length) {
  console.error(`\n${fail.length} FAILED:\n  - ${fail.join('\n  - ')}\n`);
  console.log(`${pass} passed, ${fail.length} failed`);
  process.exit(1);
}
console.log(`${pass} passed, 0 failed`);
