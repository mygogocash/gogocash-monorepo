#!/usr/bin/env node
/**
 * Fails the build when text wears a size or a colour that is not in the admin
 * design set. The set lives in `src/lib/adminDesignSet.ts` for people and in
 * `design-set.mjs` for this script; a test pins the two together.
 *
 * Deliberately a sibling of `check-control-system.mjs` and `check-dark-pairs.mjs`
 * in every respect — same walk, same comment masking, same chunk scoping, same
 * suppression window, same baseline mechanics, same output shape — so a reviewer
 * reads one house style rather than three.
 *
 * WHY A BASELINE. The census that started this work counted fifteen text sizes
 * written twenty-three ways and 142 text colours across the admin. A gate that
 * simply failed could not land until every screen was converted, and that
 * conversion is deliberately spread over a dozen reviewable rounds. So this pins
 * individual findings by fingerprint (file + rule + token). A file with a known
 * `text-sm` is still gated on every other rule, and a SECOND, different off-set
 * value appearing in it still fails, because the baseline records how many were
 * known. Each conversion round deletes entries, so the baseline is the worklist,
 * the progress bar, and the thing stopping new drift, all at once. When it
 * reaches zero it is deleted and this gate becomes absolute.
 *
 * Known false negatives, accepted, and the same set the sibling gates accept:
 * class names assembled from variables, and anything in `.css`.
 *
 * Suppress a finding with a `design-ok:` comment on the same line or within the
 * five lines above, and say WHY. Suppression is for a permanently correct
 * exception; the baseline is for "not converted yet". Do not use one for the
 * other.
 *
 * Usage: node scripts/check-design-set.mjs [paths...]   (default: src)
 *        node scripts/check-design-set.mjs --update-baseline
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { designSetChunks } from "./design-set.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const adminRoot = path.join(__dirname, "..");
const BASELINE_PATH = path.join(__dirname, "design-set-baseline.json");

const EXTS = new Set([".ts", ".tsx"]);
const SKIP_DIRS = new Set([
  "node_modules",
  ".next",
  "coverage",
  "dist",
  "__tests__",
]);

/**
 * Tests never render shipped UI, and they legitimately quote class names as
 * assertion data. Fixture paths passed explicitly on argv are still scanned,
 * which is how the meta-test drives this script.
 */
const TEST_FILE = /\.(?:test|spec)\.[cm]?tsx?$/;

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
    else if (EXTS.has(path.extname(ent.name)) && !TEST_FILE.test(ent.name)) {
      files.push(full);
    }
  }
  return files;
}

/**
 * Comment masking, chunk extraction and the `design-ok:` window live in
 * `designSetChunks` (design-set.mjs), which the token audit calls too.
 */
function findingsFor(file) {
  const raw = fs.readFileSync(file, "utf8");
  const findings = [];

  for (const chunk of designSetChunks(raw, { file })) {
    for (const violation of chunk.violations) {
      findings.push({
        file: path.relative(adminRoot, file),
        line: chunk.line,
        token: violation.token,
        rule: violation.rule,
        use: violation.use,
        chunk: chunk.value.replace(/\s+/g, " ").trim().slice(0, 120),
      });
    }
  }
  return findings;
}

/**
 * A finding's identity, deliberately excluding the line number: an unrelated
 * edit further up a file must not resurrect every finding below it as "new".
 */
function fingerprint(finding) {
  return `${finding.file} ${finding.rule} ${finding.token}`;
}

/**
 * How many of each fingerprint the baseline knows about.
 *
 * The sibling gates record one entry per occurrence. This set is twenty-five
 * times larger — 5,292 occurrences over 1,400 fingerprints — so entries carry an
 * explicit `count` instead, which is the same information at a third of the
 * bytes and makes a conversion round's diff readable.
 */
function countByFingerprint(entries) {
  const counts = new Map();
  for (const entry of entries) {
    const key = fingerprint(entry);
    counts.set(key, (counts.get(key) ?? 0) + (entry.count ?? 1));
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
const roots = (targets.length > 0 ? targets : ["src"]).map((t) =>
  path.isAbsolute(t) ? t : path.join(adminRoot, t),
);

const files = roots.flatMap((root) => walk(root));
const found = files.flatMap((file) => findingsFor(file));

if (updating) {
  const tally = new Map();
  for (const f of found) {
    const key = fingerprint(f);
    const entry = tally.get(key);
    if (entry) entry.count += 1;
    else
      tally.set(key, { file: f.file, rule: f.rule, token: f.token, count: 1 });
  }
  const entries = [...tally.values()].sort((a, b) =>
    `${a.file}${a.rule}${a.token}`.localeCompare(
      `${b.file}${b.rule}${b.token}`,
    ),
  );
  const total = entries.reduce((sum, e) => sum + e.count, 0);
  fs.writeFileSync(
    BASELINE_PATH,
    `${JSON.stringify({ findings: entries }, null, 2)}\n`,
  );
  console.log(
    `check-design-set: baseline written with ${total} known finding(s) ` +
      `across ${entries.length} fingerprint(s).`,
  );
  process.exit(0);
}

/**
 * Only the whole-tree run consults the baseline. A run over explicit paths —
 * which is how the meta-test drives this script — reports everything it sees,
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
 * Baseline entries with nothing left to match are fixed findings still being
 * carried. Reported as a failure so the baseline shrinks with the work instead
 * of quietly outliving it.
 */
const stale = [];
for (const [key, count] of known) {
  const remaining = count - (seen.get(key) ?? 0);
  if (remaining > 0) {
    const [file, rule, token] = key.split(" ");
    stale.push({ file, rule, token, remaining });
  }
}

if (unknown.length > 0) {
  console.error("\nText outside the design set:\n");
  for (const f of unknown) {
    console.error(
      `  ${f.file}:${f.line}  ${f.rule.toUpperCase()}[${f.token}]  ::  ${f.chunk}`,
    );
    console.error(`      use ${f.use}`);
  }
  const fileCount = new Set(unknown.map((f) => f.file)).size;
  console.error(
    `\n${unknown.length} finding(s) in ${fileCount} file(s).\n` +
      "Use a role from src/lib/adminDesignSet.ts,\n" +
      "or add a `design-ok:` comment on/above the line explaining why it is correct.\n",
  );
  process.exit(1);
}

if (stale.length > 0) {
  console.error("\nBaseline entries that no longer match anything:\n");
  for (const s of stale) {
    console.error(`  ${s.file}  ${s.rule}[${s.token}]  x${s.remaining}`);
  }
  console.error(
    `\n${stale.length} stale baseline entr(y/ies).\n` +
      "These were fixed. Run `npm run lint:design-set -- --update-baseline`\n" +
      "and commit the smaller baseline alongside the fix.\n",
  );
  process.exit(1);
}

const carried = (baseline?.findings ?? []).reduce(
  (sum, e) => sum + (e.count ?? 1),
  0,
);
console.log(
  `check-design-set: ${files.length} file(s) clean` +
    (carried > 0 ? `, ${carried} known finding(s) still to migrate.` : "."),
);
