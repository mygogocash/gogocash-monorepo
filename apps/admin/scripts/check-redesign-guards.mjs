#!/usr/bin/env node
/**
 * Fails the build when a redesign page rounds money, redesign code builds its
 * own QueryClient, or a redesign page formats a date in the viewer's time
 * zone. These were the review findings that kept coming back on the admin
 * redesign v2 pages (#5307): every page failed its first fresh review, and
 * these three classes alone sent PRs back for another round. Since #5709 it
 * also refuses a raw `duration-*` or `ease-*` class, which skips the kit's
 * reduced-motion rule. The rules live in `redesign-guards.mjs`; this file is
 * the whole-tree gate over `src/redesign`.
 *
 * A sibling of `check-control-system.mjs`: the same walk, fingerprint baseline
 * and output shape, so a reviewer reads one house style.
 *
 * WHY A BASELINE. The redesign already holds findings that predate this gate,
 * and fixing each one changes what a page shows or how its test behaves, which
 * is review work of its own. So individual findings are pinned by fingerprint
 * (file + rule + the call's text, no line number). A file with a known finding
 * is still gated on every other call, and a second copy of a known call still
 * fails, because the baseline records how many were known. Fixing one makes its
 * entry stale, and a stale entry fails too.
 *
 * THE BASELINE ONLY SHRINKS. `--update-baseline` removes fixed entries and
 * refuses to add a new one; adding needs `--allow-new` as well, on purpose, so
 * a new finding cannot ride in on a fix. The meta-test
 * (`redesignGuardsContract.test.ts`) also caps the baseline at its size when
 * the gate landed, so growing it means raising that cap where review sees it.
 *
 * Suppress a correct exception with `// guard-ok: <rule> <reason>` (see
 * `redesign-guards.mjs`): it covers one finding on one line, names the rule,
 * gives a reason, and fails the build when malformed or unused. Suppression is for a
 * permanently correct exception; the baseline is for "not fixed yet".
 *
 * Usage: node scripts/check-redesign-guards.mjs [paths...]  (default: src/redesign)
 *        node scripts/check-redesign-guards.mjs --update-baseline [--allow-new]
 *        --baseline <file>  read and write that baseline instead (the meta-test)
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { scanSource } from "./redesign-guards.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const adminRoot = path.join(__dirname, "..");
const DEFAULT_BASELINE = path.join(__dirname, "redesign-guards-baseline.json");
const DEFAULT_ROOT = "src/redesign";

const EXTS = new Set([".ts", ".tsx"]);
const SKIP_DIRS = new Set(["node_modules", ".next", "coverage", "dist"]);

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

function readBaseline(file) {
  if (!fs.existsSync(file)) return null;
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

const argv = process.argv.slice(2);
const flag = (name) => argv.includes(name);
const baselineAt = argv.indexOf("--baseline");
const baselinePath =
  baselineAt >= 0 ? path.resolve(argv[baselineAt + 1] ?? "") : DEFAULT_BASELINE;
const updating = flag("--update-baseline");
const allowNew = flag("--allow-new");
const targets = argv.filter(
  (arg, i) =>
    !arg.startsWith("--") && !(baselineAt >= 0 && i === baselineAt + 1),
);
/**
 * The whole-tree run consults the baseline. A run over explicit paths, which
 * is how the meta-test drives this script, reports everything it sees unless
 * it names a baseline, because a fixture's whole purpose is to be a violation.
 */
const useBaseline = targets.length === 0 || baselineAt >= 0;
const roots = (targets.length > 0 ? targets : [DEFAULT_ROOT]).map((t) =>
  path.isAbsolute(t) ? t : path.join(adminRoot, t),
);

const files = roots.flatMap((root) => walk(root));
const found = [];
const badSuppressions = [];
let suppressed = 0;
for (const file of files) {
  const rel = path.relative(adminRoot, file).split(path.sep).join("/");
  const scan = scanSource(fs.readFileSync(file, "utf8"), rel);
  suppressed += scan.suppressed;
  for (const f of scan.findings) found.push({ file: rel, ...f });
  for (const s of scan.badSuppressions)
    badSuppressions.push({ file: rel, ...s });
}

const baseline = useBaseline ? readBaseline(baselinePath) : null;
const known = countByFingerprint(baseline?.findings ?? []);

const unknown = [];
const kept = [];
const seen = new Map();
for (const finding of found) {
  const key = fingerprint(finding);
  const soFar = (seen.get(key) ?? 0) + 1;
  seen.set(key, soFar);
  if (soFar > (known.get(key) ?? 0)) unknown.push(finding);
  else kept.push(finding);
}

const entry = (f) => ({ file: f.file, rule: f.rule, token: f.token });

if (updating) {
  if (!useBaseline) {
    console.error(
      "check-redesign-guards: --update-baseline runs on the whole tree, or with --baseline.",
    );
    process.exit(2);
  }
  if (unknown.length > 0 && !allowNew) {
    console.error(
      "\nNot added to the baseline (fix them, or pass --allow-new on purpose):\n",
    );
    for (const f of unknown) {
      console.error(
        `  ${f.file}:${f.line}  ${f.rule.toUpperCase()}  ::  ${f.token}`,
      );
    }
    console.error(
      `\n${unknown.length} new finding(s); the baseline is unchanged.\n`,
    );
    process.exit(1);
  }
  const entries = [...kept, ...(allowNew ? unknown : [])]
    .map(entry)
    .sort((a, b) => fingerprint(a).localeCompare(fingerprint(b)));
  const before = baseline?.findings?.length ?? 0;
  fs.writeFileSync(
    baselinePath,
    `${JSON.stringify({ findings: entries }, null, 2)}\n`,
  );
  const added = allowNew ? unknown.length : 0;
  console.log(
    `check-redesign-guards: baseline written with ${entries.length} known finding(s) ` +
      `(${before - kept.length} removed, ${added} added).`,
  );
  process.exit(0);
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

let failed = false;

if (unknown.length > 0) {
  failed = true;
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
      "Money is cut, never rounded (#3106); code uses the app's query client; dates are Bangkok's;\n" +
      "errors say what happened in plain words through the error kit, src/redesign/ui/errorCases.ts (#5710);\n" +
      "motion uses the kit's duration-ggc-* and ease-ggc-* utilities, and only transition-ggc stops movement under reduced motion:\n" +
      "Tailwind's transition, transition-all and transition-transform also need motion-reduce:transition-none (#5709).\n" +
      "A permanently correct exception takes `// guard-ok: <rule> <reason>` on its line or the line above.\n",
  );
}

if (badSuppressions.length > 0) {
  failed = true;
  console.error("\nguard-ok comments that do not hold:\n");
  for (const s of badSuppressions) {
    console.error(`  ${s.file}:${s.line}  BAD-SUPPRESSION  ::  ${s.text}`);
    console.error(`      it ${s.problem}`);
  }
  console.error(
    "\nWrite `// guard-ok: <rule> <reason of three words or more>` on the line, or alone on the line above.\n",
  );
}

if (stale.length > 0) {
  failed = true;
  console.error("\nBaseline entries that no longer match anything:\n");
  for (const s of stale) {
    console.error(`  ${s.file}  ${s.rule}  ::  ${s.token}  x${s.remaining}`);
  }
  console.error(
    `\n${stale.length} stale baseline entr(y/ies).\n` +
      "These were fixed. Run `npm run lint:redesign-guards -- --update-baseline`\n" +
      "(it only removes entries) and commit the smaller baseline alongside the fix.\n",
  );
}

if (failed) process.exit(1);

const carried = baseline?.findings?.length ?? 0;
console.log(
  `check-redesign-guards: ${files.length} file(s) clean` +
    (carried > 0 ? `, ${carried} known finding(s) still to fix` : "") +
    `, ${suppressed} suppressed by guard-ok.`,
);
