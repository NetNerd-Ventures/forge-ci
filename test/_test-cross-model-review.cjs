#!/usr/bin/env node
/**
 * Cross-model review: the pure decision functions behind
 * scripts/cross-model-review.mjs (repo root).
 *
 *   node test/_test-cross-model-review.cjs
 *
 * Pure: no DB, no network, no API key. The script is ESM, so it is loaded
 * with a dynamic import() from this CommonJS harness.
 *
 * What is pinned here is the policy, not the HTTP: which vendor reviews
 * whose code, what happens when that vendor is down, when a high finding
 * blocks the merge and when the override label lets it through, that an
 * oversized diff never reaches a model, and that the sticky comment is
 * found by its marker and nothing else.
 */
const path = require('path');
const fs = require('fs');
const os = require('os');
const { pathToFileURL } = require('url');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const SCRIPT = path.join(ROOT, 'scripts', 'cross-model-review.mjs');
const CONFIG = path.join(ROOT, 'scripts', 'cross-model-review.config.json');

let pass = 0;
const fail = [];
const eq = (got, exp, label) => {
  const g = JSON.stringify(got), e = JSON.stringify(exp);
  if (g === e) pass++;
  else fail.push(`${label}\n      got ${g}\n      exp ${e}`);
};
const throws = (fn, re, label) => {
  try {
    fn();
    fail.push(`${label}\n      expected a throw, got none`);
  } catch (err) {
    if (re.test(String(err && err.message))) pass++;
    else fail.push(`${label}\n      threw ${JSON.stringify(String(err && err.message))}\n      exp match ${re}`);
  }
};

const CLAUDE = 'dev@example.com\nClaude Opus 5 (1M context) <noreply@anthropic.com>\n';
const CLAUDE_OLD = 'other-dev@example.com\nClaude Opus 5 <noreply@anthropic.com>\n';
const CODEX = 'dev@example.com\nCodex <codex@openai.com>\n';
const CODEX_UPPER = 'dev@example.com\nCodex <CODEX@OpenAI.com>\n';
const HUMAN = 'dev@example.com\n\n';
const HUMAN_NO_TRAILER = 'other-dev@example.com\n';

(async () => {
  const mod = await import(pathToFileURL(SCRIPT).href);
  const {
    detectAuthorVendors,
    chooseReviewer,
    availableVendors,
    noReviewerReason,
    noReviewerOutcome,
    review,
    checkDiffSize,
    cropLongLines,
    DIFF_TOO_LARGE,
    evaluateVerdict,
    findStickyComment,
    STICKY_MARKER,
    OVERRIDE_LABEL,
    REVIEW_SCHEMA,
    buildPrompt,
    projectRules,
    extractText,
    renderComment,
    loadConfig,
    parseLabels,
    hasOverride,
    COMMENT_LIMIT,
    parseArgs,
    renderSummary,
    chooseTier,
    modelFor,
    parseNameStatus,
  } = mod;

  const config = loadConfig(CONFIG);

  // ── config shape ────────────────────────────────────────────────────────

  eq(Object.keys(config.models).sort(), ['anthropic', 'openai', 'xai'], 'one model id per vendor');
  eq(config.models.anthropic, 'claude-opus-5', 'the Anthropic id is the exact string, no date suffix');
  eq(config.diffCapBytes, 150 * 1024, 'the diff cap is 150 KB');
  eq(config.timeouts, { vendorMs: 600000, githubMs: 30000 }, 'vendor and GitHub fetch timeouts live in the config');
  eq(config.authors.anthropic, ['anthropic.com'], 'Anthropic trailers are matched by domain');
  eq(config.authors.openai, ['openai.com'], 'the OpenAI domain is a documented assumption, config-driven');
  for (const v of ['anthropic', 'openai', 'xai']) {
    eq(typeof config.lookedUp[v], 'string', `${v} records the date its model id was looked up`);
    eq(Array.isArray(config.fallback[v]), true, `${v} has a fallback order`);
    eq(config.fallback[v].includes(v), false, `${v} never falls back to itself`);
  }

  // ── model tier: light for ordinary changes, strong for risky or large ───

  eq(config.lightModels, { openai: 'gpt-6.1-terra' }, 'only OpenAI has a light model');
  eq(config.models.openai, 'gpt-6.1-sol', 'the strong OpenAI model stays Sol');
  eq(typeof config.lightLookedUp.openai, 'string', 'the light model records when its id was looked up');
  {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cmr-tier-'));
    const bad = (patch, re, label) => {
      const p = path.join(tmp, 'c.json');
      fs.writeFileSync(p, JSON.stringify({ ...loadConfig(), ...patch }));
      throws(() => loadConfig(p), re, label);
    };
    bad({ lightModels: { mistral: 'x' } }, /lightModels names unknown vendor mistral/, 'a light model for an unknown vendor is rejected');
    bad({ lightModels: { openai: '' } }, /lightModels\.openai/, 'an empty light model id is rejected');
    bad({ lightLookedUp: {} }, /lightLookedUp\.openai missing/, 'a light model without its looked-up date is rejected');
    bad({ routing: undefined }, /routing/, 'light models without a routing block are rejected');
    bad({ routing: { ...loadConfig().routing, riskyLines: ['('] } }, /routing\.riskyLines/, 'an invalid pattern is rejected at load, not at review time');
    bad({ routing: { ...loadConfig().routing, strongAboveBytes: 0 } }, /routing\.strongAboveBytes/, 'the size threshold must be a positive integer');
    const legacy = path.join(tmp, 'legacy.json');
    const { lightModels, lightLookedUp, routing, ...old } = loadConfig();
    fs.writeFileSync(legacy, JSON.stringify(old));
    eq(loadConfig(legacy).models.openai, 'gpt-6.1-sol', 'a config without lightModels or routing still loads');
  }
  {
    // A diff section plus the paths `git diff -z --name-status` reports for it.
    const file = (p, ...lines) => ({ diff: `diff --git a/${p} b/${p}\n--- a/${p}\n+++ b/${p}\n@@ -1 +1 @@\n${lines.join('\n')}\n`, paths: [p] });
    const join = (...parts) => parts.reduce((a, b) => ({ diff: a.diff + b.diff, paths: [...a.paths, ...b.paths] }), { diff: '', paths: [] });
    const tier = (...parts) => {
      const { diff, paths } = join(...parts);
      return chooseTier(diff, config, paths);
    };
    eq(tier(file('README.md', '+permission notes', '-old')), { tier: 'light', reason: 'docs/tests only' },
      'docs-only change is light even when it mentions a risky word');
    eq(tier(file('src/a.test.ts', '+expect(secret)'), file('docs/x.md', '+y')).tier, 'light', 'tests plus docs is light');
    eq(tier(file('.github/workflows/ci.yml', '+  run: x')), { tier: 'strong', reason: 'risky path: `.github/workflows/ci.yml`' },
      'a workflow change is strong and names the path in a code span');
    eq(tier(file('auth`](https://evil.example)@org/team.ts', '+x')).reason, 'risky path: `auth](https://evil.example)@org/team.ts`',
      'a PR-controlled path cannot break out of its code span into a link or a mention');
    eq(tier(file('src/auth/session.ts', '+x')).tier, 'strong', 'an auth path is strong');
    eq(tier(file('supabase/migrations/001.sql', '+create table t ();')).tier, 'strong', 'a SQL migration is strong');
    eq(tier(file('src/api/plan.ts', '+  const permission = await check()')), { tier: 'strong', reason: 'risky change in `a/src/api/plan.ts b/src/api/plan.ts`' },
      'a risky changed line in an ordinary file is strong, and the reason names the file, not the line');
    eq(tier(file('src/api/plan.ts', ' const permission = 1', '+const width = 2')),
      { tier: 'light', reason: 'no risky paths or lines' }, 'a risky word only in an unchanged context line does not count');
    eq(tier(file('src/ui/board.tsx', '+gap: 1rem;')), { tier: 'light', reason: 'no risky paths or lines' }, 'ordinary code is light');
    const big = file('src/ui/board.tsx', `+${'x'.repeat(config.routing.strongAboveBytes)}`);
    eq(tier(big), { tier: 'strong', reason: `diff over ${config.routing.strongAboveBytes} bytes` }, 'a large ordinary diff is strong');
    eq(tier(), { tier: 'light', reason: 'no risky paths or lines' }, 'an empty diff is light');
    eq(tier(file('src/a.ts', '+++secretCount;')).tier, 'strong', 'an added line starting with ++ is a changed line, not a file header');
    const { lightModels, ...noLight } = config;
    eq(chooseTier(file('src/auth.ts', '+x').diff, noLight, ['src/auth.ts']), { tier: 'strong', reason: '' },
      'without lightModels every review uses models[vendor] and says nothing about tiers');

    // Git quotes a header path with non-ASCII, quotes or backslashes; the path list never is.
    const quoted = (name, path, ...lines) => ({
      diff: `diff --git "a/${name}" "b/${name}"\n--- "a/${name}"\n+++ "b/${name}"\n@@ -1 +1 @@\n${lines.join('\n')}\n`, paths: [path],
    });
    eq(tier(quoted('src/auth/s\\303\\251.ts', 'src/auth/sé.ts', '+x')), { tier: 'strong', reason: 'risky path: `src/auth/sé.ts`' },
      'a quoted header does not hide a risky path: paths come from name-status');
    eq(tier(quoted('src/\\303\\274.ts', 'src/ü.ts', '+const password = x')), { tier: 'strong', reason: 'risky change in `"a/src/\\303\\274.ts" "b/src/\\303\\274.ts"`' },
      "a quoted header's changed lines are attributed to that file");
    eq(tier(file('src/ok.ts', '+y'), quoted('src/password\\303\\274.ts', 'src/passwordü.ts', '+z')).tier, 'light',
      "a quoted header's own --- and +++ lines are not mistaken for changed lines");
    // A pure rename has no hunk; the old path is in the list and must count.
    const rename = (from, to, ...lines) => ({
      diff: `diff --git a/${from} b/${to}\nsimilarity index 100%\nrename from ${from}\nrename to ${to}\n${lines.length ? `@@ -1 +1 @@\n${lines.join('\n')}\n` : ''}`,
      paths: [from, to],
    });
    eq(tier(rename('src/auth/session.ts', 'src/session.ts')), { tier: 'strong', reason: 'risky path: `src/auth/session.ts`' },
      'renaming a file out of a risky path is strong');
    eq(tier(rename('src/notes.ts', 'docs/notes.md', '+const password = x')).tier, 'strong',
      'renaming code into docs/ is not docs-only, so a risky line still counts');
    eq(parseNameStatus('M\0.github/workflows/my ci.yml\0R100\0src/auth/s.ts\0src/s.ts\0C75\0a.ts\0b.ts\0D\0gone.ts\0'),
      ['.github/workflows/my ci.yml', 'src/auth/s.ts', 'src/s.ts', 'a.ts', 'b.ts', 'gone.ts'],
      'name-status -z: both names for renames and copies, spaces kept, nothing quoted');
    eq(parseNameStatus(''), [], 'name-status -z: no changes, no paths');
    eq(modelFor('openai', 'light', config), 'gpt-6.1-terra', 'light tier, vendor with a light model');
    eq(modelFor('xai', 'light', config), config.models.xai, 'light tier, vendor without one: its only model');
    eq(modelFor('openai', 'strong', config), 'gpt-6.1-sol', 'strong tier: the strong model');
  }

  // ── vendor detection from trailers ──────────────────────────────────────

  eq(detectAuthorVendors(CLAUDE, config), { authors: ['human', 'anthropic'], ai: ['anthropic'] },
    'Claude-only: the human committer plus the Anthropic trailer');
  eq(detectAuthorVendors(CLAUDE + CLAUDE_OLD, config).ai, ['anthropic'],
    'two Claude commits with different display names are still one vendor');
  eq(detectAuthorVendors(CODEX, config).ai, ['openai'], 'Codex-only');
  eq(detectAuthorVendors(CODEX_UPPER, config).ai, ['openai'], 'domain match is case-insensitive');
  eq(detectAuthorVendors(CLAUDE + CODEX, config).ai, ['anthropic', 'openai'], 'mixed: both vendors, in first-seen order');
  eq(detectAuthorVendors(HUMAN, config), { authors: ['human'], ai: [] }, 'human-only, empty trailer line');
  eq(detectAuthorVendors(HUMAN_NO_TRAILER, config), { authors: ['human'], ai: [] }, 'human-only, no trailer line at all');
  eq(detectAuthorVendors('', config), { authors: [], ai: [] }, 'no commits at all');
  eq(detectAuthorVendors('someone@anthropic.com\n', config).ai, ['anthropic'],
    'an author email on a vendor domain counts too, not only trailers');
  eq(detectAuthorVendors('x@notanthropic.com\n', config).ai, [],
    'a domain that merely ends with the vendor string is not the vendor');
  eq(detectAuthorVendors('x@sub.anthropic.com\n', config).ai, ['anthropic'], 'a subdomain of the vendor domain is');

  // ── reviewer selection and fallback order ───────────────────────────────

  eq(chooseReviewer(['anthropic'], config), { primary: 'openai', order: ['openai', 'xai'], selfReview: false },
    'Anthropic-authored: OpenAI reviews, xAI is the fallback, Anthropic is never asked');
  eq(chooseReviewer(['openai'], config), { primary: 'anthropic', order: ['anthropic', 'xai'], selfReview: false },
    'OpenAI-authored: Anthropic reviews, xAI is the fallback, OpenAI is never asked');
  eq(chooseReviewer(['anthropic', 'openai'], config), { primary: 'xai', order: ['xai'], selfReview: false },
    'mixed: xAI reviews and there is NO fallback, both other vendors wrote the code');
  eq(chooseReviewer([], config), { primary: 'xai', order: ['xai', 'openai', 'anthropic'], selfReview: false },
    'human-only: xAI reviews, both others can stand in');
  for (const ai of [['anthropic'], ['openai'], ['anthropic', 'openai'], []]) {
    const { order } = chooseReviewer(ai, config);
    eq(order.some((v) => ai.includes(v)), false, `no author vendor ever appears in the order for ${JSON.stringify(ai)}`);
    eq(new Set(order).size, order.length, 'the order has no duplicates');
  }
  throws(() => chooseReviewer(['anthropic'], { ...config, fallback: { ...config.fallback, openai: ['openai'] } }),
    /fallback/i, 'a config whose fallback names the reviewer itself is rejected, not silently deduped away');

  // Only vendors with a key set are asked. An independent vendor is preferred;
  // the authoring vendor reviews only when no other vendor has a key.
  eq(chooseReviewer(['anthropic'], config, ['anthropic', 'xai']), { primary: 'xai', order: ['xai'], selfReview: false },
    'two keys: the non-author key reviews, the author is not a fallback');
  eq(chooseReviewer(['anthropic'], config, ['anthropic']), { primary: 'anthropic', order: ['anthropic'], selfReview: true },
    'one key, held by the author: same-vendor review');
  eq(chooseReviewer(['anthropic', 'openai'], config, ['anthropic', 'openai']), { primary: null, order: [], selfReview: false },
    'two keys, both claimed as authors: no reviewer (self-review needs exactly one key)');
  eq(chooseReviewer(['anthropic', 'xai'], config, ['anthropic', 'xai']), { primary: null, order: [], selfReview: false },
    'trailers claiming every configured vendor cannot turn a failure into a same-vendor review');
  eq(chooseReviewer([], config, ['openai']), { primary: 'openai', order: ['openai'], selfReview: false },
    'human-only, one key: that vendor reviews and it is not a self-review');
  eq(chooseReviewer(['anthropic'], config, []), { primary: null, order: [], selfReview: false },
    'no keys: nobody to ask');
  eq(availableVendors({ ANTHROPIC_API_KEY: 'x', OPENAI_API_KEY: '', XAI_API_KEY: 'y' }), ['anthropic', 'xai'],
    'an empty key env var is not a key');
  eq(availableVendors({}), [], 'no key env vars: no vendors');
  eq(/no review API key is set \(ANTHROPIC_API_KEY, OPENAI_API_KEY, XAI_API_KEY\)/.test(noReviewerReason([])), true,
    'no reviewer, no keys: names the three key env vars');
  eq(/every vendor with a key \(anthropic, xai\) is an author of this change/.test(noReviewerReason(['anthropic', 'xai'])), true,
    'no reviewer, keys present: says every keyed vendor is an author');
  {
    const out = noReviewerOutcome({ available: ['anthropic', 'openai'], labels: [OVERRIDE_LABEL], event: 'synchronize', actor: 'maint' });
    eq([out.verdict.pass, out.verdict.overridden, /every vendor with a key/.test(out.note)], [true, true, true],
      'no reviewer + override label: passes on a later push too, not only on the labeled event');
    throws(() => noReviewerOutcome({ available: ['anthropic', 'openai'], labels: [], event: 'synchronize', actor: 'x' }),
      /every vendor with a key \(anthropic, openai\)/, 'no reviewer, no label: fails with the reason');
    throws(() => noReviewerOutcome({ available: [], labels: [], event: 'opened', actor: 'x' }),
      /no review API key is set/, 'no key, no label: fails naming the key env vars');
    eq(noReviewerOutcome({ available: [], labels: [], event: 'opened', actor: 'x', advisory: true }).verdict.pass, true,
      'no reviewer in advisory mode: reported, not blocking');
  }
  try {
    await review([], config, { system: '', user: '' });
    fail.push('review with no vendors\n      expected a rejection, got none');
  } catch (err) {
    eq(/no review API key is set \(ANTHROPIC_API_KEY, OPENAI_API_KEY, XAI_API_KEY\)/.test(err.message), true,
      'review with no vendors fails and names the three key env vars');
  }

  // ── diff cap ────────────────────────────────────────────────────────────

  eq(DIFF_TOO_LARGE, 'PR too large for review, split it or add review-override', 'the refusal message is exact');
  eq(checkDiffSize('x'.repeat(config.diffCapBytes), config), { ok: true, bytes: config.diffCapBytes },
    'exactly at the cap is allowed');
  eq(checkDiffSize('x'.repeat(config.diffCapBytes + 1), config), { ok: false, bytes: config.diffCapBytes + 1, error: DIFF_TOO_LARGE },
    'one byte over the cap is refused with the exact message');
  eq(checkDiffSize('é'.repeat(config.diffCapBytes), config).ok, false,
    'the cap is measured in bytes, not characters');
  eq(checkDiffSize('', config), { ok: true, bytes: 0 }, 'an empty diff is under the cap');

  // Long lines (minified files): unchanged text is cropped, changed text never is.
  {
    const head = 'diff --git a/s.html b/s.html\n--- a/s.html\n+++ b/s.html\n@@ -1,2 +1,2 @@\n';
    const pad = (n, c) => c.repeat(n);
    const before = `${pad(50000, 'a')}<form name="contact-us">${pad(50000, 'b')}`;
    const after = `${pad(50000, 'a')}<form name="contact_us">${pad(50000, 'b')}`;
    const out = cropLongLines(`${head} ${pad(9000, 'c')}\n-${before}\n+${after}\n`);
    eq(!!(Buffer.byteLength(out) < 2000), true, `a one-word edit on a 100 KB line shrinks to a few hundred bytes (got ${Buffer.byteLength(out)})`);
    eq(!!(out.includes('contact-us') && out.includes('contact_us')), true, 'both sides of the change survive the crop');
    eq(!!(/-\[\d+ unchanged chars cropped\]/.test(out.split('\n')[5])), true, 'the removed line marks what it cropped');
    eq(!!(out.startsWith(head)), true, 'file and hunk headers pass through untouched');
    eq(!!(out.split('\n')[4].length < 300), true, 'a long context line is cropped');

    const added = `+${pad(5000, 'z')}\n`;
    eq(cropLongLines(`${head}${added}`), `${head}${added}`, 'a wholly new long line is kept in full: changed text is never hidden');
    const removedOnly = `-${pad(5000, 'z')}\n`;
    eq(cropLongLines(`${head}${removedOnly}`), `${head}${removedOnly}`, 'a long removed line with no partner is kept in full');
    const mixed = cropLongLines(`${head}-x\n-${before}\n+y\n+${after}\n`);
    eq(!!(Buffer.byteLength(mixed) < 2000), true, 'a short line ahead of the long one in a run does not shift the pairing');
    const short = `${head}-a\n+b\n c\n`;
    eq(cropLongLines(short), short, 'ordinary diffs are unchanged');
    const rewritten = `${head}-${pad(5000, 'p')}\n+${pad(5000, 'q')}\n`;
    eq(cropLongLines(rewritten), rewritten, 'a long line rewritten end to end is kept in full, so the cap still sees it');
  }

  // A real git diff of a one-line page with no trailing newline: git puts
  // "\ No newline at end of file" between the removed and added line.
  for (const [label, tail] of [['no trailing newline', ''], ['trailing newline', '\n']]) {
    const { execFileSync } = require('child_process');
    const fs = require('fs');
    const os = require('os');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cmr-crop-'));
    const g = (...a) => execFileSync('git', a, { cwd: dir, encoding: 'utf8', maxBuffer: 1 << 26 });
    const page = (name) => `${'a'.repeat(50000)}<form name="${name}">${'b'.repeat(50000)}${tail}`;
    g('init', '-q', '-b', 'base');
    fs.writeFileSync(path.join(dir, 'index.html'), page('contact-us'));
    g('add', '.');
    g('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'base');
    fs.writeFileSync(path.join(dir, 'index.html'), page('contact_us'));
    const raw = g('diff');
    const out = cropLongLines(raw);
    eq(!!(Buffer.byteLength(out) < 2000), true, `real git diff, ${label}: cropped to a few hundred bytes (got ${Buffer.byteLength(out)})`);
    eq(!!(out.includes('contact-us') && out.includes('contact_us')), true, `real git diff, ${label}: both sides of the change survive`);
    eq(out.split('\n').filter((l) => l.startsWith('\\')).length, raw.split('\n').filter((l) => l.startsWith('\\')).length,
      `real git diff, ${label}: no-newline markers are kept`);
    fs.rmSync(dir, { recursive: true, force: true });
  }


  // ── verdict ─────────────────────────────────────────────────────────────

  const f = (severity) => ({ severity, file: 'a.ts', line: 1, claim: 'c', evidence: 'e', fix: 'f' });
  eq(evaluateVerdict({ findings: [f('critical')], labels: [], event: 'synchronize', actor: 'andy' }),
    { pass: false, blocking: 1, overridden: false, skipModel: false, reason: '1 blocking finding (critical/high)', advisory: false },
    'a critical finding without the label fails');
  eq(evaluateVerdict({ findings: [f('high'), f('high')], labels: [], event: 'synchronize', actor: 'andy' }).pass, false,
    'a high finding without the label fails');
  eq(evaluateVerdict({ findings: [f('high'), f('high')], labels: [], event: 'synchronize', actor: 'andy' }).blocking, 2,
    'every blocking finding is counted');
  eq(evaluateVerdict({ findings: [f('medium'), f('low')], labels: [], event: 'synchronize', actor: 'andy' }),
    { pass: true, blocking: 0, overridden: false, skipModel: false, reason: 'no critical or high findings', advisory: false },
    'medium and low never block');
  eq(evaluateVerdict({ findings: [], labels: [], event: 'opened', actor: 'andy' }).pass, true, 'no findings passes');
  eq(evaluateVerdict({ findings: [f('critical')], labels: [OVERRIDE_LABEL], event: 'synchronize', actor: 'andy' }),
    { pass: true, blocking: 1, overridden: true, skipModel: false, reason: 'overridden by @andy', advisory: false },
    'the label turns a red verdict green and records who; the review still ran on synchronize');
  eq(evaluateVerdict({ findings: null, labels: [OVERRIDE_LABEL], event: 'labeled', actor: 'derik' }),
    { pass: true, blocking: 0, overridden: true, skipModel: true, reason: 'overridden by @derik', advisory: false },
    'on the labeled event with the label present the model is not called at all');
  eq(evaluateVerdict({ findings: [f('high')], labels: ['bug'], event: 'labeled', actor: 'derik' }),
    { pass: false, blocking: 1, overridden: false, skipModel: false, reason: '1 blocking finding (critical/high)', advisory: false },
    'a labeled event for some other label still runs the review and can still fail');
  throws(() => evaluateVerdict({ findings: null, labels: ['bug'], event: 'labeled', actor: 'derik' }),
    /no findings/i, 'and without findings that labeled event is an error, not a skip');
  eq(evaluateVerdict({ findings: [f('high')], labels: ['Review-Override'], event: 'synchronize', actor: 'a' }).overridden, true,
    'the label match folds case (GitHub label names are case-insensitive)');
  eq(hasOverride(['bug', 'REVIEW-OVERRIDE']), true, 'hasOverride folds case');
  eq(hasOverride(['review-override-later']), false, 'hasOverride does not prefix-match');
  eq(hasOverride([]), false, 'hasOverride on no labels');
  eq(hasOverride(undefined), false, 'hasOverride on a missing label set');

  // ── labels from the event ───────────────────────────────────────────────

  eq(parseLabels(''), [], 'unset PR_LABELS is no labels');
  eq(parseLabels(undefined), [], 'missing PR_LABELS is no labels');
  eq(parseLabels('["bug","review-override"]'), ['bug', 'review-override'], 'toJSON(labels.*.name) is a string array');
  eq(parseLabels('[{"name":"bug"},{"id":1}]'), ['bug'], 'label objects are accepted, ones without a name are dropped');
  throws(() => parseLabels('{"name":"bug"}'), /array/i, 'a non-array is an error');
  throws(() => parseLabels('not json'), /JSON/, 'malformed JSON is an error, not an empty label set');
  throws(() => evaluateVerdict({ findings: null, labels: [], event: 'synchronize', actor: 'a' }),
    /no findings/i, 'a missing review without the override is an error, never a clean pass');
  throws(() => evaluateVerdict({ findings: [{ severity: 'severe' }], labels: [], event: 'synchronize', actor: 'a' }),
    /severity/i, 'an unknown severity is an error, not silently non-blocking');

  // ── sticky comment ──────────────────────────────────────────────────────

  eq(STICKY_MARKER, '<!-- cross-model-review -->', 'the marker is exact');
  const comments = [
    { id: 1, body: 'looks good' },
    { id: 2, body: '<!-- cross-model-review-v2 --> not ours' },
    { id: 3, body: `${STICKY_MARKER}\n## Cross-model review` },
    { id: 4, body: `${STICKY_MARKER}\nolder duplicate` },
  ];
  eq(findStickyComment(comments), { id: 3, body: `${STICKY_MARKER}\n## Cross-model review` },
    'the first comment carrying the marker is the sticky one');
  eq(findStickyComment([comments[0], comments[1]]), null, 'a marker with a suffix does not match; no comment means create');
  eq(findStickyComment([{ id: 9, body: `intro text ${STICKY_MARKER} tail` }]).id, 9, 'the marker may sit anywhere in the body');
  eq(findStickyComment([{ id: 9 }]), null, 'a comment with no body is skipped, not thrown on');
  eq(renderComment({
    reviewer: { vendor: 'openai', model: 'gpt-6-astra' }, authors: ['human', 'anthropic'],
    findings: [f('high')], wouldDoDifferently: 'nothing', verdict: { pass: false, blocking: 1, overridden: false, reason: 'r' },
  }).startsWith(STICKY_MARKER), true, 'the rendered comment begins with the marker so re-runs find it');
  {
    const body = renderComment({
      reviewer: { vendor: 'openai', model: 'gpt-6-astra' }, authors: ['human', 'anthropic'],
      findings: [f('low'), f('critical'), f('medium'), f('high')], wouldDoDifferently: 'use fewer files',
      verdict: { pass: false, blocking: 2, overridden: false, reason: 'r' },
    });
    const idx = ['critical', 'high', 'medium', 'low'].map((s) => body.indexOf(`### ${s}`));
    eq(idx.every((i) => i >= 0), true, 'each severity present gets its own heading');
    eq(idx.slice(1).every((i, k) => i > idx[k]), true, 'findings are grouped by severity, most severe first');
    eq(body.includes('gpt-6-astra') && body.includes('openai'), true, 'reviewer vendor and model are named');
    eq(body.includes('human, anthropic'), true, 'author vendors are named');
    eq(body.includes('use fewer files'), true, 'the would-do-differently note is included');
  }

  {
    const many = Array.from({ length: 400 }, (_, i) => ({
      severity: i % 4 === 0 ? 'high' : 'low', file: `f${i}.ts`, line: i, claim: `claim ${i}`,
      evidence: 'e'.repeat(400), fix: `fix ${i}`,
    }));
    const body = renderComment({
      reviewer: { vendor: 'xai', model: 'grok-4.6' }, authors: ['human'], findings: many,
      wouldDoDifferently: 'WDD-NOTE', verdict: { pass: false, blocking: 100, overridden: false, reason: 'r' },
    });
    eq(body.length <= COMMENT_LIMIT, true, 'an oversized comment is cut under the GitHub limit');
    eq((body.match(/```/g) || []).length % 2, 0, 'truncation never leaves an open code fence');
    eq(/\(truncated: \d+ of 400 findings shown; the full review JSON is in the workflow log\)/.test(body), true,
      'the truncation note says how many findings were dropped and where the rest are');
    const shown = Number(body.match(/truncated: (\d+) of 400/)[1]);
    eq(shown > 0 && shown < 400, true, 'some findings are shown, not all');
    eq((body.match(/^- \*\*f\d+\.ts(:\d+)?\*\*/gm) || []).length, shown, 'exactly the counted findings are rendered');
    eq(body.includes('### high') && body.indexOf('### high') < (body.indexOf('### low') === -1 ? Infinity : body.indexOf('### low')), true,
      'high findings survive truncation ahead of low ones');
    eq(body.includes('WDD-NOTE'), true, 'the would-do-differently note survives truncation');
  }

  // ── prompt and schema ───────────────────────────────────────────────────

  eq(REVIEW_SCHEMA.additionalProperties, false, 'top level forbids extra keys');
  eq(REVIEW_SCHEMA.required, ['findings', 'would_do_differently'], 'top level requires everything');
  const finding = REVIEW_SCHEMA.properties.findings.items;
  eq(finding.additionalProperties, false, 'finding forbids extra keys');
  eq(finding.required, ['severity', 'file', 'line', 'claim', 'evidence', 'fix'], 'finding requires everything');
  eq(finding.properties.severity.enum, ['critical', 'high', 'medium', 'low'], 'severity is a closed enum');
  eq(finding.properties.line.type, 'integer', 'line is an integer (0 when unknown)');

  {
    const p = buildPrompt({ rules: 'RULES-HERE', title: 'T', body: 'B', diff: 'DIFF-HERE' });
    eq(typeof p.system === 'string' && p.system.length > 0, true, 'a system prompt is produced');
    eq(p.system.includes('RULES-HERE'), true, 'the project rules ride in the system prompt');
    eq(p.user.includes('DIFF-HERE') && p.user.includes('T') && p.user.includes('B'), true,
      'the diff, title and body ride in the user message, never the system prompt');
    eq(p.system.includes('DIFF-HERE'), false, 'the diff is not in the system prompt');
    eq((p.system + p.user).includes(String.fromCharCode(0x2014)), false, 'no em dashes in the prompt');
  }

  {
    const fake = (files) => (f) => (f in files ? files[f] : null);
    eq(projectRules(fake({ 'CLAUDE.md': '# rules\nbe nice\n', 'AGENTS.md': 'A' })), { file: 'CLAUDE.md', text: '# rules\nbe nice\n' }, 'projectRules: real CLAUDE.md wins');
    eq(projectRules(fake({ 'CLAUDE.md': '@AGENTS.md\n', 'AGENTS.md': 'A' })), { file: 'AGENTS.md', text: 'A' }, 'projectRules: import-only CLAUDE.md falls back to AGENTS.md');
    eq(projectRules(fake({ 'CLAUDE.md': '\n  @AGENTS.md  \n\n', 'AGENTS.md': 'A' })).file, 'AGENTS.md', 'projectRules: blank lines and whitespace around the import are ignored');
    eq(projectRules(fake({ 'AGENTS.md': 'A' })), { file: 'AGENTS.md', text: 'A' }, 'projectRules: missing CLAUDE.md falls back to AGENTS.md');
    eq(projectRules(fake({})), { file: '(none)', text: '' }, 'projectRules: both missing gives (none) and empty text');
    eq(buildPrompt({ rules: '', file: '(none)', title: 'T', body: 'B', diff: 'D' }).system.includes('PROJECT RULES (none found'), true, 'buildPrompt: label for no rules is accurate');
    eq(projectRules(fake({ 'CLAUDE.md': 'top\n@AGENTS.md\nextra\n', 'AGENTS.md': 'A' })), { file: 'CLAUDE.md + AGENTS.md', text: 'top\nA\nextra\n' }, 'projectRules: import plus extras inlines AGENTS.md in place');
    const thisRepo = '@AGENTS.md\n\nClaude-only extras: none. Project notes, standing rules and commands live in AGENTS.md; do not re-copy them here.\n';
    const r1 = projectRules(fake({ 'CLAUDE.md': thisRepo, 'AGENTS.md': '# forge-ci rules\n' }));
    eq(r1.file === 'CLAUDE.md + AGENTS.md' && r1.text.startsWith('# forge-ci rules\n') && r1.text.includes('Claude-only extras'), true, 'projectRules: pointer CLAUDE.md with an extras line still carries AGENTS.md');
    eq(projectRules(fake({ 'CLAUDE.md': '@AGENTS.md\nextra\n' })), { file: 'CLAUDE.md', text: '@AGENTS.md\nextra\n' }, 'projectRules: import with AGENTS.md missing keeps CLAUDE.md as is');
    const p = buildPrompt({ rules: 'R', file: 'AGENTS.md', title: 'T', body: 'B', diff: 'D' });
    eq(p.system.includes('PROJECT RULES (from AGENTS.md)'), true, 'buildPrompt: label names the chosen file');
  }

  // ── vendor response extraction ──────────────────────────────────────────

  const good = JSON.stringify({ findings: [], would_do_differently: 'x' });
  eq(extractText('anthropic', { stop_reason: 'end_turn', content: [{ type: 'text', text: good }] }), good, 'Anthropic: text block');
  throws(() => extractText('anthropic', { stop_reason: 'max_tokens', content: [{ type: 'text', text: good }] }), /max_tokens/, 'Anthropic: max_tokens is a vendor failure');
  throws(() => extractText('anthropic', { stop_reason: 'refusal', content: [] }), /refusal/, 'Anthropic: refusal is a vendor failure');
  eq(extractText('openai', { status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: good }] }] }), good, 'OpenAI: output_text');
  throws(() => extractText('openai', { status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' }, output: [] }), /incomplete/, 'OpenAI: incomplete is a vendor failure');
  throws(() => extractText('openai', { status: 'completed', output: [{ type: 'message', content: [{ type: 'refusal', refusal: 'no' }] }] }), /refus/, 'OpenAI: refusal is a vendor failure');
  eq(extractText('xai', { choices: [{ finish_reason: 'stop', message: { content: good } }] }), good, 'xAI: chat completion content');
  throws(() => extractText('xai', { choices: [{ finish_reason: 'length', message: { content: good } }] }), /length/, 'xAI: truncated is a vendor failure');
  throws(() => extractText('xai', { choices: [] }), /no choices/i, 'xAI: empty choices is a vendor failure');

  // ── forge-ci: advisory mode, config path, REPO_ROOT ─────────────────────

  {
    const crit = [{ severity: 'critical', title: 'x' }];
    const v = evaluateVerdict({ findings: crit, labels: [], event: 'opened', actor: 'a', advisory: true });
    eq(v.blocking, 1, 'advisory: critical finding still counted');
    eq(v.pass === true && v.advisory === true, true, 'advisory: verdict passes anyway');
    const v2 = evaluateVerdict({ findings: crit, labels: [], event: 'opened', actor: 'a' });
    eq(v2.pass === false && v2.blocking === 1 && v2.advisory === false, true, 'required: critical finding fails');
    const v3 = evaluateVerdict({ findings: crit, labels: ['review-override'], event: 'synchronize', actor: 'a' });
    eq(v3.pass === true && v3.overridden === true, true, 'required: override still passes');
    const c = renderComment({ reviewer: 'openai', authors: ['anthropic'], findings: crit, wouldDoDifferently: '', verdict: v, note: '' });
    eq(c.includes('Advisory mode: this review does not block the merge.'), true, 'advisory: comment says so');
    const c2 = renderComment({ reviewer: 'openai', authors: ['anthropic'], findings: crit, wouldDoDifferently: '', verdict: v2, note: '' });
    eq(c2.includes('Advisory mode'), false, 'required: comment has no advisory line');
    const cfgPath = path.join(os.tmpdir(), 'cmr-cfg.json');
    fs.writeFileSync(cfgPath, JSON.stringify({ ...loadConfig(), diffCapBytes: 7 }));
    eq(loadConfig(cfgPath).diffCapBytes, 7, '--config: loadConfig reads the given path');
    const args = parseArgs(['--advisory', '--config', cfgPath, '--base', 'origin/main']);
    eq(args.advisory === true && args.config === cfgPath && args.base === 'origin/main', true, 'parseArgs: advisory + config + base');
  }
  {
    // Git must run against the consumer (REPO_ROOT), not against forge-ci's own tree.
    const consumer = fs.mkdtempSync(path.join(os.tmpdir(), 'cmr-consumer-'));
    spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: consumer });
    fs.writeFileSync(path.join(consumer, 'CLAUDE.md'), '# rules\n');
    spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'add', '.'], { cwd: consumer });
    spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'init'], { cwd: consumer });
    const r = spawnSync(process.execPath, [SCRIPT, '--dry-run', '--base', 'HEAD'], {
      cwd: os.tmpdir(), env: { ...process.env, REPO_ROOT: consumer }, encoding: 'utf8',
    });
    eq(r.status === 0 && r.stdout.includes('base:            HEAD'), true, 'REPO_ROOT: dry-run runs git in the consumer');
  }

  {
    const consumer = fs.mkdtempSync(path.join(os.tmpdir(), 'cmr-agents-'));
    spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: consumer });
    fs.writeFileSync(path.join(consumer, 'CLAUDE.md'), '@AGENTS.md\n');
    fs.writeFileSync(path.join(consumer, 'AGENTS.md'), '# real rules\n');
    spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'add', '.'], { cwd: consumer });
    spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'init'], { cwd: consumer });
    const r = spawnSync(process.execPath, [SCRIPT, '--dry-run', '--base', 'HEAD'], {
      cwd: os.tmpdir(), env: { ...process.env, REPO_ROOT: consumer }, encoding: 'utf8',
    });
    eq(r.status === 0 && r.stdout.includes('rules from:      AGENTS.md'), true, 'dry-run: import-only CLAUDE.md reports rules from AGENTS.md');
  }

  {
    const consumer = fs.mkdtempSync(path.join(os.tmpdir(), 'cmr-none-'));
    spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: consumer });
    fs.writeFileSync(path.join(consumer, 'README.md'), 'x\n');
    spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'add', '.'], { cwd: consumer });
    spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'init'], { cwd: consumer });
    const r = spawnSync(process.execPath, [SCRIPT, '--dry-run', '--base', 'HEAD'], {
      cwd: os.tmpdir(), env: { ...process.env, REPO_ROOT: consumer }, encoding: 'utf8',
    });
    eq(r.status === 0 && r.stdout.includes('rules from:      (none)'), true, 'dry-run: neither file at base gives (none), no throw');
    const bad = spawnSync(process.execPath, [SCRIPT, '--dry-run', '--base', 'no-such-ref'], {
      cwd: os.tmpdir(), env: { ...process.env, REPO_ROOT: consumer }, encoding: 'utf8',
    });
    eq(bad.status !== 0, true, 'dry-run: a bad base ref still fails');
  }

  {
    // Rules come from the base commit, never from the PR head or the working tree.
    const consumer = fs.mkdtempSync(path.join(os.tmpdir(), 'cmr-prov-'));
    const g = (...a) => spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...a], { cwd: consumer });
    g('init', '-q', '-b', 'main');
    fs.writeFileSync(path.join(consumer, 'AGENTS.md'), 'B'.repeat(5000));
    g('add', '.'); g('commit', '-qm', 'base');
    fs.writeFileSync(path.join(consumer, 'AGENTS.md'), 'head\n');
    fs.writeFileSync(path.join(consumer, 'CLAUDE.md'), '# head-only rules\n');
    g('add', '.'); g('commit', '-qm', 'pr');
    fs.writeFileSync(path.join(consumer, 'AGENTS.md'), 'dirty\n');
    const r = spawnSync(process.execPath, [SCRIPT, '--dry-run', '--base', 'HEAD~1'], {
      cwd: os.tmpdir(), env: { ...process.env, REPO_ROOT: consumer }, encoding: 'utf8',
    });
    const sys = Number((r.stdout.match(/system (\d+) chars/) || [])[1]);
    eq(r.status === 0 && r.stdout.includes('rules from:      AGENTS.md') && sys > 5000, true, 'dry-run: rules are read from the base commit, not the PR head or the working tree');
  }

  // ── model tier: the call, the comment, the summary, the dry run ─────────

  {
    const saved = { fetch: globalThis.fetch, openai: process.env.OPENAI_API_KEY, xai: process.env.XAI_API_KEY };
    const reviewJson = JSON.stringify({ findings: [], would_do_differently: '' });
    let sent = [];
    let openaiUp = false;
    globalThis.fetch = async (url, init) => {
      sent.push(JSON.parse(init.body).model);
      if (url.includes('openai')) {
        if (!openaiUp) return { ok: false, status: 503, text: async () => 'down' };
        return { ok: true, status: 200, text: async () => JSON.stringify({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: reviewJson }] }] }) };
      }
      return { ok: true, status: 200, text: async () => JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: reviewJson } }] }) };
    };
    process.env.OPENAI_API_KEY = 'test-key';
    process.env.XAI_API_KEY = 'test-key';
    try {
      const light = await review(['openai', 'xai'], config, { system: 's', user: 'u' }, ['openai', 'xai'], 'light');
      eq(sent, ['gpt-6.1-terra', config.models.xai], 'light review: OpenAI is asked with Terra; its fallback keeps the tier with its only model');
      eq([light.vendor, light.model], ['xai', config.models.xai], 'the model that answered is the one reported');
      sent = [];
      openaiUp = true;
      const strong = await review(['openai'], config, { system: 's', user: 'u' }, ['openai'], 'strong');
      eq([sent, strong.model], [['gpt-6.1-sol'], 'gpt-6.1-sol'], 'strong review: OpenAI is asked with Sol');
    } finally {
      globalThis.fetch = saved.fetch;
      for (const [k, v] of [['OPENAI_API_KEY', saved.openai], ['XAI_API_KEY', saved.xai]]) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  }
  {
    const verdict = { pass: true, blocking: 0, overridden: false, reason: 'no critical or high findings' };
    const tiered = { vendor: 'openai', model: 'gpt-6.1-terra', tier: 'light', tierReason: 'docs/tests only' };
    const c = renderComment({ reviewer: tiered, authors: ['anthropic'], findings: [], wouldDoDifferently: '', verdict, note: '' });
    eq(c.includes('**Reviewer:** openai (gpt-6.1-terra); light tier: docs/tests only'), true, 'the comment names the tier and why');
    const plain = renderComment({ reviewer: { vendor: 'openai', model: 'gpt-6.1-sol' }, authors: ['anthropic'], findings: [], wouldDoDifferently: '', verdict, note: '' });
    eq(plain.includes('**Reviewer:** openai (gpt-6.1-sol)') && !plain.includes('tier'), true, 'no tier: the reviewer line is unchanged');
    const s = renderSummary({ verdict, authors: ['anthropic'], reviewerUsed: tiered, note: '' });
    eq(s.includes('Reviewer: openai (gpt-6.1-terra); light tier: docs/tests only.'), true, 'the step summary names the tier and why');
  }
  {
    const consumer = fs.mkdtempSync(path.join(os.tmpdir(), 'cmr-tier-dry-'));
    const g = (...a) => spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...a], { cwd: consumer });
    g('init', '-q', '-b', 'main');
    fs.writeFileSync(path.join(consumer, 'README.md'), 'x\n');
    g('add', '.');
    g('commit', '-qm', 'init');
    fs.writeFileSync(path.join(consumer, 'README.md'), 'y\n');
    g('commit', '-qam', 'docs');
    const run = () => spawnSync(process.execPath, [SCRIPT, '--dry-run', '--base', 'HEAD~1'], {
      cwd: os.tmpdir(), env: { ...process.env, REPO_ROOT: consumer, OPENAI_API_KEY: '', XAI_API_KEY: 'k', ANTHROPIC_API_KEY: '' }, encoding: 'utf8',
    });
    let r = run();
    eq(r.stdout.includes('model tier:      light (docs/tests only)'), true, 'dry-run: a docs-only change prints the light tier and why');
    fs.mkdirSync(path.join(consumer, '.github', 'workflows'), { recursive: true });
    fs.writeFileSync(path.join(consumer, '.github', 'workflows', 'ci.yml'), 'on: push\n');
    g('add', '.');
    g('commit', '-qm', 'ci');
    r = spawnSync(process.execPath, [SCRIPT, '--dry-run', '--base', 'HEAD~2'], {
      cwd: os.tmpdir(), env: { ...process.env, REPO_ROOT: consumer, OPENAI_API_KEY: '', XAI_API_KEY: 'k', ANTHROPIC_API_KEY: '' }, encoding: 'utf8',
    });
    eq(r.stdout.includes('model tier:      strong (risky path: `.github/workflows/ci.yml`)'), true, 'dry-run: a workflow change prints the strong tier');
    eq(r.stdout.includes(`reviewer:        xai (${config.models.xai})`), true, 'dry-run: the reviewer line shows the model for the tier');
    fs.mkdirSync(path.join(consumer, 'src', 'auth'), { recursive: true });
    fs.writeFileSync(path.join(consumer, 'src', 'auth', 'session.ts'), 'export const a = 1;\n');
    g('add', '.');
    g('commit', '-qm', 'auth');
    g('mv', 'src/auth/session.ts', 'src/session.ts');
    g('commit', '-qm', 'move');
    r = spawnSync(process.execPath, [SCRIPT, '--dry-run', '--base', 'HEAD~1'], {
      cwd: os.tmpdir(), env: { ...process.env, REPO_ROOT: consumer, OPENAI_API_KEY: '', XAI_API_KEY: 'k', ANTHROPIC_API_KEY: '' }, encoding: 'utf8',
    });
    eq(r.stdout.includes('model tier:      strong (risky path: `src/auth/session.ts`)'), true,
      'dry-run: a real git rename out of a risky path is strong (paths from name-status)');
  }

  // ── forge-ci fix round 1: advisory step summary, crash-path exit code ───

  {
    const blockingVerdict = { pass: true, blocking: 1, overridden: false, skipModel: false, reason: '1 blocking finding (critical/high)', advisory: true };
    const s = renderSummary({ verdict: blockingVerdict, authors: ['anthropic'], reviewerUsed: { vendor: 'openai', model: 'gpt' }, note: '' });
    eq(s.includes('ADVISORY (would FAIL): 1 blocking finding (critical/high)'), true, 'advisory summary: blocking findings read as "would FAIL"');
    eq(s.includes('_Advisory mode: this review does not block the merge._'), true, 'advisory summary: carries the advisory note');
    eq(s.includes('PASS:') || s.includes('FAIL:'), false, 'advisory summary: never claims a bare PASS/FAIL');

    const cleanVerdict = { pass: true, blocking: 0, overridden: false, skipModel: false, reason: 'no critical or high findings', advisory: true };
    const s2 = renderSummary({ verdict: cleanVerdict, authors: [], reviewerUsed: null, note: '' });
    eq(s2.includes('ADVISORY (would PASS): no critical or high findings'), true, 'advisory summary: clean review reads as "would PASS"');

    const requiredVerdict = { pass: false, blocking: 1, overridden: false, skipModel: false, reason: '1 blocking finding (critical/high)', advisory: false };
    const s3 = renderSummary({ verdict: requiredVerdict, authors: [], reviewerUsed: null, note: '' });
    eq(s3.includes('FAIL: 1 blocking finding (critical/high)'), true, 'required summary: unchanged FAIL label');
    eq(s3.includes('Advisory mode'), false, 'required summary: no advisory note');
  }
  {
    // Crash path: main() rejects (bad --base ref means the review never
    // runs); the exit code must honour --advisory even though the run
    // failed outright, and not just for a clean review.
    const consumer = fs.mkdtempSync(path.join(os.tmpdir(), 'cmr-crash-'));
    spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: consumer });
    fs.writeFileSync(path.join(consumer, 'CLAUDE.md'), '# rules\n');
    spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'add', '.'], { cwd: consumer });
    spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'init'], { cwd: consumer });
    const runCrash = (extraArgs) => spawnSync(process.execPath, [SCRIPT, '--base', 'no-such-ref', ...extraArgs], {
      cwd: os.tmpdir(), env: { ...process.env, REPO_ROOT: consumer }, encoding: 'utf8',
    });
    const advisoryRun = runCrash(['--advisory']);
    eq(advisoryRun.status, 0, 'crash path: --advisory forces exit 0 even when the run throws');
    const requiredRun = runCrash([]);
    eq(requiredRun.status, 1, 'crash path: without --advisory a crash still exits 1');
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
