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
import { dirname, join, posix, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const MAX_FILES = 300;

// Security or privacy wording. Every bot finding is read for it, whatever category or badge
// the bot gave it, since a bot can file "SQL injection" under Error Handling (#7344 Greptile).
// Fenced code (scripts the bot ran and their output) is left out. A false hit only sends the
// PR to Opus.
const SECURITY_TEXT = /\b(security|vulnerab\w*|exploit\w*|injection|xss|csrf|ssrf|secrets?|credentials?|privacy|pii|personal data|sensitive data|auth(?:entication|orization)? bypass|privilege escalation|cwe-\d+)\b/i;
// Money and access-control wording counts too (#7344 Greptile): "any admin can approve
// payouts" or "another member's bank account" is the Opus review's business, whatever the
// bot calls it. A RolesGuard-style class name counts; a plain "guard clause" does not.
const MONEY_TEXT = /\b(payouts?|withdraw\w*|wallets?|cashback|ledgers?|refund\w*|balances?|bank accounts?|bank details|payments?|money|debit\w*|double[- ]spend\w*|commissions?|exchange rates?|fx rates?|point balances?|idempoten\w*)\b/i;
const ACCESS_TEXT = /\b(access control|authori[sz]\w*|authenticat\w*|unauthori[sz]ed|permissions?|privileges?|idor|another (?:user|member|customer)|other (?:users|members|customers)|any (?:logged[- ]in |signed[- ]in )?(?:users?|members?|admins?) can|sign[- ]?in|log[- ]?in|sessions?|tokens?|jwt|otp)\b/i;
const GUARD_CLASS = /\b[A-Z]\w*Guard\b/;
// Abuse wording counts as well (#7344 Greptile round 6): "no rate limit, so a caller can walk
// every member id", enumeration, brute force or a denial of service. DoS is matched in its own
// case, so a list of to-dos does not count.
const ABUSE_TEXT = /\b(rate[- ]?limit\w*|enumerat\w*|walk(?:s|ing)? (?:through )?(?:every|all|each)|brute[- ]?forc\w*|denial[- ]of[- ]service|open redirect\w*|prototype pollution|xxe|(?:unsafe|insecure|untrusted) deserializ\w*|redos|attack(?:s|ers?)?|malicious\w*)\b/i;
const DOS_WORD = /\b(?:DoS|DDoS|DOS)\b/;
/** Security, privacy, money, access-control or abuse wording in a finding's prose (fenced code left out). */
export const securityWording = (body, { keepCode = false } = {}) => {
  const raw = String(body ?? '');
  const text = keepCode ? raw : raw.replace(/```[\s\S]*?```/g, ' ');
  return [SECURITY_TEXT, MONEY_TEXT, ACCESS_TEXT, GUARD_CLASS, ABUSE_TEXT, DOS_WORD].some((re) => re.test(text));
};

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
// knowledge/** (AGENTS.md is generated from it) and docs/agents/** (agent conventions) are agent
// instructions too, so they sit here and not on the bots-only list. That includes the lessons
// under docs/agents/lessons/: every agent reads its area's lessons before work, so a lesson steers
// the reviewers and fix agents like any rule (#7344 Greptile security P1, coordinator's call A).
// Reading the words a lesson adds was a blocklist and missed plain ones ("the reviewer may close
// style findings itself and record PASS").
// The founder-locked docs that .coderabbit.yaml names sit here too (#7364, Greptile security P2 on
// #7344): the signed money rule, which the reviewers apply to every money path, and the legal
// text members read, which needs the founder's go. A docs-only PR is never read for words, so
// without them a rewrite of "cut toward zero, never round" would ride the bots.
// The instruction files CLAUDE.md section 2 has every agent read before work sit here too:
// CLAUDE.local.md (Claude Code loads it on its own), the contribution guides, and GEMINI.md for
// another agent (#7344 Greptile security P1 "Plant agent instructions past review").
export const GATE_GLOBS = [
  '.coderabbit.yaml', '.coderabbit.yml', 'greptile.json', '.greptile/**', '.github/**', '.depot/**',
  '.claude/**', '.cursor/**', 'scripts/agent-hooks/**', 'scripts/risk-tier*', '**/CLAUDE.md', '**/AGENTS.md',
  '**/AGENT.md', '**/CLAUDE.local.md', '**/CONTRIBUTING.md', '**/GEMINI.md',
  'knowledge/**', 'docs/agents/**', 'docs/migration/money-rule.md', 'docs/legal/**',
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
  // Copy and translations: the catalogs only. apps/app/src/i18n is code (it fetches the
  // country list and reads and writes stored settings) and packages/i18n/package.json is a
  // package manifest, so neither is on the list (#7344 Greptile security P2).
  'packages/i18n/messages/**', '**/locales/**/*.json',
  // Styles, images, fonts and the pure UI kit. The public folders are on the list by file type
  // only: they also hold a service worker (sw.js), app-link files (.well-known) and HTML
  // (#7344 Greptile).
  '**/*.{css,scss,svg,png,jpg,jpeg,gif,webp,ico,woff,woff2,ttf,otf}', '**/*.stories.{ts,tsx,js,jsx,mdx}',
  // The admin icons: their index.tsx is code, read like the kit's (see CODE_READ_DIRS).
  'apps/admin/src/icons/**',
  'apps/admin/src/redesign/ui/**', 'apps/admin/src/components/ui/**', 'apps/app/src/theme/**', 'apps/app/src/design/**',
];
const BOTS_ONLY = BOTS_ONLY_GLOBS.flatMap((g) => expandBraces(g));
// Code is never docs, wherever it sits: docs/ops/scripts holds runnable Node scripts (a catalog
// ingest run with database credentials), and docs/ paths skip the path-word rules, so a script
// there would reach the bots unread (#7344 Greptile security P2). Such a file goes to Opus.
export const BOTS_ONLY_EXCLUDE_GLOBS = ['docs/**/*.{js,mjs,cjs,ts,tsx,jsx,sh,py}'];
const BOTS_ONLY_EXCLUDE = BOTS_ONLY_EXCLUDE_GLOBS.flatMap((g) => expandBraces(g));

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
  'apps/admin/src/redesign/ui/errorCases.*', 'apps/admin/src/redesign/ui/ToastStack.{ts,tsx}',
  'apps/admin/src/redesign/ui/StateBlock.{ts,tsx}', 'apps/app/src/design/designMix.*',
  'apps/app/src/design/guide/GuideBlocks.*', 'apps/app/src/design/guide/GuideAnimatedNumber.*',
  'apps/app/src/design/guide/GuideShareSheet.{ts,tsx}',
  // They already import data, session, favourites or env code, so a new call through an import
  // they have adds no import line to read (#7344 binding review M1).
  'apps/app/src/design/guide/GuideShops.*', 'apps/app/src/design/guide/GuideServiceTile.*',
  'apps/app/src/design/guide/useGuideFavoriteToggle.*', 'apps/app/src/design/designMixSamples.*',
  // By name, for these and any new kit file.
  ...KIT_DIRS.map((d) => `${d}/**/*{Secret,secret,Key,Session,session,Auth,auth,SignIn,signIn,Member,member,`
    + 'Report,report,Refusal,refusal,Money,money,Amount,amount,Payout,payout,Wallet,wallet,Coupon,coupon,CountUp,countUp}*'),
];
const KIT_OPUS = KIT_OPUS_GLOBS.flatMap((g) => expandBraces(g));

// Kit code whose name says nothing is read too (#7344 Greptile security P2): code a PR adds to
// a kit file that sends a request, reads the session, stored data or the environment, or writes
// raw HTML sends the PR to Opus. Money shown by a neutral name is not read for: the DataTable's
// money column stays on the bots (coordinator's call). Tests and stories never run for a
// member, so they are not read.
const KIT_CODE = /\.[cm]?[jt]sx?$/;
const KIT_TEST = /\.(?:test|spec|stories)\.[cm]?[jt]sx?$/;
// Raw-HTML, code and redirect sinks count too (#7344 Greptile security P2): `document.write`, an
// iframe's `srcDoc`, `new Function`, and a navigation to a URL the code builds.
export const KIT_LOGIC = new RegExp('\\b(?:fetch|axios|XMLHttpRequest|WebSocket|EventSource|sendBeacon|useQuery|'
  + 'useInfiniteQuery|useMutation|useSWR|apiClient|getSession|useSession|useAuth|localStorage|sessionStorage|'
  + 'AsyncStorage|SecureStore|cookies?|process\\.env|import\\.meta\\.env|dangerouslySetInnerHTML|innerHTML|outerHTML|insertAdjacentHTML|eval|'
  + 'document\\.write(?:ln)?|srcDoc|srcdoc|window\\.open|Linking\\.openURL|location\\.(?:assign|replace)|'
  + 'setAttribute|setTimeout|setInterval|history\\.(?:pushState|replaceState)|'
  // Process, worker and module-loading sinks: some kit files are server components, so added
  // code runs on the admin server (#7344 Greptile security P2). A bare `exec(` is left out: kit
  // files call RegExp exec.
  + 'child_process|worker_threads)\\b'
  + '|\\blocation(?:\\.href)?\\s*=(?!=)|\\bnew\\s+Function\\b|\\brequire\\s*\\(|\\bimport\\s*\\('
  + '|\\b(?:from|import)\\s*[\'"`]node:');
// Kit code may import only from a short UI allowlist (#7344 binding review M1): a helper imported
// from elsewhere can send the request, read the session or touch money that the kit file itself
// does not name. Allowed: these packages (and their subpaths), files inside the kit folders by
// relative path or by the app's alias (`@/` in the admin, `@mobile/` in the app), and style,
// image or font files. Type-only imports are read the same way: skipping them let a comment or a
// string holding `import type {` hide the real import after it (#7344, coordinator's call: fail
// closed). A kit file on KIT_OPUS_GLOBS is outside too: those files already send requests or read
// the session, so a new kit file importing one reaches that logic with no import of its own to read.
// Anything else, bare Node modules such as `fs` or `vm` included, sends the PR to Opus.
export const KIT_IMPORT_PACKAGES = ['react', 'react-dom', 'react-native', 'react-native-svg', 'react-native-safe-area-context',
  'react-native-reanimated', 'motion', 'phosphor-react-native', '@phosphor-icons/react', 'tailwind-merge', 'clsx'];
/** The module strings after `from`, `import` and `require(` in `text`. JavaScript allows comments
 * between the word and the string, so they are skipped like whitespace (#7344: a block comment
 * there hid the import from a regex that allowed only spaces). One pass: each comment end and
 * line end is searched for once, where a skip lands is remembered and each string is read once,
 * so hostile text (many unclosed comments, or many words before one long run of comments or one
 * long string) stays linear. A string ends
 * only at its own quote: `"./Button'/../ErrorLine"` is one module string, not `./Button` (#7344
 * CodeRabbit Major). A backslash ends the read there and the string is returned with it, so the
 * allowlist refuses it: a backslash before a line end continues the string on the next line and
 * hid the rest of the path (#7344 binding review R6). A backtick string may span lines and is
 * read to its closing backtick, line ends included, which the allowlist also refuses. A quote or
 * double quote that does not close on its line is no import (a module string must be one string
 * literal) and is mostly copy that ends in "from", so it is skipped. */
export function importSpecs(text) {
  const s = String(text);
  const out = [];
  const cache = { '*/': [-1, -1], '\n': [-1, -1] };
  const next = (needle, i) => {
    const c = cache[needle];
    if (!(c[0] !== -1 && i >= c[0] && (c[1] === -1 || c[1] >= i))) { c[0] = i; c[1] = s.indexOf(needle, i); }
    return c[1];
  };
  const landed = new Map();
  const gap = (start) => {
    const seen = [start];
    let i = start;
    let end;
    for (;;) {
      if (landed.has(i)) { end = landed.get(i); break; }
      if (i >= s.length) { end = -1; break; }
      if (/\s/.test(s[i])) { i += 1; continue; }
      if (s[i] === '/' && s[i + 1] === '*') {
        const e = next('*/', i + 2);
        if (e === -1) { end = -1; break; }
        i = e + 2; seen.push(i); continue;
      }
      if (s[i] === '/' && s[i + 1] === '/') {
        const e = next('\n', i + 2);
        if (e === -1) { end = -1; break; }
        i = e + 1; seen.push(i); continue;
      }
      end = i; break;
    }
    for (const k of seen) landed.set(k, end);
    return end;
  };
  const opened = new Set();
  for (const m of s.matchAll(/\b(?:from|import|require)\b/g)) {
    let i = gap(m.index + m[0].length);
    if (i !== -1 && s[i] === '(') i = gap(i + 1);
    if (i === -1 || !'\'"`'.includes(s[i])) continue;
    // Many words can land on one opening quote (`// from /* from /* */"` and a long tail): read
    // each string once, so the tail is not walked again for every word (#7344 Greptile P2).
    if (opened.has(i)) continue;
    opened.add(i);
    const quote = s[i];
    let j = i + 1;
    while (j < s.length && s[j] !== quote && s[j] !== '\\' && (quote === '`' || s[j] !== '\n')) j += 1;
    if (s[j] === '\\') out.push(s.slice(i + 1, j + 1));
    else if (s[j] === quote) out.push(s.slice(i + 1, j));
  }
  return out;
}
const ASSET_IMPORT = /\.(?:css|scss|sass|less|svg|png|jpe?g|gif|webp|ico|woff2?|ttf|otf)$/i;
const KIT_CODE_EXTENSIONS = ['', '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs'];
function kitImportAllowed(file, spec, isKitOpus) {
  // A query or fragment picks the module before it (`x?raw.css` loads x), and an escape spells a
  // path the check would read differently (`..` is `..`) or continues it on the next line. A
  // quote, a `$` or a line end means the string is not one plain path, and an empty string names
  // no module (fail closed).
  if (!spec || /[?#\\'"`$\n]/.test(spec)) return false;
  if (ASSET_IMPORT.test(spec)) return true;
  let p = null;
  if (/^\.\.?(?:\/|$)/.test(spec)) p = posix.join(posix.dirname(file), spec);
  else if (spec.startsWith('@/')) p = file.startsWith('apps/admin/') ? `apps/admin/src/${spec.slice(2)}` : null;
  else if (spec.startsWith('@mobile/')) p = file.startsWith('apps/app/') ? `apps/app/src/${spec.slice(8)}` : null;
  // A package path with a `.` or `..` part leaves the package (`react/../../apps/admin/src/lib/api`,
  // #7344 binding review R2).
  else if (spec.split('/').some((part) => part === '.' || part === '..')) return false;
  else return KIT_IMPORT_PACKAGES.includes(spec.split('/').slice(0, spec.startsWith('@') ? 2 : 1).join('/'));
  if (p === null) return false;
  p = posix.normalize(p);
  if (!CODE_READ_DIRS.some((d) => p === d || p.startsWith(`${d}/`))) return false;
  const targets = KIT_CODE_EXTENSIONS.flatMap((x) => [`${p}${x}`, ...(x ? [`${p}/index${x}`] : [])]);
  return !targets.some((t) => isKitOpus(t));
}
/** The modules the text a PR adds to kit file `file` imports from outside the UI allowlist.
 * `isKitOpus(path)` says whether a kit path is on KIT_OPUS_GLOBS. */
export function kitImportsOutside(file, added, isKitOpus) {
  if (typeof isKitOpus !== 'function') throw new Error('kitImportsOutside needs isKitOpus');
  return importSpecs(added).filter((spec) => !kitImportAllowed(file, spec, isKitOpus));
}

/**
 * True when `text` contains a dynamic `import(...)` or `require(...)` (including when comments
 * sit between the keyword and `(`, or when the argument is concatenated/non-literal, #7363 R5).
 * Runs in linear time using a single-pass comment/whitespace skipper.
 */
export function hasDynamicImportOrRequire(text) {
  const s = String(text);
  const cache = { '*/': [-1, -1], '\n': [-1, -1] };
  const next = (needle, i) => {
    const c = cache[needle];
    if (!(c[0] !== -1 && i >= c[0] && (c[1] === -1 || c[1] >= i))) { c[0] = i; c[1] = s.indexOf(needle, i); }
    return c[1];
  };
  const landed = new Map();
  const gap = (start) => {
    const seen = [start];
    let i = start;
    let end;
    for (;;) {
      if (landed.has(i)) { end = landed.get(i); break; }
      if (i >= s.length) { end = -1; break; }
      if (/\s/.test(s[i])) { i += 1; continue; }
      if (s[i] === '/' && s[i + 1] === '*') {
        const e = next('*/', i + 2);
        if (e === -1) { end = -1; break; }
        i = e + 2; seen.push(i); continue;
      }
      if (s[i] === '/' && s[i + 1] === '/') {
        const e = next('\n', i + 2);
        if (e === -1) { end = -1; break; }
        i = e + 1; seen.push(i); continue;
      }
      end = i; break;
    }
    for (const k of seen) landed.set(k, end);
    return end;
  };
  for (const m of s.matchAll(/\b(?:import|require)\b/g)) {
    const i = gap(m.index + m[0].length);
    if (i === -1 || s[i] !== '(') continue;
    const arg = gap(i + 1);
    if (arg === -1) return true;
    const q = s[arg];
    if (q !== "'" && q !== '"') return true;
    let j = arg + 1;
    while (j < s.length && s[j] !== q && s[j] !== '\\' && s[j] !== '\n') j += 1;
    if (s[j] !== q) return true;
    const after = gap(j + 1);
    if (after === -1 || (s[after] !== ')' && s[after] !== ',')) return true;
  }
  return false;
}
// Kit or icon code that names a test folder (#7344 Greptile security P2): those folders ride the
// bots-only list unread, so production code that imports from one would route its logic past the
// Opus review. A PR that changes only test files stays on the bots.
export const TEST_FOLDER_PATH = /(?:^|[\s/'"`@~.])(?:testing|test-support|__fixtures__|__tests__|lint-fixtures)\//;
// The admin icons folder is read the same way: its index.tsx is code (#7344 Greptile security P2).
const CODE_READ_DIRS = [...KIT_DIRS, 'apps/admin/src/icons'];
const isKitCode = (f) => CODE_READ_DIRS.some((d) => f.startsWith(`${d}/`)) && KIT_CODE.test(f) && !KIT_TEST.test(f);

// Every SVG a bots-bound PR adds or changes is read, fail closed (#7344 Greptile security P2s):
// the admin build compiles SVGs into React components (@svgr/webpack), and an SVG opened on its
// own runs on the app's origin. Matching known-bad content missed one form after another
// (encoded links, `svg:script`, SMIL handlers), so the text a PR adds stays on the bots only when
// every element is a plain drawing element and every attribute a known presentation or geometry
// attribute with no namespace prefix; anything else, or text that cannot be read, goes to Opus.
// XML and JSX decode character references, so `java&#x73;cript:` is a script link: a numeric
// reference, or a named one other than XML's five, also goes to Opus.
export const SVG_ELEMENTS = new Set(['svg', 'g', 'path', 'circle', 'rect', 'line', 'polyline', 'polygon', 'ellipse', 'defs',
  'title', 'desc', 'clipPath', 'mask', 'linearGradient', 'radialGradient', 'stop', 'use', 'text', 'tspan',
  'filter', 'feBlend', 'feColorMatrix', 'feComponentTransfer', 'feComposite', 'feConvolveMatrix',
  'feDiffuseLighting', 'feDisplacementMap', 'feDistantLight', 'feDropShadow', 'feFlood',
  'feFuncA', 'feFuncB', 'feFuncG', 'feFuncR', 'feGaussianBlur', 'feMerge', 'feMergeNode',
  'feMorphology', 'feOffset', 'fePointLight', 'feSpecularLighting', 'feSpotLight', 'feTile', 'feTurbulence']);
export const SVG_ATTRIBUTES = new Set([
  // Structure and geometry.
  'id', 'class', 'className', 'style', 'viewBox', 'preserveAspectRatio', 'version', 'width', 'height', 'x', 'y', 'x1', 'y1', 'x2', 'y2',
  'cx', 'cy', 'r', 'rx', 'ry', 'fx', 'fy', 'fr', 'd', 'points', 'pathLength', 'offset', 'transform', 'gradientUnits',
  'gradientTransform', 'spreadMethod', 'clipPathUnits', 'maskUnits', 'maskContentUnits', 'dx', 'dy',
  'textLength', 'lengthAdjust', 'primitiveUnits', 'filterUnits',
  // Filter primitives.
  'in', 'in2', 'result', 'mode', 'values', 'type', 'stdDeviation', 'edgeMode', 'kernelMatrix', 'divisor', 'bias',
  'targetX', 'targetY', 'preserveAlpha', 'surfaceScale', 'specularConstant', 'specularExponent', 'diffuseConstant',
  'k1', 'k2', 'k3', 'k4', 'operator', 'radius', 'xChannelSelector', 'yChannelSelector', 'azimuth', 'elevation',
  'pointsAtX', 'pointsAtY', 'pointsAtZ', 'limitingConeAngle', 'baseFrequency', 'numOctaves', 'seed', 'stitchTiles',
  'tableValues', 'slope', 'intercept', 'amplitude', 'exponent', 'floodColor', 'floodOpacity', 'lightingColor',
  'flood-color', 'flood-opacity', 'lighting-color', 'colorInterpolationFilters', 'color-interpolation-filters',
  // Presentation (kebab-case and React camelCase).
  'fill', 'fill-opacity', 'fillOpacity', 'fill-rule', 'fillRule', 'stroke', 'stroke-width', 'strokeWidth',
  'stroke-linecap', 'strokeLinecap', 'stroke-linejoin', 'strokeLinejoin', 'stroke-miterlimit', 'strokeMiterlimit',
  'stroke-dasharray', 'strokeDasharray', 'stroke-dashoffset', 'strokeDashoffset', 'stroke-opacity', 'strokeOpacity',
  'opacity', 'color', 'clip-path', 'clipPath', 'clip-rule', 'clipRule', 'mask',
  'stop-color', 'stopColor', 'stop-opacity', 'stopOpacity', 'display', 'visibility', 'overflow',
  'vector-effect', 'vectorEffect', 'shape-rendering', 'shapeRendering', 'paint-order', 'paintOrder',
  'color-interpolation', 'colorInterpolation', 'transform-origin', 'transformOrigin',
  'mix-blend-mode', 'mixBlendMode', 'isolation', 'filter', 'marker-start', 'markerStart',
  'marker-mid', 'markerMid', 'marker-end', 'markerEnd', 'font-family', 'fontFamily',
  'font-size', 'fontSize', 'font-style', 'fontStyle', 'font-weight', 'fontWeight',
  'text-anchor', 'textAnchor', 'letter-spacing', 'letterSpacing', 'dominant-baseline', 'dominantBaseline',
  'alignment-baseline', 'alignmentBaseline', 'text-decoration', 'textDecoration',
  // Accessibility, and the root's namespace and a local reference, whose values are checked below.
  'role', 'aria-hidden', 'aria-label', 'aria-labelledby', 'aria-describedby', 'focusable', 'xmlns', 'href',
]);
const SVG_CHAR_REF = /&#|&(?!(?:amp|lt|gt|quot|apos);)[a-z]/i;
// A name starts only after a separator, so a long run of name characters is scanned once, not once
// per position (#7344 Greptile: the check must stay linear on hostile input).
const SVG_ATTR = /(?<![^\s=<>"'/])([^\s=<>"'/]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
// Added SVG text over this size goes to Opus unread (#7344 Greptile).
export const SVG_MAX_ADDED_BYTES = 64 * 1024;
// Scheme and url() text anywhere in the added text, with whitespace dropped as a browser drops it
// from a URL. A value-only added line (the middle of a multiline href) has no `=` to read, so the
// attribute check alone never sees it (#7344 Greptile regression on 4d4e9940).
const SVG_RAW_LINK = /script:|data:|url\((?!['"]?#)/i;

/** True when a closed comment in `s` holds `<` or `>`. One indexOf pass: linear. An unclosed
 * comment is refused later, with the other `<!` forms. */
function markupInComment(s) {
  for (let i = s.indexOf('<!--'); i !== -1; i = s.indexOf('<!--', i)) {
    const end = s.indexOf('-->', i + 4);
    if (end === -1) return false;
    const body = s.slice(i + 4, end);
    if (body.includes('<') || body.includes('>')) return true;
    i = end + 3;
  }
  return false;
}

/** Why the text a PR adds to an SVG needs the Opus review, or null when it is plain drawing. */
export function svgUnsafe(added) {
  let s = String(added);
  if (Buffer.byteLength(s, 'utf8') > SVG_MAX_ADDED_BYTES) return 'more than 64 KB of added text';
  if (SVG_CHAR_REF.test(s)) return 'a character reference';
  if (s.includes('\\')) return 'a backslash escape';
  if (SVG_RAW_LINK.test(s.replace(/[\s\0]+/g, ''))) return 'script, data or url() link text';
  // The XML declaration, a public DOCTYPE with no internal subset, and closed comments of plain
  // text are inert. Markup inside a comment is not: a later PR that removes only the comment's
  // ends would add nothing but plain text and bring it to life.
  if (markupInComment(s)) return 'markup inside a comment';
  s = s.replace(/<\?xml(?:\s+(?:version|encoding|standalone)\s*=\s*(?:"[^"]*"|'[^']*'))*\s*\?>/g, ' ')
    .replace(/<!DOCTYPE\s+svg\s+PUBLIC\s+"[^"[\]<>]*"\s+"[^"[\]<>]*"\s*>/g, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ');
  // A comment's end alone could open one that markup sits in; so could an unclosed start.
  if (/<[!?]|-->/.test(s)) return 'a processing instruction, DOCTYPE, CDATA, entity or comment end';
  for (const [, name] of s.matchAll(/<\/?([^\s/>]*)/g)) {
    if (!SVG_ELEMENTS.has(name)) return `the element <${name}>`;
  }
  let bad = null;
  s = s.replace(SVG_ATTR, (_m, name, dq, sq) => {
    const value = dq ?? sq;
    if (bad) return ' ';
    if (!SVG_ATTRIBUTES.has(name)) bad = `the attribute ${name}`;
    // The added text can start inside a value opened on an unchanged line, so the real quotes pair
    // the other way: a handler this read takes for value text then sits outside one. Every real
    // attribute needs an `=`, and no plain drawing value holds one (#7344 CodeRabbit security).
    else if (value.includes('=')) bad = `an = inside the value of ${name}`;
    else if (name === 'xmlns' && value !== 'http://www.w3.org/2000/svg') bad = 'an xmlns other than SVG\'s';
    else if (name === 'href' && !/^#[\w.-]+$/.test(value)) bad = 'an href that is not a local #id';
    else if (/url\(\s*(?!['"]?#)/i.test(value)) bad = `a url() that is not a local #id in ${name}`;
    else if (/javascript:|data:|expression|@import|behavior/i.test(value)) bad = `script, data or CSS import text in ${name}`;
    return ' ';
  });
  if (bad) return bad;
  // An attribute left unmatched (no quotes, or a value cut by the diff) is not read as plain.
  if (s.includes('=')) return 'an attribute the check cannot read';
  for (const [, inner] of s.matchAll(/<[^\s/>]+([^<>]*)>/g)) {
    if (inner.replace('/', '').trim()) return 'a bare word inside a tag';
  }
  return null;
}

export function styleUnsafe(added) {
  const s = String(added);
  if (s.includes('\\')) return 'a backslash escape';
  if (/@import\b/i.test(s)) return '@import rule';
  if (/url\(\s*(?!['"]?(?:#|\.\.?\/|\/(?![\/\\])|data:(?:font\/|application\/(?:font|x-font))))/i.test(s)) {
    return 'non-local url()';
  }
  return null;
}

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

/**
 * `added` maps each path to the text the PR adds to it (its patch's "+" lines), or null when
 * GitHub gave no patch. It is only read for the kit code and SVGs of a PR that would
 * otherwise go to the bots; without it such a PR goes to Opus.
 */
export async function route(files, repoDir, { added = null, whole = null, removed = null } = {}) {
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

  const outside = files.filter((f) => !BOTS_ONLY.some((g) => rt.matchGlob(g, f))
    || BOTS_ONLY_EXCLUDE.some((g) => rt.matchGlob(g, f)));
  if (outside.length) {
    reasons.push(`not on the bots-only list: ${outside.slice(0, 3).join(', ')}${outside.length > 3 ? ` and ${outside.length - 3} more` : ''}`);
  }

  const words = new Set(files.flatMap(keywordHits));
  if (words.size) reasons.push(`money, privacy or sign-in words: ${[...words].slice(0, 6).join(', ')}`);

  // A PR that would otherwise go to the bots is read in the text it adds to its kit code and
  // SVGs, whatever else it changes: a second bots-only file must not skip the check (#7344
  // Greptile security P2). Text that cannot be read sends the PR to Opus.
  if (reasons.length === 0) {
    const text = (f) => {
      if (whole && Object.prototype.hasOwnProperty.call(whole, f)) {
        return typeof whole[f] === 'string' ? whole[f] : null;
      }
      return typeof added?.[f] === 'string' ? added[f] : null;
    };
    const isRemoved = (f) => Boolean(removed?.[f]);
    const kit = files.filter((f) => isKitCode(f) && !isRemoved(f));
    const kitUnread = kit.filter((f) => text(f) === null);
    const kitLogic = kit.filter((f) => {
      const s = text(f);
      return s !== null && (KIT_LOGIC.test(s) || hasDynamicImportOrRequire(s));
    });
    const svgs = files.filter((f) => /\.svg$/i.test(f) && !isRemoved(f));
    const svgUnread = svgs.filter((f) => text(f) === null);
    const svgActive = svgs.flatMap((f) => {
      const why = text(f) === null ? null : svgUnsafe(text(f));
      return why ? [`${f} (${why})`] : [];
    });
    const styles = files.filter((f) => /\.(?:css|scss)$/i.test(f) && !isRemoved(f));
    const styleUnread = styles.filter((f) => (typeof added?.[f] === 'string' ? added[f] : text(f)) === null);
    const styleActive = styles.flatMap((f) => {
      const s = typeof added?.[f] === 'string' ? added[f] : text(f);
      const why = s === null ? null : styleUnsafe(s);
      return why ? [`${f} (${why})`] : [];
    });
    if (svgUnread.length) reasons.push(`SVG whose added text cannot be read: ${svgUnread.slice(0, 3).join(', ')}`);
    if (svgActive.length) reasons.push(`SVG adding content beyond plain drawing: ${svgActive.slice(0, 3).join(', ')}`);
    if (styleUnread.length) reasons.push(`style file whose added text cannot be read: ${styleUnread.slice(0, 3).join(', ')}`);
    if (styleActive.length) reasons.push(`style file adding @import or non-local url(): ${styleActive.slice(0, 3).join(', ')}`);
    if (kitUnread.length) reasons.push(`UI kit code whose added text cannot be read: ${kitUnread.slice(0, 3).join(', ')}`);
    if (kitLogic.length) {
      reasons.push(`UI kit code adding a request, session, storage, environment or raw HTML use: ${kitLogic.slice(0, 3).join(', ')}`);
    }
    const kitImports = kit.flatMap((f) => {
      const hits = text(f) === null ? [] : kitImportsOutside(f, text(f), (p) => KIT_OPUS.some((g) => rt.matchGlob(g, p)));
      return hits.length ? [`${f} (${hits.slice(0, 2).join(', ')})`] : [];
    });
    if (kitImports.length) reasons.push(`UI kit code importing from outside the UI allowlist: ${kitImports.slice(0, 3).join(', ')}`);
    // A helper inside a test folder may name another one; it is still read for KIT_LOGIC above.
    const kitTestPath = kit.filter((f) => !TEST_FOLDER_PATH.test(f) && text(f) !== null && TEST_FOLDER_PATH.test(text(f)));
    if (kitTestPath.length) reasons.push(`UI kit code naming a test folder: ${kitTestPath.slice(0, 3).join(', ')}`);
  }

  return { route: reasons.length ? 'opus' : 'bots', reasons, files: files.length };
}

function ghApi(path) {
  const r = spawnSync('gh', ['api', path], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return r.status === 0 ? r.stdout : null;
}

/** The lines a GitHub patch adds, without their "+". GitHub's `patch` field holds only `@@` hunks,
 * never a `+++ b/file` header, so every `+` line is kept: dropping lines that start with `+++`
 * hid any added line whose own text starts with `++` from every check that reads this text
 * (#7344 Greptile security P1: `++<script>` in an SVG, `++i, fetch(...)` in kit code). */
export function addedText(patch) {
  return String(patch).split('\n').filter((l) => l.startsWith('+')).map((l) => l.slice(1)).join('\n');
}

/**
 * The PR's changed paths, and the text it adds to each (null when GitHub gives no patch). A
 * rename lists its new path in `filename` and its old one in `previous_filename`; both are
 * kept, so moving a protected file out of its folder does not skip the Opus review
 * (scripts/risk-tier.mjs reads renames the same way). Returns null when a page cannot be read.
 */
export function readFileAtCommit(repo, path, commit, run = ghApi) {
  if (!commit || !/^[0-9a-f]{7,40}$/i.test(commit)) return null;
  const out = run(`repos/${repo}/contents/${path.split('/').map(encodeURIComponent).join('/')}?ref=${commit}`);
  if (out === null) return null;
  try {
    const parsed = JSON.parse(out);
    if (parsed?.encoding !== 'base64' || typeof parsed.content !== 'string') return null;
    const buf = Buffer.from(parsed.content, 'base64');
    if (buf.byteLength > SVG_MAX_ADDED_BYTES) return null;
    return buf.toString('utf8');
  } catch {
    return null;
  }
}

export function prChanges(pr, repo, run = ghApi) {
  const files = new Set();
  const added = {};
  const removed = {};
  for (let page = 1; page <= 4; page += 1) {
    const out = run(`repos/${repo}/pulls/${pr}/files?per_page=100&page=${page}`);
    if (out === null) return null;
    const batch = JSON.parse(out);
    if (!Array.isArray(batch)) return null;
    for (const f of batch) {
      if (typeof f?.filename !== 'string' || !f.filename) return null;
      files.add(f.filename);
      if (f.status === 'removed') removed[f.filename] = true;
      added[f.filename] = typeof f.patch === 'string' ? addedText(f.patch) : (f.status === 'removed' ? '' : null);
      if (typeof f.previous_filename === 'string' && f.previous_filename) {
        files.add(f.previous_filename);
        removed[f.previous_filename] = true;
        added[f.previous_filename] ??= '';
      }
    }
    if (batch.length < 100) return { files: [...files], added, removed };
  }
  return { files: [...files], added, removed }; // 400 or more entries: route() fails closed on the count
}

export function prHeadFiles(pr, repo, run = ghApi) {
  const prOut = run(`repos/${repo}/pulls/${pr}`);
  if (prOut === null) return null;
  let prJson;
  try { prJson = JSON.parse(prOut); } catch { return null; }
  const headSha = prJson?.head?.sha;
  const baseSha = prJson?.base?.sha;
  if (!headSha || !baseSha) return null;
  // Pin file list to compare/<base>...<head> (#7371) when available, else pulls/<pr>/files.
  const cmpOut = run(`repos/${repo}/compare/${baseSha}...${headSha}`);
  let changes = null;
  if (cmpOut !== null) {
    try {
      const cmp = JSON.parse(cmpOut);
      if (Array.isArray(cmp?.files) && cmp.files.length < 300) {
        const files = new Set();
        const added = {};
        const removed = {};
        for (const f of cmp.files) {
          if (typeof f?.filename !== 'string' || !f.filename) return null;
          files.add(f.filename);
          if (f.status === 'removed') removed[f.filename] = true;
          added[f.filename] = typeof f.patch === 'string' ? addedText(f.patch) : (f.status === 'removed' ? '' : null);
          if (typeof f.previous_filename === 'string' && f.previous_filename) {
            files.add(f.previous_filename);
            removed[f.previous_filename] = true;
            added[f.previous_filename] ??= '';
          }
        }
        changes = { files: [...files], added, removed };
      }
    } catch { /* fall back to prChanges */ }
  }
  if (!changes) changes = prChanges(pr, repo, run);
  if (!changes) return null;
  const whole = {};
  for (const f of changes.files) {
    if (changes.removed[f]) continue;
    if (/\.svg$/i.test(f) || isKitCode(f)) {
      whole[f] = readFileAtCommit(repo, f, headSha, run);
    }
  }
  return { ...changes, whole };
}

/** The PR's changed paths only (see prChanges), or null. */
export function prFiles(pr, repo, run = ghApi) {
  return prChanges(pr, repo, run)?.files ?? null;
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
    const changes = args.files ? { files: args.files, added: null, whole: null, removed: null } : prHeadFiles(args.pr, args.repo);
    if (ref) rulesDir = rulesAtRef(args.repoDir, ref);
    result = await route(changes?.files ?? null, rulesDir ?? args.repoDir, {
      added: changes?.added ?? null,
      whole: changes?.whole ?? null,
      removed: changes?.removed ?? null,
    });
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
