#!/usr/bin/env node
/**
 * Fails the build when a redesign page rounds money, a redesign test builds
 * its own QueryClient, or a redesign page formats a date in the viewer's time
 * zone. These were the review findings that kept coming back on the admin
 * redesign v2 pages (#5307): every page failed its first fresh review, and
 * these three classes alone sent PRs back for another round. The rules live in
 * `redesign-guards.mjs`; this file is the whole-tree gate over `src/redesign`.
 *
 * A sibling of `check-control-system.mjs` in every respect: the same walk,
 * comment masking, suppression window, fingerprint baseline and output shape,
 * so a reviewer reads one house style.
 *
 * WHY A BASELINE. The redesign already holds findings that predate this gate,
 * and fixing each one changes what a page shows or how its test behaves, which
 * is review work of its own. So individual findings are pinned by fingerprint
 * (file + rule + the call's text, no line number). A file with a known finding
 * is still gated on every other call, and a second copy of a known call still
 * fails, because the baseline records how many were known. Fixing one makes its
 * entry stale, and a stale entry fails too, so the baseline only shrinks.
 *
 * Suppress a finding with a `guard-ok:` comment on the same line or within the
 * five lines above, and say WHY. Suppression is for a permanently correct
 * exception; the baseline is for "not fixed yet".
 *
 * Usage: node scripts/check-redesign-guards.mjs [paths...]  (default: src/redesign)
 *        node scripts/check-redesign-guards.mjs --update-baseline
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { redesignGuardFindings } from "./redesign-guards.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const adminRoot = path.join(__dirname, "..");
const BASELINE_PATH = path.join(__dirname, "redesign-guards-baseline.json");
const DEFAULT_ROOT = "src/redesign";

const EXTS = new Set([".ts", ".tsx"]);
const SKIP_DIRS = new Set(["node_modules", ".next", "coverage", "dist"]);
const SUPPRESS_LOOKBEHIND = 6; // the line itself plus five above

function walk(dir, files = []) {
  if (!fs.existsSync(dir)) return files;
  if (fs.statSync(dir).isFile()) {
    if (EXTS.has(path.extname(dir))) files.push(dir);
    return files;
  }
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(ent.name)) continue;
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) walk(full, files);
    else if (EXTS.has(path.extname(ent.name))) files.push(full);
  }
  return files;
}

/**
 * Blanks out comment bodies while preserving every byte offset and newline, so
 * line numbers stay exact and a doc comment that quotes `toFixed(2)` in prose
 * is not reported as code.
 */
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

function isSuppressed(lines, lineNumber) {
  const first = Math.max(0, lineNumber - SUPPRESS_LOOKBEHIND);
  for (let i = lineNumber - 1; i >= first; i -= 1) {
    if (lines[i]?.includes("guard-ok:")) return true;
  }
  return false;
}

function findingsFor(file) {
  const raw = fs.readFileSync(file, "utf8");
  const text = maskComments(raw);
  const lines = raw.split("\n");
  const relFile = path.relative(adminRoot, file).split(path.sep).join("/");
  const findings = [];
  for (const finding of redesignGuardFindings(text, relFile)) {
    const line = lineOf(text, finding.index);
    if (isSuppressed(lines, line)) continue;
    findings.push({
      file: relFile,
      line,
      rule: finding.rule,
      token: finding.token,
      use: finding.use,
    });
  }
  return findings;
}

/**
 * A finding's identity, deliberately excluding the line number: an unrelated
 * edit further up a file must not resurrect every finding below it as "new".
 */
function fingerprint(finding) {
  return `${finding.file}\u0000${finding.rule}\u0000${finding.token}`;
}

function countByFingerprint(entries) {
  const counts = new Map();
  for (const entry of entries) {
    const key = fingerprint(entry);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

function readBaseline() {
  if (!fs.existsSync(BASELINE_PATH)) return null;
  return JSON.parse(fs.readFileSync(BASELINE_PATH, "utf8"));
}

const argv = process.argv.slice(2);
const updating = argv.includes("--update-baseline");
const targets = argv.filter((arg) => arg !== "--update-baseline");
const roots = (targets.length > 0 ? targets : [DEFAULT_ROOT]).map((t) =>
  path.isAbsolute(t) ? t : path.join(adminRoot, t),
);

const files = roots.flatMap((root) => walk(root));
const found = files.flatMap((file) => findingsFor(file));

if (updating) {
  if (targets.length > 0) {
    console.error(
      "check-redesign-guards: --update-baseline runs on the whole tree only.",
    );
    process.exit(2);
  }
  const entries = found
    .map((f) => ({ file: f.file, rule: f.rule, token: f.token }))
    .sort((a, b) => fingerprint(a).localeCompare(fingerprint(b)));
  fs.writeFileSync(
    BASELINE_PATH,
    `${JSON.stringify({ findings: entries }, null, 2)}\n`,
  );
  console.log(
    `check-redesign-guards: baseline written with ${entries.length} known finding(s).`,
  );
  process.exit(0);
}

/**
 * Only the whole-tree run consults the baseline. A run over explicit paths,
 * which is how the meta-test drives this script, reports everything it sees,
 * because a fixture's whole purpose is to be a violation.
 */
const baseline = targets.length > 0 ? null : readBaseline();
const known = countByFingerprint(baseline?.findings ?? []);

const unknown = [];
const seen = new Map();
for (const finding of found) {
  const key = fingerprint(finding);
  const soFar = (seen.get(key) ?? 0) + 1;
  seen.set(key, soFar);
  if (soFar > (known.get(key) ?? 0)) unknown.push(finding);
}

/**
 * Baseline entries with nothing left to match were fixed. Reported as a
 * failure so the baseline shrinks with the work instead of quietly outliving it.
 */
const stale = [];
for (const [key, count] of known) {
  const remaining = count - (seen.get(key) ?? 0);
  if (remaining > 0) {
    const [file, rule, token] = key.split("\u0000");
    stale.push({ file, rule, token, remaining });
  }
}

if (unknown.length > 0) {
  console.error("\nRedesign review findings caught before review:\n");
  for (const f of unknown) {
    console.error(
      `  ${f.file}:${f.line}  ${f.rule.toUpperCase()}  ::  ${f.token}`,
    );
    console.error(`      use ${f.use}`);
  }
  const fileCount = new Set(unknown.map((f) => f.file)).size;
  console.error(
    `\n${unknown.length} finding(s) in ${fileCount} file(s).\n` +
      "Money is cut, never rounded (#3106); tests use the app's query client; dates are Bangkok's.\n" +
      "Or add a `guard-ok:` comment on/above the line explaining why it is correct.\n",
  );
  process.exit(1);
}

if (stale.length > 0) {
  console.error("\nBaseline entries that no longer match anything:\n");
  for (const s of stale) {
    console.error(`  ${s.file}  ${s.rule}  ::  ${s.token}  x${s.remaining}`);
  }
  console.error(
    `\n${stale.length} stale baseline entr(y/ies).\n` +
      "These were fixed. Run `npm run lint:redesign-guards -- --update-baseline`\n" +
      "and commit the smaller baseline alongside the fix.\n",
  );
  process.exit(1);
}

const carried = baseline?.findings?.length ?? 0;
console.log(
  `check-redesign-guards: ${files.length} file(s) clean` +
    (carried > 0 ? `, ${carried} known finding(s) still to fix.` : "."),
);
