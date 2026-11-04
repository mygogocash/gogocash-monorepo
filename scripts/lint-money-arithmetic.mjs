#!/usr/bin/env node
/**
 * Ratchet: flag raw `.reduce` additions over money fields (amount*, payout,
 * satang, balance, cashback, commission, fee) so new code uses
 * `@gogocash/contracts` `sumByCurrency` / `MinorUnits` instead of mixing
 * currencies or satang/THB by accident.
 *
 * Existing findings are grandfathered in `scripts/lint-baselines/money-arithmetic.json`.
 * Protected founder lanes are skipped entirely (no pressure to refactor them):
 *   - apps/api/src/withdraw (and nested)
 *   - any path segment named rewards
 *   - any path segment matching referral
 *   - any path segment matching auto-pick / autopick
 *
 * Usage:
 *   node scripts/lint-money-arithmetic.mjs
 *   node scripts/lint-money-arithmetic.mjs --update-baseline
 *   node scripts/lint-money-arithmetic.mjs apps/api/src
 *   node scripts/lint-money-arithmetic.mjs --no-baseline path/to/fixture.ts
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");
const BASELINE_PATH = path.join(
  REPO_ROOT,
  "scripts/lint-baselines/money-arithmetic.json",
);

const EXTS = new Set([".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs"]);
const SKIP_DIRS = new Set([
  "node_modules",
  ".next",
  "coverage",
  "dist",
  ".turbo",
  "__tests__",
]);
const TEST_FILE = /\.(?:test|spec)\.[cm]?[jt]sx?$/;

/** Money-ish identifiers that must not be raw-summed via `.reduce`. */
const MONEY_FIELD =
  /\b(?:amount(?:_[a-z0-9]+)?|payout|[a-z0-9_]*satang|balance|cashback|commission|fee(?:_[a-z0-9]+)?)\b/i;

/** Addition of a money field inside a reduce callback (single- or multi-line). */
const MONEY_ADD =
  /(?:\+\s*\(?\s*(?:Number\s*\(\s*)?(?:[\w.?[\]]+\.)?(?:amount(?:_[a-z0-9]+)?|payout|[a-z0-9_]*satang|balance|cashback|commission|fee(?:_[a-z0-9]+)?)|\b(?:amount(?:_[a-z0-9]+)?|payout|[a-z0-9_]*satang|balance|cashback|commission|fee(?:_[a-z0-9]+)?)\s*\+)/i;

const DEFAULT_ROOTS = ["apps/api/src", "apps/admin/src"];

/**
 * Path segments that this ratchet must never scan. Founder-locked money
 * paths stay Draft-only for call-site migration; enforcing here would force
 * a mass refactor of protected code.
 */
export function isProtectedPath(relPosix) {
  const parts = relPosix.split("/");
  if (parts.includes("withdraw")) return true;
  if (parts.includes("rewards")) return true;
  if (parts.some((p) => /referral/i.test(p))) return true;
  if (parts.some((p) => /auto-?pick/i.test(p))) return true;
  return false;
}

function toPosix(p) {
  return p.split(path.sep).join("/");
}

function walk(dir, files = []) {
  if (!fs.existsSync(dir)) return files;
  const st = fs.statSync(dir);
  if (st.isFile()) {
    if (EXTS.has(path.extname(dir)) && !TEST_FILE.test(dir)) files.push(dir);
    return files;
  }
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(ent.name)) continue;
    const full = path.join(dir, ent.name);
    const rel = toPosix(path.relative(REPO_ROOT, full));
    if (ent.isDirectory()) {
      if (isProtectedPath(rel)) continue;
      walk(full, files);
    } else if (EXTS.has(path.extname(ent.name)) && !TEST_FILE.test(ent.name)) {
      if (!isProtectedPath(rel)) files.push(full);
    }
  }
  return files;
}

function maskComments(text) {
  return text.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, (match) =>
    match.replace(/[^\n]/g, " "),
  );
}

function lineOf(text, index) {
  let line = 1;
  for (let i = 0; i < index; i += 1) if (text[i] === "\n") line += 1;
  return line;
}

/**
 * Extract `.reduce(...)` call bodies with balanced parentheses, starting at
 * the `(` after `reduce`. Returns { index, body } where index is the `.` of
 * `.reduce`.
 */
export function extractReduceCalls(text) {
  const calls = [];
  const re = /\.reduce\s*\(/g;
  for (let m; (m = re.exec(text));) {
    const open = m.index + m[0].length - 1;
    let depth = 0;
    let i = open;
    for (; i < text.length; i += 1) {
      const ch = text[i];
      if (ch === "(") depth += 1;
      else if (ch === ")") {
        depth -= 1;
        if (depth === 0) {
          i += 1;
          break;
        }
      } else if (ch === "'" || ch === '"' || ch === "`") {
        const quote = ch;
        i += 1;
        while (i < text.length) {
          if (text[i] === "\\") {
            i += 2;
            continue;
          }
          if (text[i] === quote) break;
          i += 1;
        }
      }
    }
    const body = text.slice(open, i);
    calls.push({ index: m.index, body });
  }
  return calls;
}

function isMoneyReduceBody(body) {
  if (!MONEY_FIELD.test(body)) return false;
  if (MONEY_ADD.test(body)) return true;
  // Currency-map style: `amount: (acc[c]?.amount || 0) + (balance.amount || 0)`
  if (/amount\s*:\s*[\s\S]{0,120}\+/i.test(body) && /amount/i.test(body)) {
    return true;
  }
  return false;
}

export function findingsInSource(source, relFile) {
  const text = maskComments(source);
  const findings = [];
  for (const call of extractReduceCalls(text)) {
    if (!isMoneyReduceBody(call.body)) continue;
    findings.push({
      file: relFile,
      line: lineOf(text, call.index),
      rule: "no-raw-money-reduce",
      snippet: call.body.replace(/\s+/g, " ").trim().slice(0, 140),
    });
  }
  return findings;
}

function findingsFor(file) {
  const rel = toPosix(path.relative(REPO_ROOT, file));
  const raw = fs.readFileSync(file, "utf8");
  return findingsInSource(raw, rel);
}

/**
 * Baseline keys ignore line numbers so an unrelated edit above a finding
 * does not resurrect it as "new". Identity is file + rule + snippet hash.
 */
function stableFingerprint(finding) {
  const snippet = (finding.snippet ?? "").slice(0, 80);
  return `${finding.file} ${finding.rule} ${snippet}`;
}

function countByFingerprint(entries, keyFn) {
  const counts = new Map();
  for (const entry of entries) {
    const key = keyFn(entry);
    counts.set(key, (counts.get(key) ?? 0) + (entry.count ?? 1));
  }
  return counts;
}

function readBaseline() {
  if (!fs.existsSync(BASELINE_PATH)) return null;
  return JSON.parse(fs.readFileSync(BASELINE_PATH, "utf8"));
}

export function collectFindings(roots = DEFAULT_ROOTS) {
  const absRoots = roots.map((r) =>
    path.isAbsolute(r) ? r : path.join(REPO_ROOT, r),
  );
  const files = absRoots.flatMap((root) => walk(root));
  return { files, found: files.flatMap((file) => findingsFor(file)) };
}

function main(argv = process.argv.slice(2)) {
  const updating = argv.includes("--update-baseline");
  const noBaseline = argv.includes("--no-baseline");
  const targets = argv.filter(
    (arg) => arg !== "--update-baseline" && arg !== "--no-baseline",
  );
  const roots = targets.length > 0 ? targets : DEFAULT_ROOTS;
  const { files, found } = collectFindings(roots);

  if (updating) {
    const tally = new Map();
    for (const f of found) {
      const key = stableFingerprint(f);
      const entry = tally.get(key);
      if (entry) entry.count += 1;
      else
        tally.set(key, {
          file: f.file,
          rule: f.rule,
          snippet: f.snippet,
          count: 1,
        });
    }
    const entries = [...tally.values()].sort((a, b) =>
      `${a.file}${a.snippet}`.localeCompare(`${b.file}${b.snippet}`),
    );
    fs.mkdirSync(path.dirname(BASELINE_PATH), { recursive: true });
    fs.writeFileSync(
      BASELINE_PATH,
      `${JSON.stringify({ findings: entries }, null, 2)}\n`,
    );
    const total = entries.reduce((sum, e) => sum + e.count, 0);
    console.log(
      `lint-money-arithmetic: baseline written with ${total} known finding(s) ` +
        `across ${entries.length} fingerprint(s).`,
    );
    return 0;
  }

  // Fixtures pass `--no-baseline`. Scoped package lint scripts still use the
  // baseline so grandfathered call sites do not fail CI.
  const baseline = noBaseline ? null : readBaseline();
  const known = countByFingerprint(baseline?.findings ?? [], stableFingerprint);

  const unknown = [];
  const seen = new Map();
  for (const finding of found) {
    const key = stableFingerprint(finding);
    const soFar = (seen.get(key) ?? 0) + 1;
    seen.set(key, soFar);
    if (soFar > (known.get(key) ?? 0)) unknown.push(finding);
  }

  const stale = [];
  // Stale checks only on the full default tree so a scoped apps/api run does
  // not treat apps/admin baseline rows as fixed.
  const checkStale = !noBaseline && targets.length === 0;
  if (checkStale) {
    for (const [key, count] of known) {
      const remaining = count - (seen.get(key) ?? 0);
      if (remaining > 0) {
        stale.push({ key, remaining });
      }
    }
  }

  if (unknown.length > 0) {
    console.error("\nRaw money-field .reduce additions (use sumByCurrency / MinorUnits):\n");
    for (const f of unknown) {
      console.error(`  ${f.file}:${f.line}  ${f.rule}`);
      console.error(`      ${f.snippet}`);
    }
    console.error(
      `\n${unknown.length} new finding(s).\n` +
        "Prefer `@gogocash/contracts` sumByCurrency / MinorUnits.\n" +
        "Suppress only with an intentional migration PR that shrinks the baseline.\n",
    );
    return 1;
  }

  if (stale.length > 0) {
    console.error("\nBaseline entries that no longer match anything:\n");
    for (const s of stale) {
      console.error(`  ${s.key}  x${s.remaining}`);
    }
    console.error(
      `\n${stale.length} stale baseline entr(y/ies).\n` +
        "Run `node scripts/lint-money-arithmetic.mjs --update-baseline` and commit the smaller baseline.\n",
    );
    return 1;
  }

  const carried = (baseline?.findings ?? []).reduce(
    (sum, e) => sum + (e.count ?? 1),
    0,
  );
  console.log(
    `lint-money-arithmetic: ${files.length} file(s) clean` +
      (carried > 0 ? `, ${carried} known finding(s) still to migrate.` : "."),
  );
  return 0;
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  process.exit(main());
}
