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
    STICKY_AUTHOR,
    UNKNOWN_AUTHOR,
    authorshipVerdict,
    assertReviewerNotAuthor,
    resolveConfig,
    parseAllowlist,
    lastLabeler,
    shouldRemoveOverride,
    overrideHonoured,
    recordedOverrideHead,
    overrideBound,
  } = mod;

  const config = loadConfig(CONFIG);

  // ── config shape ────────────────────────────────────────────────────────

  eq(Object.keys(config.models).sort(), ['anthropic', 'openai', 'xai'], 'one model id per vendor');
  eq(config.models.anthropic, 'claude-opus-5', 'the Anthropic id is the exact string, no date suffix');
  eq(config.diffCapBytes, 150 * 1024, 'the diff cap is 150 KB');
  eq(config.timeouts, { vendorMs: 600000, anthropicMs: 1200000, githubMs: 30000 }, 'vendor and GitHub fetch timeouts live in the config');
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
  const bot = { login: 'github-actions[bot]' };
  const comments = [
    { id: 1, body: 'looks good', user: bot },
    { id: 2, body: '<!-- cross-model-review-v2 --> not ours', user: bot },
    { id: 3, body: `${STICKY_MARKER}\n## Cross-model review`, user: bot },
    { id: 4, body: `${STICKY_MARKER}\nolder duplicate`, user: bot },
  ];
  eq(findStickyComment(comments), { id: 3, body: `${STICKY_MARKER}\n## Cross-model review`, user: bot },
    'the first comment carrying the marker is the sticky one');
  eq(findStickyComment([comments[0], comments[1]]), null, 'a marker with a suffix does not match; no comment means create');
  eq(findStickyComment([{ id: 9, body: `intro text ${STICKY_MARKER} tail`, user: bot }]).id, 9, 'the marker may sit anywhere in the body');
  eq(findStickyComment([{ id: 9, user: bot }]), null, 'a comment with no body is skipped, not thrown on');
  // A4 (P3): only the identity the script posts as may own the sticky comment.
  eq(STICKY_AUTHOR, 'github-actions[bot]', 'the sticky author is the workflow GITHUB_TOKEN identity');
  eq(findStickyComment([{ id: 5, body: `${STICKY_MARKER}\nPASS (forged)`, user: { login: 'mallory' } }, comments[2]]).id, 3,
    'a marker comment from another user is ignored; the bot comment after it is the sticky one');
  eq(findStickyComment([{ id: 5, body: `${STICKY_MARKER}\nPASS (forged)`, user: { login: 'mallory' } }]), null,
    'a marker comment from another user alone means create a fresh one');
  eq(findStickyComment([{ id: 6, body: STICKY_MARKER }]), null, 'a marker comment with no user is ignored');
  eq(findStickyComment([{ id: 7, body: STICKY_MARKER, user: { login: 'github-actions' } }]), null,
    'a user named like the bot without the [bot] suffix is not the bot');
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

  // ── Anthropic streaming ─────────────────────────────────────────────────

  {
    eq([config.maxOutputTokens, config.anthropicMaxOutputTokens], [16000, 64000], 'only Anthropic gets the larger output limit');
    eq([config.timeouts.vendorMs, config.timeouts.anthropicMs], [600000, 1200000], 'only Anthropic gets the longer request timeout');
    const job = Number(fs.readFileSync(path.join(ROOT, '.github/workflows/cross-model-review.yml'), 'utf8').match(/^ {4}timeout-minutes: (\d+)$/m)[1]);
    eq(job * 60000 >= 2 * config.timeouts.vendorMs + config.timeouts.anthropicMs + 5 * 60000, true,
      'the job outlasts the longest vendor chain with five minutes to spare');

    const good = JSON.stringify({ findings: [], would_do_differently: 'caf\u00e9 SECRET-CONTENT' });
    const ev = (type, data = {}) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
    const start = ev('message_start', { message: { content: [], stop_reason: null, usage: { input_tokens: 11, output_tokens: 1 } } });
    const body = ev('content_block_start', { index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } })
      + ev('content_block_delta', { index: 0, delta: { type: 'signature_delta', signature: 'sig' } })
      + ev('content_block_stop', { index: 0 })
      + ev('ping')
      + ev('content_block_start', { index: 1, content_block: { type: 'text', text: '' } })
      + ev('content_block_delta', { index: 1, delta: { type: 'text_delta', text: good.slice(0, 7) } })
      + ev('some_future_event')
      + ev('content_block_delta', { index: 1, delta: { type: 'text_delta', text: good.slice(7) } })
      + ev('content_block_stop', { index: 1 });
    const stop = (reason) => ev('message_delta', { delta: { stop_reason: reason }, usage: { output_tokens: 42, output_tokens_details: { thinking_tokens: 30 } } });
    const end = ev('message_stop');

    const saved = { fetch: globalThis.fetch, key: process.env.ANTHROPIC_API_KEY, log: console.log, error: console.error };
    process.env.ANTHROPIC_API_KEY = 'SECRET-KEY';
    const run = async (sse, { size = Infinity, status = 200, broken = false, cfg = config } = {}) => {
      const out = { logs: [] };
      globalThis.fetch = async (url, init) => {
        out.sent = JSON.parse(init.body);
        const bytes = Buffer.from(sse);
        return {
          ok: status === 200, status, text: async () => sse,
          body: (async function* chunks() {
            for (let i = 0; i < bytes.length; i += size) yield new Uint8Array(bytes.subarray(i, i + size));
            if (broken) throw new TypeError('terminated');
          }()),
        };
      };
      console.log = console.error = (line) => out.logs.push(String(line));
      try {
        out.result = await review(['anthropic'], cfg, { system: 's', user: 'u' }, ['anthropic'], []);
      } catch (err) {
        out.error = err.message;
      } finally {
        console.log = saved.log;
        console.error = saved.error;
      }
      return out;
    };
    try {
      const ok = await run(start + body + stop('end_turn') + end);
      eq([ok.sent.stream, ok.sent.max_tokens, ok.sent.model, Object.keys(ok.sent).sort()],
        [true, 64000, 'claude-opus-5', ['max_tokens', 'messages', 'model', 'output_config', 'stream', 'system']],
        'Anthropic is streamed with its own limit; no new thinking or effort settings');
      eq(ok.result?.review, JSON.parse(good), 'a streamed review is assembled from its text deltas');
      eq(ok.logs, ['anthropic: stop_reason end_turn; usage input_tokens=11 output_tokens=42 thinking_tokens=30'], 'usage and stop reason are logged, nothing else');
      for (const size of [1, 7]) {
        const split = await run((start + body + stop('end_turn') + end).replace(/\n/g, '\r\n'), { size });
        eq(split.result?.review, JSON.parse(good), `chunks of ${size} bytes (split lines, CRLF, UTF-8) assemble the same review`);
      }
      const old = { ...config, anthropicMaxOutputTokens: undefined };
      eq((await run(start + body + stop('end_turn') + end, { cfg: old })).sent.max_tokens, 16000, 'a config without the Anthropic limit keeps maxOutputTokens');

      const bad = [
        ['max_tokens', start + body + stop('max_tokens') + end, /stop_reason max_tokens/],
        ['refusal', start + body + stop('refusal') + end, /stop_reason refusal/],
        ['no stop reason', start + body + end, /stop_reason (null|undefined)/],
        ['truncated before message_stop', start + body + stop('end_turn'), /ended before message_stop/],
        ['truncated mid-block', start + body.slice(0, -90), /ended before message_stop/],
        ['empty stream', '', /ended before message_stop/],
        ['error event', start + body + ev('error', { error: { type: 'overloaded_error', message: 'Overloaded' } }) + end, /overloaded_error: Overloaded/],
        ['error event after end_turn', start + body + stop('end_turn') + ev('error', { error: { type: 'api_error', message: 'x' } }) + end, /api_error/],
        ['malformed event', start + 'event: content_block_delta\ndata: {"text": SECRET-CONTENT\n\n' + end, /malformed/],
        ['delta for a block never started', start + ev('content_block_delta', { index: 3, delta: { type: 'text_delta', text: 'x' } }) + stop('end_turn') + end, /block 3/],
        ['block never closed', start + body.replace(ev('content_block_stop', { index: 1 }), '') + stop('end_turn') + end, /unfinished content block/],
      ];
      for (const [name, sse, re] of bad) {
        const r = await run(sse);
        eq([r.result, re.test(r.error || '')], [undefined, true], `${name}: fails closed (${r.error})`);
        eq(r.logs.some((l) => l.startsWith('anthropic: stop_reason ')), true, `${name}: usage and stop reason are still logged`);
        eq(/SECRET/.test(r.logs.join('\n') + r.error), false, `${name}: no key or content in the log or the error`);
      }
      const cut = await run(start + body, { broken: true });
      eq([cut.result, /request to .* failed: terminated/.test(cut.error || '')], [undefined, true], 'a dropped connection fails closed');
      const http = await run('{"error":{"type":"overloaded_error"}}', { status: 529 });
      eq(/HTTP 529/.test(http.error || ''), true, 'an HTTP error is reported as before');
    } finally {
      globalThis.fetch = saved.fetch;
      if (saved.key === undefined) delete process.env.ANTHROPIC_API_KEY;
      else process.env.ANTHROPIC_API_KEY = saved.key;
    }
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
      const light = await review(['openai', 'xai'], config, { system: 's', user: 'u' }, ['openai', 'xai'], [], false, 'light');
      eq(sent, ['gpt-6.1-terra', config.models.xai], 'light review: OpenAI is asked with Terra; its fallback keeps the tier with its only model');
      eq([light.vendor, light.model], ['xai', config.models.xai], 'the model that answered is the one reported');
      sent = [];
      openaiUp = true;
      const strong = await review(['openai'], config, { system: 's', user: 'u' }, ['openai'], [], false, 'strong');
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

  // ── CMD-016: --fail-closed (P1 unknown author, runtime reviewer guard) ──

  // Golden values: detectAuthorVendors + chooseReviewer output at v1.3.3
  // (048733a) for the same logs. Flag off must keep producing exactly these.
  const GOLDEN = {
    none: ['', { authors: [], ai: [] }, { primary: 'xai', order: ['xai', 'openai', 'anthropic'] }],
    human: [HUMAN, { authors: ['human'], ai: [] }, { primary: 'xai', order: ['xai', 'openai', 'anthropic'] }],
    anthropic: [CLAUDE, { authors: ['human', 'anthropic'], ai: ['anthropic'] }, { primary: 'openai', order: ['openai', 'xai'] }],
    openai: [CODEX, { authors: ['human', 'openai'], ai: ['openai'] }, { primary: 'anthropic', order: ['anthropic', 'xai'] }],
    both: [CLAUDE + '\n' + CODEX, { authors: ['human', 'anthropic', 'openai'], ai: ['anthropic', 'openai'] }, { primary: 'xai', order: ['xai'] }],
    dependabot: ['49699333+dependabot[bot]@users.noreply.github.com\n\n', { authors: ['human'], ai: [] }, { primary: 'xai', order: ['xai', 'openai', 'anthropic'] }],
    xaiTrailer: ['ajbass@gmail.com\nGrok <grok@x.ai>\n', { authors: ['human'], ai: [] }, { primary: 'xai', order: ['xai', 'openai', 'anthropic'] }],
    cursor: ['ajbass@gmail.com\nCursor Agent <cursoragent@cursor.com>\n', { authors: ['human'], ai: [] }, { primary: 'xai', order: ['xai', 'openai', 'anthropic'] }],
  };
  const MODES = [
    { advisory: false, labels: [], event: 'synchronize' },
    { advisory: true, labels: [], event: 'synchronize' },
    { advisory: false, labels: [OVERRIDE_LABEL], event: 'synchronize' },
    { advisory: true, labels: [OVERRIDE_LABEL], event: 'synchronize' },
    { advisory: false, labels: ['bug'], event: 'labeled' },
  ];
  for (const [name, [log, expDetect, expReviewer]] of Object.entries(GOLDEN)) {
    const detected = detectAuthorVendors(log, config);
    eq(detected, expDetect, `golden ${name}: detection equals v1.3.3`);
    const reviewer = chooseReviewer(detected.ai, config);
    eq({ primary: reviewer.primary, order: reviewer.order }, expReviewer, `golden ${name}: reviewer and fallback order equal v1.3.3`);
    eq(reviewer.selfReview, false, `golden ${name}: with every key set it is never a same-vendor review`);
    eq(reviewer.order.some((v) => detected.ai.includes(v)), false, `golden ${name}: no reviewer or fallback is a detected author`);
    for (const v of reviewer.order) assertReviewerNotAuthor(v, detected.ai);
    pass++;
    for (const mode of MODES) {
      const tag = `${name} ${JSON.stringify(mode)}`;
      eq(authorshipVerdict({ ai: detected.ai, config, failClosed: false, actor: 'a', ...mode }), null,
        `flag off, ${tag}: no authorship gate, the run goes on exactly as v1.3.3`);
      const gated = authorshipVerdict({ ai: detected.ai, config, failClosed: true, actor: 'a', ...mode });
      if (detected.ai.length) {
        eq(gated, null, `fail-closed, ${tag}: known AI author, the review runs as before`);
      } else if (hasOverride(mode.labels)) {
        eq(gated && gated.pass === true && gated.overridden === true && gated.skipModel === true, true,
          `fail-closed, ${tag}: unknown author with review-override passes through evaluateVerdict, no model call`);
      } else {
        eq(gated && gated.skipModel === true && gated.wouldFail === true && gated.pass === mode.advisory, true,
          `fail-closed, ${tag}: unknown author is FAIL with no model call (exit 0 only under advisory)`);
        eq(gated.reason.startsWith(`${UNKNOWN_AUTHOR}: `), true, `fail-closed, ${tag}: reason names the unknown author`);
      }
    }
  }
  eq(UNKNOWN_AUTHOR, 'author vendor unknown', 'the unknown-author reason prefix is exact');
  {
    const v = authorshipVerdict({ ai: [], config, failClosed: true, labels: [], event: 'opened', actor: 'a', advisory: true });
    const c = renderComment({ reviewer: null, authors: ['human'], findings: null, wouldDoDifferently: '', verdict: v, note: 'n' });
    eq(c.includes('**Verdict:** ADVISORY (would FAIL): author vendor unknown'), true, 'advisory: the comment says the unknown author would fail');
    const s = renderSummary({ verdict: v, authors: ['human'], reviewerUsed: null, note: '' });
    eq(s.includes('ADVISORY (would FAIL): author vendor unknown'), true, 'advisory: the step summary says it would fail');
    const r = authorshipVerdict({ ai: [], config, failClosed: true, labels: [], event: 'opened', actor: 'a', advisory: false });
    const c2 = renderComment({ reviewer: null, authors: ['human'], findings: null, wouldDoDifferently: '', verdict: r, note: 'n' });
    eq(c2.includes('**Verdict:** FAIL: author vendor unknown'), true, 'required: the comment says FAIL');
    eq(r.reason.includes('anthropic.com') && r.reason.includes('openai.com'), true, 'the reason lists the config author domains');
  }
  throws(() => assertReviewerNotAuthor('openai', ['openai']), /author/i, 'runtime assertion: a reviewer that is a detected author throws');
  throws(() => assertReviewerNotAuthor('xai', ['anthropic', 'xai']), /author/i, 'runtime assertion: holds for any vendor');
  {
    // Forced bad selection reaching the vendor loop: the guard throws before
    // any call (no key is set, so a call would fail differently) and is not
    // swallowed as a vendor failure that falls back to the next vendor.
    let err = null;
    try {
      await review(['anthropic', 'xai'], config, { system: 's', user: 'u' }, ['anthropic', 'xai'], ['anthropic']);
    } catch (e) { err = e; }
    eq(/author/i.test(String(err && err.message)) && !/every eligible reviewer failed/.test(String(err && err.message)), true,
      'runtime assertion: a forced bad order throws from the vendor loop, no fallback');
  }
  {
    // The flagged one-key same-vendor review (1.4.0) passes the assertion: it
    // reaches the vendor call, which fails here only because no key is set.
    const saved = process.env.ANTHROPIC_API_KEY;
    delete process.env.ANTHROPIC_API_KEY;
    let err = null;
    try {
      await review(['anthropic'], config, { system: 's', user: 'u' }, ['anthropic'], ['anthropic'], true);
    } catch (e) { err = e; }
    if (saved !== undefined) process.env.ANTHROPIC_API_KEY = saved;
    eq(/ANTHROPIC_API_KEY is not set/.test(String(err && err.message)) && !/detected author/.test(String(err && err.message)), true,
      'same-vendor review: the not-an-author assertion is skipped, the vendor is called');
  }
  eq(parseArgs(['--base', 'x']).failClosed, false, 'parseArgs: --fail-closed defaults to off');
  eq(parseArgs(['--fail-closed', '--base', 'x']).failClosed, true, 'parseArgs: --fail-closed turns it on');
  {
    // End to end through main(): with every key and GITHUB_TOKEN unset, a
    // run that reaches the vendor loop fails on a missing API key; a run the
    // authorship gate stops first fails only on the comment write.
    const consumer = fs.mkdtempSync(path.join(os.tmpdir(), 'cmr-fc-'));
    spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: consumer });
    fs.writeFileSync(path.join(consumer, 'CLAUDE.md'), '# rules\n');
    spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'add', '.'], { cwd: consumer });
    spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'init'], { cwd: consumer });
    fs.writeFileSync(path.join(consumer, 'a.txt'), 'a\n');
    spawnSync('git', ['-c', 'user.email=human@example.com', '-c', 'user.name=h', 'add', '.'], { cwd: consumer });
    spawnSync('git', ['-c', 'user.email=human@example.com', '-c', 'user.name=h', 'commit', '-qm', 'human change'], { cwd: consumer });
    const env = { ...process.env, REPO_ROOT: consumer, GITHUB_REPOSITORY: 'o/r', PR_NUMBER: '1', EVENT_NAME: 'synchronize' };
    for (const k of ['GITHUB_TOKEN', 'ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'XAI_API_KEY', 'GITHUB_STEP_SUMMARY', 'PR_LABELS']) delete env[k];
    const run = (extra) => spawnSync(process.execPath, [SCRIPT, '--base', 'HEAD~1', ...extra], { cwd: os.tmpdir(), env, encoding: 'utf8' });
    const off = run([]);
    eq(off.status === 1 && /no review API key is set/.test(off.stderr), true, 'flag off, human-only: the review step runs (no key: fails there)');
    const on = run(['--fail-closed']);
    eq(on.status === 1 && /GITHUB_TOKEN is not set/.test(on.stderr) && !/API_KEY is not set|no review API key/.test(on.stderr), true,
      'fail-closed, human-only: no vendor is called, exit 1');
    const dry = spawnSync(process.execPath, [SCRIPT, '--dry-run', '--fail-closed', '--base', 'HEAD~1'], { cwd: os.tmpdir(), env, encoding: 'utf8' });
    eq(dry.status === 0 && dry.stdout.includes('fail-closed:     author vendor unknown'), true, 'dry run reports the fail-closed outcome');
    const dryOff = spawnSync(process.execPath, [SCRIPT, '--dry-run', '--base', 'HEAD~1'], { cwd: os.tmpdir(), env, encoding: 'utf8' });
    eq(dryOff.status === 0 && !dryOff.stdout.includes('fail-closed'), true, 'flag off: dry run output has no fail-closed line');
  }

  // ── S-F14-4: config-path is read from the base branch, not the PR head ──

  {
    const seen = [];
    const showOf = (files) => (spec) => {
      seen.push(spec);
      if (!(spec in files)) throw new Error(`fatal: path not in ${spec}`);
      return files[spec];
    };
    const def = resolveConfig({ configPath: '', base: 'origin/main', show: showOf({}) });
    eq(JSON.stringify(def.config) === JSON.stringify(loadConfig()) && seen.length === 0, true,
      'no config-path: the forge-ci default config, git is not asked (as v1.3.3)');
    const cap7 = JSON.stringify({ ...loadConfig(), diffCapBytes: 7 });
    const onBase = resolveConfig({ configPath: 'cfg.json', base: 'origin/main', show: showOf({ 'origin/main:cfg.json': cap7 }) });
    eq(onBase.config.diffCapBytes, 7, 'config-path on base: the base copy is used');
    eq(seen.includes('origin/main:cfg.json'), true, 'config-path is read as <base>:<path>');
    eq(onBase.source, 'origin/main:cfg.json', 'config source names the base ref and path');
    const missing = resolveConfig({ configPath: 'cfg.json', base: 'origin/main', show: showOf({}) });
    eq(JSON.stringify(missing.config) === JSON.stringify(loadConfig()), true, 'config-path missing on base: falls back to the default config');
    eq(missing.source, 'forge-ci default (cfg.json is not on origin/main)', 'fallback is named in the source');
    throws(() => resolveConfig({ configPath: 'cfg.json', base: 'b', show: showOf({ 'b:cfg.json': '{"models":{}}' }) }),
      /config: models\.anthropic missing/, 'an invalid config on base still fails');
    throws(() => resolveConfig({ configPath: 'cfg.json', base: 'b', show: showOf({ 'b:cfg.json': 'not json' }) }),
      /JSON/, 'a non-JSON config on base fails');
  }
  {
    // End to end: the PR head's working-tree copy of config-path is ignored.
    const consumer = fs.mkdtempSync(path.join(os.tmpdir(), 'cmr-cfgbase-'));
    const commit = (msg) => {
      spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'add', '.'], { cwd: consumer });
      spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', msg], { cwd: consumer });
    };
    spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: consumer });
    fs.writeFileSync(path.join(consumer, 'CLAUDE.md'), '# rules\n');
    commit('init');
    fs.writeFileSync(path.join(consumer, 'cfg.json'), JSON.stringify({ ...loadConfig(), diffCapBytes: 7 }));
    commit('head adds a config');
    const dry = (extra) => spawnSync(process.execPath, [SCRIPT, '--dry-run', '--base', 'HEAD~1', ...extra], {
      cwd: os.tmpdir(), env: { ...process.env, REPO_ROOT: consumer }, encoding: 'utf8',
    });
    const r1 = dry(['--config', 'cfg.json']);
    eq(r1.status === 0 && r1.stdout.includes(`(cap ${loadConfig().diffCapBytes})`), true, 'a config only on the PR head is ignored: default cap');
    eq(r1.stdout.includes('config:          forge-ci default (cfg.json is not on HEAD~1)'), true, 'dry run names the fallback');
    fs.writeFileSync(path.join(consumer, 'cfg.json'), JSON.stringify({ ...loadConfig(), diffCapBytes: 9 }));
    commit('head edits the config');
    const r2 = dry(['--config', 'cfg.json']);
    eq(r2.status === 0 && r2.stdout.includes('(cap 7)'), true, 'the base copy wins over the head edit');
    const r3 = dry([]);
    eq(r3.status === 0 && !r3.stdout.includes('config:'), true, 'no config-path: dry run output unchanged');
  }

  // ── S-F14-2: override covers one head; optional labeler allowlist ──────

  {
    eq(parseAllowlist(''), [], 'allowlist: empty input is empty');
    eq(parseAllowlist(undefined), [], 'allowlist: unset is empty');
    eq(parseAllowlist(' AndyBass, @other ,,'), ['andybass', 'other'], 'allowlist: trims, drops @ and blanks, folds case');

    const ev = (event, name, login, at) => ({ event, label: { name }, actor: { login }, created_at: at });
    eq(lastLabeler([]), null, 'lastLabeler: no events');
    eq(lastLabeler([ev('labeled', 'bug', 'a', '2026-01-01T00:00:00Z')]), null, 'lastLabeler: another label does not count');
    eq(lastLabeler([
      ev('labeled', 'review-override', 'andy', '2026-01-01T00:00:00Z'),
      ev('unlabeled', 'review-override', 'andy', '2026-01-02T00:00:00Z'),
      ev('labeled', 'Review-Override', 'mallory', '2026-01-03T00:00:00Z'),
    ]), 'mallory', 'lastLabeler: the most recent labeled event wins, label case folded');
    eq(lastLabeler([
      ev('labeled', 'review-override', 'mallory', '2026-01-03T00:00:00Z'),
      ev('labeled', 'review-override', 'andy', '2026-01-01T00:00:00Z'),
    ]), 'mallory', 'lastLabeler: most recent by created_at, not by list position');

    const OV = ['review-override'];
    for (const event of ['opened', 'synchronize', 'reopened', 'ready_for_review', 'labeled', 'unlabeled']) {
      eq(shouldRemoveOverride({ failClosed: false, event, labels: OV }), false, `remove: flag off never removes (${event}, as v1.3.3)`);
      eq(shouldRemoveOverride({ failClosed: true, event, labels: OV }), event === 'synchronize', `remove: fail-closed removes only on synchronize (${event})`);
    }
    eq(shouldRemoveOverride({ failClosed: true, event: 'synchronize', labels: ['bug'] }), false, 'remove: nothing to remove without the label');

    const table = [
      // failClosed, allowlist, labeler, honoured
      [false, [], 'mallory', true],
      [false, ['andybass'], 'mallory', true],
      [true, [], 'mallory', false],
      [true, [], null, false],
      [true, ['andybass'], 'andybass', true],
      [true, ['andybass'], 'AndyBass', true],
      [true, ['andybass'], 'mallory', false],
      [true, ['andybass'], null, false],
    ];
    for (const [failClosed, allowlist, labeler, want] of table) {
      eq(overrideHonoured({ failClosed, allowlist, labeler }), want, `honoured: failClosed=${failClosed} allowlist=${allowlist} labeler=${labeler}`);
    }

    // Nit 2: the override is bound to the head it was honoured at.
    const A = 'a'.repeat(40);
    const B = 'b'.repeat(40);
    const bodyAt = (sha) => renderComment({ reviewer: null, authors: [], findings: null, wouldDoDifferently: '', verdict: { pass: true, reason: 'r' }, note: '', overrideHead: sha });
    eq(recordedOverrideHead(bodyAt(A)), A, 'binding: the head recorded in the comment parses back');
    eq(recordedOverrideHead(bodyAt(undefined)), null, 'binding: no head recorded');
    eq(recordedOverrideHead(null), null, 'binding: no sticky comment');
    eq(bodyAt(undefined), renderComment({ reviewer: null, authors: [], findings: null, wouldDoDifferently: '', verdict: { pass: true, reason: 'r' }, note: '' }), 'binding: no head, comment unchanged (v1.3.3)');
    const bound = [
      // recorded, head, event, bound
      [A, A, 'ready_for_review', true],
      [A, B, 'ready_for_review', false],
      [A, B, 'reopened', false],
      [A, B, 'labeled', false],
      ['stale', B, 'labeled', false],
      [null, B, 'labeled', true],
      [null, B, 'reopened', false],
      [null, B, 'opened', false],
    ];
    for (const [recorded, head, event, want] of bound) {
      eq(overrideBound({ recorded, head, event }), want, `bound: recorded=${recorded && recorded.slice(0, 5)} head=${head.slice(0, 5)} ${event}`);
    }
  }
  {
    // End to end through main() with fetch stubbed (no network): records
    // every GitHub call and answers issue events from STUB_EVENTS.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cmr-ov-'));
    const stub = path.join(dir, 'stub.mjs');
    fs.writeFileSync(stub, `import fs from 'node:fs';
globalThis.fetch = async (url, init = {}) => {
  const method = init.method || 'GET';
  fs.appendFileSync(process.env.STUB_LOG, JSON.stringify({ method, url, body: init.body || null }) + '\\n');
  let out = [];
  if (method === 'POST') out = { id: 1 };
  else if (method === 'GET' && url.includes('/events')) out = JSON.parse(process.env.STUB_EVENTS || '[]');
  else if (method === 'GET' && url.includes('/comments')) out = JSON.parse(process.env.STUB_COMMENTS || '[]');
  return new Response(JSON.stringify(out), { status: 200 });
};
`);
    const consumer = path.join(dir, 'repo');
    fs.mkdirSync(consumer);
    const g = (...a) => spawnSync('git', a, { cwd: consumer });
    g('init', '-q', '-b', 'main');
    fs.writeFileSync(path.join(consumer, 'CLAUDE.md'), '# rules\n');
    g('-c', 'user.email=t@t', '-c', 'user.name=t', 'add', '.');
    g('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'init');
    fs.writeFileSync(path.join(consumer, 'a.txt'), 'a\n');
    g('-c', 'user.email=human@example.com', '-c', 'user.name=h', 'add', '.');
    g('-c', 'user.email=human@example.com', '-c', 'user.name=h', 'commit', '-qm', 'human');
    g('branch', 'human');
    fs.writeFileSync(path.join(consumer, 'b.txt'), 'b\n');
    g('-c', 'user.email=human@example.com', '-c', 'user.name=h', 'add', '.');
    g('-c', 'user.email=human@example.com', '-c', 'user.name=h', 'commit', '-qm', 'ai\n\nCo-Authored-By: Claude <noreply@anthropic.com>');
    let n = 0;
    const run = ({ event, extra = [], allowlist = '', events = [], comments = [], base = 'HEAD~2' }) => {
      const log = path.join(dir, `log-${n++}.jsonl`);
      fs.writeFileSync(log, '');
      const env = {
        ...process.env, REPO_ROOT: consumer, GITHUB_REPOSITORY: 'o/r', PR_NUMBER: '5', EVENT_NAME: event, ACTOR: 'pusher',
        PR_LABELS: '["review-override"]', GITHUB_TOKEN: 'stub', OVERRIDE_ALLOWLIST: allowlist,
        STUB_LOG: log, STUB_EVENTS: JSON.stringify(events), STUB_COMMENTS: JSON.stringify(comments),
      };
      for (const k of ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'XAI_API_KEY', 'GITHUB_STEP_SUMMARY']) delete env[k];
      const r = spawnSync(process.execPath, ['--import', pathToFileURL(stub).href, SCRIPT, '--base', base, ...extra], { cwd: os.tmpdir(), env, encoding: 'utf8' });
      const calls = fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
      const posted = calls.filter((c) => c.method === 'POST' || c.method === 'PATCH').map((c) => JSON.parse(c.body).body).join('\n');
      return { ...r, calls, posted };
    };
    const del = (calls) => calls.filter((c) => c.method === 'DELETE').map((c) => c.url);
    const evGets = (calls) => calls.filter((c) => c.url.includes('/events'));
    const labeledBy = (login) => [{ event: 'labeled', label: { name: 'review-override' }, actor: { login }, created_at: '2026-01-01T00:00:00Z' }];

    // (a) synchronize: fail-closed removes the label, and the new head is reviewed.
    const syncOff = run({ event: 'synchronize' });
    eq(del(syncOff.calls), [], 'flag off, synchronize: label not removed (v1.3.3)');
    const syncOn = run({ event: 'synchronize', extra: ['--fail-closed'] });
    eq(del(syncOn.calls), ['https://api.github.com/repos/o/r/issues/5/labels/review-override'], 'fail-closed, synchronize: the override label is removed');
    eq(syncOn.status === 1 && /no review API key is set/.test(syncOn.stderr), true, 'fail-closed, synchronize: the new head is reviewed, not overridden');
    const syncList = run({ event: 'synchronize', extra: ['--fail-closed'], base: 'HEAD~2', allowlist: 'andybass' });
    eq(del(syncList.calls).length, 1, 'fail-closed, synchronize: removal happens with an allowlist too');

    // (b) allowlist, human-only change (unknown author: only the override can pass it).
    const humanRun = (o) => {
      g('checkout', '-q', 'human');
      try { return run({ base: 'HEAD~1', event: 'opened', extra: ['--fail-closed'], ...o }); } finally { g('checkout', '-q', 'main'); }
    };
    const noList = humanRun({ events: labeledBy('mallory') });
    eq(noList.status === 1 && evGets(noList.calls).length === 0, true, 'fail-closed, empty allowlist: the label is ignored (no override), events not read, unknown author fails');
    eq(noList.posted.includes('override-allowlist is empty') && noList.posted.includes('author vendor unknown'), true, 'fail-closed, empty allowlist: the comment explains the empty allowlist');
    const ok = humanRun({ event: 'labeled', allowlist: 'andybass', events: labeledBy('AndyBass') });
    eq(ok.status === 0 && evGets(ok.calls).length === 1, true, 'allowlist: label applied by an allowlisted login passes');
    const bad = humanRun({ allowlist: 'andybass', events: labeledBy('mallory') });
    eq(bad.status, 1, 'allowlist: label applied by someone else is ignored, unknown author fails');
    eq(bad.posted.includes('applied by @mallory') && bad.posted.includes('author vendor unknown'), true, 'allowlist: the comment says who applied the ignored label');
    const offList = humanRun({ extra: [], allowlist: 'andybass', events: labeledBy('mallory') });
    eq(evGets(offList.calls).length, 0, 'flag off: the allowlist is not consulted (v1.3.3)');
    // labeled event: an honoured label skips the model call and passes.
    const offLabeled = humanRun({ event: 'labeled', extra: [], allowlist: 'andybass', events: labeledBy('mallory') });
    eq(offLabeled.status === 0 && evGets(offLabeled.calls).length === 0, true, 'flag off, labeled by anyone: the label is honoured, events not read (v1.3.3)');
    const onLabeled = humanRun({ event: 'labeled', events: labeledBy('AndyBass') });
    eq(onLabeled.status === 1 && evGets(onLabeled.calls).length === 0, true, 'fail-closed, empty allowlist, labeled event: no override, unknown author fails');

    // Nit 1: the events lookup stops at 10 pages; a full page 10 means the
    // newest labeler may be missing, so the labeler is unknown (fail closed).
    const hundred = Array.from({ length: 100 }, () => labeledBy('AndyBass')[0]);
    const capped = humanRun({ event: 'labeled', allowlist: 'andybass', events: hundred });
    eq(capped.status === 1 && evGets(capped.calls).length === 10, true, 'event cap: a full page 10 means no override, unknown author fails');
    eq(capped.posted.includes('more than 1,000'), true, 'event cap: the comment says the labeler could not be read');
    const under = humanRun({ event: 'labeled', allowlist: 'andybass', events: hundred.slice(1) });
    eq(under.status === 0 && evGets(under.calls).length === 1, true, 'event cap: a short page is read in full, override honoured');

    // Nit 2: the override is bound to the head it was honoured at.
    g('checkout', '-q', 'human');
    const headSha = g('rev-parse', 'HEAD').stdout.toString().trim();
    g('checkout', '-q', 'main');
    const sticky = (sha) => [{ id: 9, user: { login: STICKY_AUTHOR }, body: `${STICKY_MARKER}\n<!-- review-override-head: ${sha} -->\nold` }];
    const headLine = `<!-- review-override-head: ${headSha} -->`;
    // (b) labeled at the current head, allowlisted: honoured, head recorded.
    eq(ok.posted.includes(headLine), true, 'binding: a labeled run records the head it honoured the override at');
    // (a) applied at head A, new head arrives while the review did not run.
    for (const event of ['ready_for_review', 'reopened']) {
      const stale = humanRun({ event, allowlist: 'andybass', events: labeledBy('AndyBass'), comments: sticky('a'.repeat(40)) });
      eq(stale.status === 1 && del(stale.calls).length === 0, true, `binding, ${event}: an override recorded at another head is not honoured, unknown author fails`);
      eq(stale.posted.includes('not applied at the current head') && !stale.posted.includes(headLine), true, `binding, ${event}: the comment says why and records no head`);
      const same = humanRun({ event, allowlist: 'andybass', events: labeledBy('AndyBass'), comments: sticky(headSha) });
      eq(same.status === 0 && same.posted.includes(headLine), true, `binding, ${event}: recorded at this head, honoured and re-recorded`);
      const none = humanRun({ event, allowlist: 'andybass', events: labeledBy('AndyBass') });
      eq(none.status, 1, `binding, ${event}: nothing recorded and not a labeled run, not honoured`);
    }
    const staleLabeled = humanRun({ event: 'labeled', allowlist: 'andybass', events: labeledBy('AndyBass'), comments: sticky('a'.repeat(40)) });
    eq(staleLabeled.status, 1, 'binding: a labeled run (any label) does not revive an override recorded at another head');
    // (c) flag off: honoured, no head recorded, comments not read first.
    const offBound = humanRun({ event: 'labeled', extra: [], allowlist: 'andybass', events: labeledBy('mallory'), comments: sticky('a'.repeat(40)) });
    eq(offBound.status === 0 && !offBound.posted.includes('review-override-head'), true, 'flag off: the label is honoured whatever head is recorded, none recorded (v1.3.3)');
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
