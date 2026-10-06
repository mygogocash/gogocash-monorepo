// Anchor and redaction guard for docs/migration (#3048).
//
// WHY: every migration issue cites docs/migration/zero-loss-plan.md and
// approved-program.md by section. check-markdown-links.mjs proves the target
// FILE exists but drops the `#fragment`, so a renamed heading silently breaks
// every "approved §4" link. And both docs were committed with sensitive
// passages moved to the private risk register; nothing else stops a later edit
// from pasting a hostname or an exposure description back in.
//
// Four checks, all read from git's index like check-markdown-links.mjs:
//   1. ANCHORS. Every link in a tracked docs/migration/**/*.md whose target has
//      a `#fragment` must land on a heading slug (GitHub's rules) or an explicit
//      `<a id>` in the target. Scoped to links FROM docs/migration, so legacy
//      docs elsewhere cannot fail this gate.
//   2. REDACTION. The two plan docs, the data inventory (#3028), the D4-P
//      preview checklist and the D4-P run runbook (#3014) must not contain
//      URLs, hostnames on the TLD allowlist below, host:port pairs, IPs,
//      emails, 32-hex and Neon ids, reference variables, local paths, the
//      held v2 plan, or the exposure wording the issue lists. Literal tokens
//      (a bucket name, a Neon project that shares a person's name) are
//      matched by the SHA-256 of each lowercased word, so this file never
//      re-commits them. It is a deny-list of known shapes, not a proof: new
//      evidence still gets a human review.
//   3. INDEX. docs/migration/README.md links every redacted doc.
//   4. VENDOR CLI. In every tracked docs/migration/**/*.md, a fenced block
//      (blockquoted ones included) with a line that invokes `pscale` or
//      `neonctl` as a command, outside a shell comment, must contain the word
//      UNVERIFIED. Neither CLI is installed where these checklists are
//      written, so its flags are a guess until the founder reads its
//      `--help`; the block has to say so. Signed ledger entries
//      (docs/migration/ledger/entries/) are exempt: they record the command
//      the founder actually ran, which is evidence, not an instruction.
//
// Findings name the file, the line and the rule, never the matched text: the
// gate runs in CI, and a hit is by definition something that must not be
// logged.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';

const ROOT_DIR = 'docs/migration';
const INDEX = `${ROOT_DIR}/README.md`;
/** Signed ledger entries: evidence of what ran, outside the vendor CLI rule. */
const LEDGER_ENTRIES = `${ROOT_DIR}/ledger/entries/`;
/**
 * The two committed plans every migration issue cites, the inventory of every
 * store that holds personal data (#3028), and the D4-P preview checklist and
 * run runbook (#3014), which describe how the preview database and the
 * preview services are reached and run.
 */
const REDACTED_DOCS = [
  `${ROOT_DIR}/zero-loss-plan.md`,
  `${ROOT_DIR}/approved-program.md`,
  `${ROOT_DIR}/data-inventory.md`,
  `${ROOT_DIR}/d4p-preview-checklist.md`,
  `${ROOT_DIR}/d4p-run-runbook.md`,
];

/**
 * Wording the #3048 review must see before it is committed. The one reviewed
 * control statement that uses the word is allowed verbatim.
 */
const EXPOSURE_WORDING =
  /public|0\.0\.0\.0|fails? open|accepted risk|takeover|open proxy|guessable|likely root/i;
const REVIEWED_PHRASES = [/no public domain/gi];

// A TLD allowlist, not every TLD: the plans are full of dotted code names
// (`sync.ownership`, `rs.initiate`) that a generic last label would flag. `sh`
// is left out because script names (`mongo-r2-backup.sh`) share the suffix.
// A listed label followed by a file extension (`tsconfig.app.json`) is a file;
// followed by anything else (`x.co.uk`) it is still a host.
const TLDS = 'com|co|net|org|io|dev|app|internal|cloud|ai|tech|th';
const FILE_EXT =
  'ts|tsx|js|jsx|mjs|cjs|json|jsonc|ya?ml|md|mdx|sh|py|sql|toml|txt|lock|css|html|env|conf|template|ini|cfg|xml|csv|log';
const HOSTNAME = new RegExp(
  `\\b(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\\.)+(?:${TLDS})\\b(?!\\.(?:${FILE_EXT})\\b)(?!-)`,
  'i',
);
const CITED_FILE = new RegExp(`\\.(?:${FILE_EXT})$`);
// Lowercase `host:port`, so camelCase keys (`{minRetentionHours:72}`) and
// times (`03:30`) never match. A path before it (`.githooks/pre-push:283`) or a
// file extension (`user.service.ts:1729`) makes it a code citation. A bare
// label needs a 4-5 digit port, so image tags (`postgres:18`) and keys
// (`limit:200`) pass while `mongo-preview:27017` does not.
const HOST_PORT = /(?<![\w./-])([a-z][a-z0-9-]*(?:\.[a-z0-9-]+)*):(\d{2,5})(?![\w:]|\.\d)/g;
function hasHostPort(line) {
  for (const [, host, port] of line.matchAll(HOST_PORT)) {
    if (CITED_FILE.test(host)) continue;
    if (host.includes('.') || port.length >= 4) return true;
  }
  return false;
}
const RULES = [
  ['exposure-wording', (line) => EXPOSURE_WORDING.test(stripReviewed(line))],
  ['railway-host', (line) => /railway\.(?:app|internal)/i.test(line)],
  ['url', (line) => /\b[a-z][a-z0-9+.-]*:\/\/|\bwww\./i.test(line)],
  ['hostname', (line) => HOSTNAME.test(line)],
  // Bare host labels: the beta, staging and BFF API hosts, and the media hosts.
  ['host-label', (line) => /\bapi-(?:beta|staging|bff-preview)\b|\bmedia\*?\.[a-z]/i.test(line)],
  ['ip-address', (line) => /\b\d{1,3}(?:\.\d{1,3}){3}\b|\blocalhost\b/i.test(line)],
  ['email', (line) => /[a-z0-9._%+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}\b/i.test(line)],
  // Railway's `${{Service.VAR}}` binding names the principal a service runs as.
  ['reference-variable', (line) => /\$\{\{/.test(line)],
  ['template-user', (line) => /template user/i.test(line)],
  ['local-path', (line) => /~\/\.claude|\/Users\//.test(line)],
  ['v2-appendix', (line) => /v2 appendix/i.test(line)],
  ['plan-v2-heading', (line) => /^#+\s+Plan v2\b/i.test(line)],
  [
    'credential',
    (line) =>
      /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_\w{20,}|AKIA[0-9A-Z]{16}|sk_live_\w+|eyJ[\w-]{10,}\.[\w-]{10,})|-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(
        line,
      ),
  ],
  [
    'uuid',
    (line) => /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i.test(line),
  ],
  ['host-port', hasHostPort],
  // Cloudflare account and zone ids. Git SHAs are 40 hex and do not match.
  ['hex-id', (line) => /\b[0-9a-f]{32}\b/i.test(line)],
  // Neon endpoint/branch ids (`ep-…-a1b2c3d4`, `br-…`) and project ids
  // (`adjective-noun-12345678`). Exactly two words before the digits, so dated
  // slugs like `activate-current-quest-20260728` are not project ids.
  [
    'neon-id',
    (line) =>
      /\b(?:ep|br)(?:-[a-z]+)+-(?=[a-z0-9]{6,}\b)[a-z0-9]*\d[a-z0-9]*\b/i.test(line) ||
      /(?<![\w-])[a-z]+-[a-z]+-\d{6,8}(?![\w-])/i.test(line),
  ],
  ['denied-token', (line) => wordHashes(line).some((hash) => DENIED_SHA256.has(hash))],
];

/**
 * SHA-256 of lowercased tokens moved to the private risk register: the Mongo
 * backup bucket, the two planned private buckets, and the other Neon project's
 * name. MIGRATION_DOCS_DENY_SHA256 (comma-separated) can only add to the list.
 */
const DENIED_SHA256 = new Set([
  '6fb0380e1e12a8f347eca853a0616a49ebf33092015c9ead92ca44b52916c3fe',
  '6ac1ada1639e36eb9e772f9af2ff9dfcfc8454c504de88077a47626f1f29bd65',
  '5052b18396349b879d0cba51c408a9fbcc9e99e842bbbd1d69e12757cdcfeacb',
  '6a8f5ed1455fd5be8087f8e84368427c7000e4df681178b06cff65848f258ef1',
  ...(process.env.MIGRATION_DOCS_DENY_SHA256 ?? '')
    .split(',')
    .map((hash) => hash.trim().toLowerCase())
    .filter(Boolean),
]);

function stripReviewed(line) {
  return REVIEWED_PHRASES.reduce((out, phrase) => out.replace(phrase, ''), line);
}

/** Hashes of every word, both whole (`a-b-c`) and split on `-`/`_`. */
function wordHashes(line) {
  const words = new Set();
  for (const [word] of line.toLowerCase().matchAll(/[a-z0-9]+(?:[-_][a-z0-9]+)*/g)) {
    words.add(word);
    for (const part of word.split(/[-_]/)) words.add(part);
  }
  return [...words].map((word) => createHash('sha256').update(word).digest('hex'));
}

const FENCE = /^```[\s\S]*?^```/gm;
const INLINE_CODE = /`[^`\n]*`/g;
const LINK = /\[[^\]]*\]\(\s*(<[^>]*>|[^)\s]+)/g;
const EXTERNAL = /^[a-z][a-z0-9+.-]*:/i;

/** Blank out fenced blocks and code spans, keeping line numbers intact. */
function prose(body) {
  const blank = (text) => text.replace(/[^\n]/g, ' ');
  return body.replace(FENCE, blank).replace(INLINE_CODE, blank);
}

/** `text` without its first `depth` blockquote markers (`>` and one space). */
function unquote(text, depth) {
  let rest = text;
  for (let level = 0; level < depth; level += 1) {
    const marker = /^[ \t]*>[ \t]?/.exec(rest);
    if (marker === null) break;
    rest = rest.slice(marker[0].length);
  }
  return rest;
}

/**
 * Fenced blocks as arrays of `{ number, text }` lines, fence lines excluded.
 * Line-based rather than FENCE so that a fence inside a list item (indented),
 * a tilde fence and a fence inside a blockquote count too, and an unclosed
 * fence runs to the end of the file, as CommonMark renders it. Inside a
 * blockquoted fence, each line loses the opener's blockquote markers.
 */
function fencedBlocks(body) {
  const blocks = [];
  let open = null;
  body.split('\n').forEach((text, index) => {
    if (open === null) {
      const fence = /^[ \t]*((?:>[ \t]?)*)[ \t]*(`{3,}|~{3,})/.exec(text);
      if (fence) {
        open = { marker: fence[2], depth: (fence[1].match(/>/g) ?? []).length, lines: [] };
      }
      return;
    }
    const line = unquote(text, open.depth);
    const close = /^[ \t]*(`{3,}|~{3,})[ \t]*$/.exec(line);
    if (close && close[1][0] === open.marker[0] && close[1].length >= open.marker.length) {
      blocks.push(open.lines);
      open = null;
      return;
    }
    open.lines.push({ number: index + 1, text: line });
  });
  if (open !== null) blocks.push(open.lines);
  return blocks;
}

// `pscale` or `neonctl` in a command position: the start of the line (after
// an optional `$ ` prompt) or after a shell operator or `$(`, then any run of
// shell keywords (`if`, `then`, `!`, `{` and the like), prefix commands with
// their option words (`sudo -E`, `env -i`, `xargs -n1`) or package runners
// (`npx -y`, `pnpm dlx`, `npm exec --`), and `NAME=value` assignments. An
// argument (`echo then pscale`), a path (`docs/pscale-notes`) or a word in a
// sentence is not a command.
const VENDOR_CLI =
  /(?:^\s*(?:\$\s+)?|[|;&(`]\s*)(?:(?:if|elif|while|until|then|do|else|!|\{)\s+|(?:sudo|exec|time|command|env|xargs|nohup|npx|bunx|pnpm\s+dlx|yarn\s+dlx|npm\s+exec)(?:\s+-\S+)*\s+|[A-Za-z_]\w*=\S*\s+)*(?:pscale|neonctl)(?![\w./-])/;

/**
 * `text` up to its shell comment. A `#` starts a comment only at the start of
 * a word and outside quotes, so `echo "step #1"; pscale ...` keeps its command.
 */
function withoutComment(text) {
  let quote = null;
  for (let at = 0; at < text.length; at += 1) {
    const char = text[at];
    if (quote === "'") {
      if (char === "'") quote = null;
    } else if (char === '\\') {
      at += 1;
    } else if (quote === '"') {
      if (char === '"') quote = null;
    } else if (char === "'" || char === '"') {
      quote = char;
    } else if (char === '#' && (at === 0 || /[\s;&|()]/.test(text[at - 1]))) {
      return text.slice(0, at);
    }
  }
  return text;
}

/** Whether a line in a fenced block runs a vendor CLI; shell comments do not. */
function invokesVendorCli(text) {
  return VENDOR_CLI.test(withoutComment(text));
}

/** Heading slugs the way GitHub renders them, plus explicit `<a id|name>`. */
function anchorsOf(body) {
  const anchors = new Set();
  const seen = new Map();
  const text = body.replace(FENCE, '');
  for (const [, heading] of text.matchAll(/^#{1,6}[ \t]+(.+?)[ \t#]*$/gm)) {
    const base = heading
      .replace(/<[^>]*>/g, '')
      .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
      .toLowerCase()
      .replace(/[^\p{L}\p{M}\p{N}\p{Pc}\- ]/gu, '')
      .replace(/ /g, '-');
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    anchors.add(count === 0 ? base : `${base}-${count}`);
  }
  for (const [, id] of text.matchAll(/<a\s+(?:id|name)="([^"]+)"/g)) anchors.add(id);
  return anchors;
}

const tracked = execFileSync('git', ['ls-files', '-z', '--', ROOT_DIR], { encoding: 'utf8' })
  .split('\0')
  .filter((file) => file.endsWith('.md'))
  .filter((file) => existsSync(file))
  .sort();

const findings = [];
const anchorCache = new Map();
const anchorsFor = (file) => {
  if (!anchorCache.has(file)) anchorCache.set(file, anchorsOf(readFileSync(file, 'utf8')));
  return anchorCache.get(file);
};

for (const file of tracked) {
  const lines = prose(readFileSync(file, 'utf8')).split('\n');
  lines.forEach((line, index) => {
    for (const match of line.matchAll(LINK)) {
      let target = match[1].trim();
      if (target.startsWith('<') && target.endsWith('>')) target = target.slice(1, -1).trim();
      if (EXTERNAL.test(target) || !target.includes('#')) continue;
      const hash = target.indexOf('#');
      const bare = target.slice(0, hash);
      const fragment = target.slice(hash + 1);
      const resolved = bare === '' ? file : path.normalize(path.join(path.dirname(file), bare));
      if (!existsSync(resolved)) {
        findings.push(`${file}:${index + 1}: missing target "${target}"`);
        continue;
      }
      if (!resolved.endsWith('.md')) continue;
      const anchors = anchorsFor(resolved);
      let decoded = fragment;
      try {
        decoded = decodeURIComponent(fragment);
      } catch {
        // A malformed escape cannot match a heading; report it as missing.
      }
      if (!anchors.has(fragment) && !anchors.has(decoded)) {
        findings.push(`${file}:${index + 1}: missing anchor "${target}"`);
      }
    }
  });
}

for (const file of REDACTED_DOCS) {
  if (!tracked.includes(file)) continue;
  readFileSync(file, 'utf8')
    .split('\n')
    .forEach((line, index) => {
      for (const [rule, hits] of RULES) {
        if (hits(line)) findings.push(`${file}:${index + 1}: redaction rule "${rule}"`);
      }
    });
}

if (tracked.includes(INDEX)) {
  const linked = new Set();
  for (const [, target] of prose(readFileSync(INDEX, 'utf8')).matchAll(LINK)) {
    linked.add(path.normalize(path.join(ROOT_DIR, target.split('#')[0])));
  }
  for (const file of REDACTED_DOCS) {
    if (tracked.includes(file) && !linked.has(file)) {
      findings.push(`${INDEX} does not link ./${path.basename(file)}`);
    }
  }
}

for (const file of tracked) {
  if (file.startsWith(LEDGER_ENTRIES)) continue;
  for (const block of fencedBlocks(readFileSync(file, 'utf8'))) {
    if (block.some(({ text }) => /\bUNVERIFIED\b/.test(text))) continue;
    for (const { number, text } of block) {
      if (invokesVendorCli(text)) findings.push(`${file}:${number}: vendor CLI rule "vendor-cli"`);
    }
  }
}

if (findings.length > 0) {
  for (const line of findings) console.error(`[migration-docs] ${line}`);
  console.error(`[migration-docs] ${findings.length} finding(s) in ${tracked.length} docs`);
  console.error(
    '[migration-docs] Redaction hits belong in the private risk register; link anchors must exist.',
  );
  console.error('[migration-docs] A fenced block that runs pscale or neonctl must say UNVERIFIED.');
  process.exit(1);
}

console.log(
  `[migration-docs] ${tracked.length} docs, anchors resolve, no redaction or vendor CLI findings`,
);
