#!/usr/bin/env node
/**
 * review-route: decide whether a GoGoCash PR needs the binding Claude Opus
 * review, or may merge on CodeRabbit + Greptile + a green CI gate.
 *
 * Founder decision "CR review: A" (1 Dec 2026): Opus reviews only PRs that
 * touch money, sign-in, security, privacy or a founder-locked path. Every
 * other PR merges on no open Critical/Major (CodeRabbit) or P0/P1 (Greptile)
 * finding and a green `CI / CI gate` on its exact head.
 *
 * This script answers only the path question. The review signals that can
 * also send a PR to Opus (a security finding, CodeRabbit's money check
 * applying) are read by the pipeline from the PR itself; see the spec.
 *
 * It fails closed: any error, an empty or unreadable file list, or more than
 * MAX_FILES paths routes to "opus".
 *
 * Usage:
 *   node review-route.mjs --repo-dir <checkout> [--ref <ref> | --working-tree] --pr <n> [--repo owner/name]
 *   node review-route.mjs --repo-dir <checkout> [--ref <ref> | --working-tree] --files a.ts b.ts ...
 * The rules (risk-tier and .coderabbit.yaml) come from --ref, origin/main by default, never
 * from the working tree, so a checkout of a PR branch cannot steer its own route. Only
 * --working-tree reads them from the checkout, for a local check of a rule change.
 * Prints one JSON line: {"route":"opus"|"bots","reasons":[...],"files":n}
 * Exit 0 with a route; exit 2 only for bad arguments.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const MAX_FILES = 300;
const RULE_FILES = ['scripts/risk-tier.mjs', 'scripts/risk-tier.config.json', '.coderabbit.yaml'];

/** Copy the rule files at <ref> into a temp folder and return it. */
export function rulesAtRef(repoDir, ref) {
  const out = mkdtempSync(join(tmpdir(), 'review-route-'));
  try {
    for (const path of RULE_FILES) {
      const r = spawnSync('git', ['-C', repoDir, 'show', `${ref}:${path}`], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
      if (r.status !== 0) throw new Error(`git show ${ref}:${path} failed`);
      mkdirSync(dirname(join(out, path)), { recursive: true });
      writeFileSync(join(out, path), r.stdout);
    }
  } catch (err) {
    rmSync(out, { recursive: true, force: true });
    throw err;
  }
  return out;
}

// Money, privacy and sign-in words. Substrings match anywhere in a path.
const SUBSTRINGS = [
  'withdraw', 'payout', 'wallet', 'reward', 'referral', 'cashback', 'commission',
  'billing', 'ledger', 'gogopass', 'coupon', 'refund', 'affiliate', 'membership',
  'quest', 'mission', 'takeback', 'take-back', 'deficit', 'offer', 'price',
  'flash-sale', 'flash_sale', 'erasure', 'pdpa', 'consent', 'privacy', 'retention',
  'auth', 'login', 'sign-in', 'signin', 'password', 'play-integrity', 'signature',
  'admin-identity', 'user-admin', 'user_admin', 'rbac',
  // Partner money in and the code that guards every request (#7344 Greptile): partner
  // ingest drives conversions and wallet credits, and guards decide who gets in.
  'partner', 'ingest', 'postback', 'webhook', 'conversion', 'payment', 'transfer', 'balance',
  'deposit', 'redeem', 'redemption', 'voucher', 'bonus', 'loyalty', 'claim', 'settle',
  'reconcil', 'idempotency', 'currency', 'exchange-rate', 'merged-account', 'account-lock',
  'freeze', 'frozen', 'guard', 'credential', 'api-key', 'apikey', 'api_key', 'jwt', 'oauth',
  'permission', 'middleware', '.strategy.', 'encrypt', 'decrypt', 'cipher', 'hmac', 'kyc',
];
// Whole words only, because they also occur inside unrelated words
// ("endpoint", "generate", "operator").
const WORDS = new Set([
  'point', 'points', 'money', 'fee', 'fees', 'rate', 'rates', 'role', 'roles',
  'token', 'tokens', 'session', 'sessions', 'secret', 'secrets', 'otp', 'mint',
  'terms', 'legal', 'export', 'delete', 'erase', 'crypto',
  // Not key, lock or hash: alone they match package-lock.json, query keys and recorded
  // fixtures; api-key, account-lock and idempotency above name the risky ones.
  'fx', 'pay', 'tax', 'acl', 'csrf', 'cors', 'iam',
]);
const SKIP_PREFIXES = ['docs/', 'knowledge/'];
// Files that steer the reviewers, CI or the agents. A PR that changes them is never judged
// only by the bots it may reconfigure.
// knowledge/** (AGENTS.md is generated from it) and docs/agents/** (the lessons and rules later
// agents follow) are agent instructions too, so they sit here and not on the bots-only list.
export const GATE_GLOBS = [
  '.coderabbit.yaml', '.coderabbit.yml', 'greptile.json', '.greptile/**', '.github/**', '.depot/**',
  '.claude/**', '.cursor/**', 'scripts/agent-hooks/**', 'scripts/risk-tier*', '**/CLAUDE.md', '**/AGENTS.md',
  'knowledge/**', 'docs/agents/**',
];
// The only paths a bots-only review may cover (#7344, coordinator's call under review A):
// Opus is the default, and a PR goes to the bots only when EVERY file is on this list and no
// other check below finds a reason. Docs, tests and their fixtures, copy, styles, images and
// the pure UI kit. Widen it one justified entry at a time.
export const BOTS_ONLY_GLOBS = [
  // Docs and notes (agent instructions still hit GATE_GLOBS).
  'docs/**', '**/*.{md,mdx}',
  // Tests, specs and their fixtures.
  '**/*.{test,spec}.{ts,tsx,js,jsx,mjs,cjs}', '**/__tests__/**', '**/__snapshots__/**', '**/__fixtures__/**',
  '**/test-support/**', '**/testing/**', 'apps/*/e2e/**', 'apps/api/test/**', 'apps/app/.maestro/**',
  'apps/app/evidence/**', 'apps/admin/lint-fixtures/**',
  // Copy and translations.
  'packages/i18n/**', 'apps/app/src/i18n/**', '**/locales/**',
  // Styles, images, fonts and the pure UI kit.
  '**/*.{css,scss,svg,png,jpg,jpeg,gif,webp,ico,woff,woff2,ttf,otf}', '**/*.stories.{ts,tsx,js,jsx,mdx}',
  'apps/admin/public/**', 'apps/app/public/**', 'apps/app/assets/**', 'apps/admin/src/icons/**',
  'apps/admin/src/redesign/ui/**', 'apps/admin/src/components/ui/**', 'apps/app/src/theme/**', 'apps/app/src/design/**',
];
const BOTS_ONLY = BOTS_ONLY_GLOBS.flatMap((g) => expandBraces(g));

// UI kit files that are not pure UI (#7344 Greptile round 6, coordinator's call): they show a
// secret, read the sign-in session, send a request, map a sign-in, refusal or money-operation
// error, or show, hide or animate an amount. They go to Opus although their folder is on the
// bots-only list, and so does any new kit file whose name says it does the same.
const KIT_DIRS = [
  'apps/admin/src/redesign/ui', 'apps/admin/src/components/ui', 'apps/app/src/theme', 'apps/app/src/design',
];
export const KIT_OPUS_GLOBS = [
  // By file, with its tests and stories (Name.*).
  'apps/admin/src/redesign/ui/ReviewCard.*', 'apps/admin/src/redesign/ui/ErrorLine.*',
  'apps/admin/src/redesign/ui/errorCases.*', 'apps/app/src/design/designMix.*',
  'apps/app/src/design/guide/GuideBlocks.*', 'apps/app/src/design/guide/GuideAnimatedNumber.*',
  // By name, for these and any new kit file.
  ...KIT_DIRS.map((d) => `${d}/**/*{Secret,secret,Key,Session,session,Auth,auth,SignIn,signIn,Member,member,`
    + 'Report,report,Refusal,refusal,Money,money,Amount,amount,Payout,payout,Wallet,wallet,Coupon,coupon,CountUp,countUp}*'),
];
const KIT_OPUS = KIT_OPUS_GLOBS.flatMap((g) => expandBraces(g));

// The database's shape and the code every store goes through (#7344 Greptile): a migration
// or a data-access change can lose or expose data whatever its file name says. Kept here, not
// in scripts/risk-tier.*, which is a founder gate.
export const DATA_GLOBS = [
  'apps/api/src/data-access/**', '**/migrations/**', '**/*.sql', '**/*.prisma', 'apps/api/prisma/**',
  'scripts/migration/**', 'apps/api/scripts/postgres-migrate*',
];

export function keywordHits(path) {
  if (SKIP_PREFIXES.some((p) => path.startsWith(p))) return [];
  const lower = path.toLowerCase();
  const hits = new Set(SUBSTRINGS.filter((s) => lower.includes(s)));
  const words = path
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .split(/[\s/._-]+/)
    .filter(Boolean);
  for (const w of words) if (WORDS.has(w.toLowerCase())) hits.add(w.toLowerCase());
  return [...hits].sort();
}

export function expandBraces(pattern) {
  const m = /\{([^{}]*)\}/.exec(pattern);
  if (!m) return [pattern];
  const head = pattern.slice(0, m.index);
  const tail = pattern.slice(m.index + m[0].length);
  return m[1].split(',').flatMap((alt) => expandBraces(head + alt + tail));
}

/** Path globs of the .coderabbit.yaml path rules that ask for the Opus review. */
export function opusGlobsFromCodeRabbit(yamlText) {
  const globs = [];
  let current = null;
  let wantsOpus = false;
  const flush = () => {
    if (current && wantsOpus) globs.push(...expandBraces(current));
  };
  for (const line of yamlText.split('\n')) {
    const m = /^\s*- path:\s*"(.*)"\s*$/.exec(line);
    if (m) {
      flush();
      current = m[1];
      wantsOpus = false;
      continue;
    }
    if (current && /^\S/.test(line)) {
      flush();
      current = null;
      wantsOpus = false;
      continue;
    }
    if (current && line.includes('binding Claude Opus review')) wantsOpus = true;
  }
  flush();
  return globs;
}

export async function route(files, repoDir) {
  const reasons = [];
  if (!Array.isArray(files) || files.length === 0) {
    return { route: 'opus', reasons: ['no readable file list'], files: 0 };
  }
  if (files.length > MAX_FILES) {
    return { route: 'opus', reasons: [`more than ${MAX_FILES} files`], files: files.length };
  }
  const rt = await import(pathToFileURL(resolve(repoDir, 'scripts/risk-tier.mjs')).href);
  const config = rt.loadConfig(resolve(repoDir, 'scripts/risk-tier.config.json'));

  const lock = rt.evaluateFounderLock(files, config);
  if (lock.blocked) reasons.push(`founder-locked: ${(lock.locked ?? []).slice(0, 3).join(', ') || lock.reason}`);

  const tier = rt.classifyPaths(files, config);
  if (tier.tier === 'high') {
    reasons.push(`risk tier high: ${tier.protectedHits.slice(0, 3).map((h) => h.path).join(', ')}`);
  }

  const opusGlobs = opusGlobsFromCodeRabbit(readFileSync(resolve(repoDir, '.coderabbit.yaml'), 'utf8'));
  if (opusGlobs.length === 0) reasons.push('no Opus path rules found in .coderabbit.yaml (fail closed)');
  const ruleHits = files.filter((f) => opusGlobs.some((g) => rt.matchGlob(g, f)));
  if (ruleHits.length) reasons.push(`CodeRabbit Opus path: ${ruleHits.slice(0, 3).join(', ')}`);

  const gateHits = files.filter((f) => GATE_GLOBS.some((g) => rt.matchGlob(g, f)));
  if (gateHits.length) reasons.push(`review, CI or agent config: ${gateHits.slice(0, 3).join(', ')}`);

  const dataHits = files.filter((f) => DATA_GLOBS.some((g) => rt.matchGlob(g, f)));
  if (dataHits.length) reasons.push(`database schema, migration or data access: ${dataHits.slice(0, 3).join(', ')}`);

  const kitHits = files.filter((f) => KIT_OPUS.some((g) => rt.matchGlob(g, f)));
  if (kitHits.length) {
    reasons.push(`UI kit file with secret, sign-in, request, money or member logic: ${kitHits.slice(0, 3).join(', ')}`);
  }

  const outside = files.filter((f) => !BOTS_ONLY.some((g) => rt.matchGlob(g, f)));
  if (outside.length) {
    reasons.push(`not on the bots-only list: ${outside.slice(0, 3).join(', ')}${outside.length > 3 ? ` and ${outside.length - 3} more` : ''}`);
  }

  const words = new Set(files.flatMap(keywordHits));
  if (words.size) reasons.push(`money, privacy or sign-in words: ${[...words].slice(0, 6).join(', ')}`);

  return { route: reasons.length ? 'opus' : 'bots', reasons, files: files.length };
}

function ghApi(path) {
  const r = spawnSync('gh', ['api', path], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return r.status === 0 ? r.stdout : null;
}

/**
 * The PR's changed paths. A rename lists its new path in `filename` and its old one in
 * `previous_filename`; both are kept, so moving a protected file out of its folder does not
 * skip the Opus review (scripts/risk-tier.mjs reads renames the same way). Returns null when
 * a page cannot be read.
 */
export function prFiles(pr, repo, run = ghApi) {
  const files = new Set();
  for (let page = 1; page <= 4; page += 1) {
    const out = run(`repos/${repo}/pulls/${pr}/files?per_page=100&page=${page}`);
    if (out === null) return null;
    const batch = JSON.parse(out);
    if (!Array.isArray(batch)) return null;
    for (const f of batch) {
      if (typeof f?.filename !== 'string' || !f.filename) return null;
      files.add(f.filename);
      if (typeof f.previous_filename === 'string' && f.previous_filename) files.add(f.previous_filename);
    }
    if (batch.length < 100) return [...files];
  }
  return [...files]; // 400 or more entries: route() fails closed on the count
}

async function main(argv) {
  const args = { repo: 'mygogocash/gogocash-monorepo', files: null };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--repo-dir') args.repoDir = argv[++i];
    else if (a === '--pr') args.pr = argv[++i];
    else if (a === '--repo') args.repo = argv[++i];
    else if (a === '--ref') args.ref = argv[++i];
    else if (a === '--working-tree') args.workingTree = true;
    else if (a === '--files') args.files = argv.slice(i + 1);
    if (a === '--files') break;
  }
  if (!args.repoDir || (!args.pr && !args.files) || (args.ref && args.workingTree)) {
    process.stderr.write('Usage: node review-route.mjs --repo-dir <checkout> [--ref <git ref> | --working-tree] (--pr <n> [--repo owner/name] | --files <path>...)\n'
      + 'The rules come from --ref (default origin/main), never from a PR branch, unless --working-tree says so for a local check.\n');
    return 2;
  }
  // A PR branch's checkout would let the PR steer its own route (#7344 CodeRabbit), so the
  // rules come from origin/main unless --ref names another commit or --working-tree is given.
  const ref = args.workingTree ? null : (args.ref ?? 'origin/main');
  let result;
  let rulesDir = null;
  try {
    const files = args.files ?? prFiles(args.pr, args.repo);
    if (ref) rulesDir = rulesAtRef(args.repoDir, ref);
    result = await route(files, rulesDir ?? args.repoDir);
  } catch (err) {
    result = { route: 'opus', reasons: [`error: ${err?.message ?? err}`], files: 0 };
  } finally {
    if (rulesDir) rmSync(rulesDir, { recursive: true, force: true });
  }
  process.stdout.write(`${JSON.stringify(result)}\n`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = await main(process.argv.slice(2));
}
