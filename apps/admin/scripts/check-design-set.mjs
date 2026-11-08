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
 * THE BASELINE ONLY SHRINKS. `--update-baseline` refuses to write a total over
 * the previous baseline (the file, or the copy committed at HEAD when the file
 * is gone or holds conflict markers), or over the ceiling in
 * `design-set-policy.json`, unless that ceiling carries the stamped
 * `{ "max", "raisedFor" }` line the refusal prints — the same growth path as
 * `scripts/design-tokens/audit.mjs` (#5662 / #5735). A ceiling raised by hand
 * agrees to nothing; two growths from one main write different stamps and the
 * second merge conflicts. The refusal lists the files with new findings; a
 * normal run (`npm run lint:design-set`) shows each one with its line. A normal
 * run fails on a baseline over its ceiling, and exits 2 on a baseline file that
 * is not a baseline (a merge's conflict markers, a hand edit) instead of
 * reading it as empty.
 *
 * What the ratchet does not stop, the same as the token ratchet: the refusal
 * compares totals, so a new finding written in the same change as a fix keeps
 * the total flat and is written (the new entry shows in the diff); and the
 * previous baseline is the working file, so a count raised in it by hand while
 * the ceiling sits above the baseline opens that gap. A ratchet change that
 * lowers the ceiling to the baseline closes it.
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
 *        node scripts/check-design-set.mjs --update-baseline --baseline <file> --policy <file> [paths...]
 *        --root <dir>  with --baseline: the git checkout whose HEAD holds the
 *                      previous baseline (the tests' fixture repositories);
 *                      without it, the checkout that holds this script
 */
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { designSetChunks } from "./design-set.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const adminRoot = path.join(__dirname, "..");
const repoRoot = path.resolve(adminRoot, "../..");
const DEFAULT_BASELINE = path.join(__dirname, "design-set-baseline.json");
const DEFAULT_POLICY = path.join(__dirname, "design-set-policy.json");
const POLICY_REL = "apps/admin/scripts/design-set-policy.json";
const CEILING_KEY = "design-set";

/** A raise's stamp: 12 lowercase hex digits. */
const STAMP = /^[0-9a-f]{12}$/;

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
        file: path.relative(adminRoot, file).split(path.sep).join("/"),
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

function totalOf(entries) {
  return entries.reduce((sum, e) => sum + (e.count ?? 1), 0);
}

function isEntry(e) {
  return (
    typeof e?.file === "string" &&
    typeof e?.rule === "string" &&
    typeof e?.token === "string" &&
    (e.count === undefined || (Number.isInteger(e.count) && e.count > 0)) &&
    (e.sourceHash === undefined || typeof e.sourceHash === "string")
  );
}

/** Why `json` is not a baseline, or null when it is one. */
function baselineProblem(json) {
  if (!Array.isArray(json?.findings)) return 'it has no "findings" array';
  const at = json.findings.findIndex((e) => !isEntry(e));
  if (at < 0) return null;
  return (
    `findings[${at}] needs "file", "rule" and "token" strings, a whole "count" ` +
    'above 0 when it has one, and a string "sourceHash" when it has one'
  );
}

function isBaseline(json) {
  return baselineProblem(json) === null;
}

/**
 * `file` as committed at HEAD of the git checkout at `checkoutRoot`, or null.
 * GIT_* from a hook that names another repository are left out, so a fixture
 * is read as itself (same rule as the token audit).
 */
function committedText(checkoutRoot, file) {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")),
  );
  const git = (...args) =>
    execFileSync("git", ["-C", checkoutRoot, ...args], {
      encoding: "utf8",
      env,
      maxBuffer: 64 * 1024 * 1024,
      stdio: ["ignore", "pipe", "ignore"],
    });
  try {
    const root = fs.realpathSync(checkoutRoot);
    const top = fs.realpathSync(git("rev-parse", "--show-toplevel").trim());
    const abs = path.resolve(file);
    const target = path
      .relative(
        root,
        path.join(fs.realpathSync(path.dirname(abs)), path.basename(abs)),
      )
      .split(path.sep)
      .join("/");
    if (top !== root || target.startsWith("../") || path.isAbsolute(target)) {
      return null;
    }
    return git("show", `HEAD:${target}`);
  } catch {
    return null;
  }
}

/**
 * The baseline about to be rewritten: the file on disk, or, when that is gone
 * or no longer a baseline (deleted, or left with conflict markers by a merge),
 * the copy committed at HEAD. Null when there is neither.
 */
function previousBaseline(file, checkoutRoot) {
  const reads = [
    () => fs.readFileSync(file, "utf8"),
    () => committedText(checkoutRoot, file),
  ];
  for (const read of reads) {
    try {
      const json = JSON.parse(read());
      if (isBaseline(json)) return json;
    } catch {
      // Missing or unreadable: try the next source.
    }
  }
  return null;
}

/**
 * The stamp of the baseline rows exactly as written (`sourceHash` included).
 * Growth is agreed only when the ceiling carries this stamp, so two growths
 * from one main write different ceiling lines and the second merge conflicts.
 */
function stampOf(rows) {
  return crypto
    .createHash("sha256")
    .update(rows.map((e) => JSON.stringify(e)).join("\n"))
    .digest("hex")
    .slice(0, 12);
}

function ceilingOf(value) {
  const isWhole = (n) => Number.isInteger(n) && n >= 0;
  if (isWhole(value)) return { max: value, raisedFor: null };
  const stamped =
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    Object.keys(value).sort().join(",") === "max,raisedFor" &&
    isWhole(value.max) &&
    typeof value.raisedFor === "string" &&
    STAMP.test(value.raisedFor);
  return stamped ? { max: value.max, raisedFor: value.raisedFor } : null;
}

function readPolicy(policyPath) {
  const policy = JSON.parse(fs.readFileSync(policyPath, "utf8"));
  const raw = policy.ceilings?.[CEILING_KEY];
  const ceiling = ceilingOf(raw);
  if (!ceiling) {
    throw new Error(
      `${POLICY_REL} ceilings."${CEILING_KEY}" must be a whole number of findings, ` +
        'or { "max": <whole number>, "raisedFor": "<12 hex digits>" }',
    );
  }
  return ceiling;
}

/** How many files a refusal names before it says how many more there are. */
const LISTED_FILES = 20;

/**
 * Files whose findings outnumber the previous baseline's, with by how many,
 * in baseline order. `was` maps a fingerprint to its previous count.
 */
function grownFiles(entries, was) {
  const byFile = new Map();
  for (const entry of entries) {
    const rise = entry.count - (was.get(fingerprint(entry))?.count ?? 0);
    if (rise > 0) byFile.set(entry.file, (byFile.get(entry.file) ?? 0) + rise);
  }
  return [...byFile];
}

function formatBaseline(entries) {
  return `${JSON.stringify({ findings: entries }, null, 2)}\n`;
}

function ratchetNote({ ceiling, total }) {
  return (
    `check-design-set: ceilings.${CEILING_KEY} in ${POLICY_REL} is ${ceiling}, above the ${total} finding(s) ` +
    "the design-set baseline holds. Leave it alone in a fix, so two fixes never edit the " +
    "same line; a separate ratchet change lowers it to the baseline."
  );
}

function takeFlag(argv, name) {
  const at = argv.indexOf(name);
  if (at < 0) return { argv, value: null };
  const value = argv[at + 1];
  if (typeof value !== "string" || value === "" || value.startsWith("--")) {
    console.error(`check-design-set: ${name} needs a path argument`);
    process.exit(2);
  }
  return {
    argv: argv.filter((_, i) => i !== at && i !== at + 1),
    value: path.resolve(value),
  };
}

const rawArgv = process.argv.slice(2);
const updating = rawArgv.includes("--update-baseline");
let argv = rawArgv.filter((arg) => arg !== "--update-baseline");
const baselineFlag = takeFlag(argv, "--baseline");
argv = baselineFlag.argv;
const policyFlag = takeFlag(argv, "--policy");
argv = policyFlag.argv;
const rootFlag = takeFlag(argv, "--root");
argv = rootFlag.argv;
const targets = argv.filter((arg) => !arg.startsWith("--"));
if (argv.some((arg) => arg.startsWith("--"))) {
  console.error(
    `check-design-set: unknown argument ${JSON.stringify(argv.find((a) => a.startsWith("--")))}`,
  );
  process.exit(2);
}

const baselinePath = baselineFlag.value ?? DEFAULT_BASELINE;
const policyPath = policyFlag.value ?? DEFAULT_POLICY;
const explicitBaseline = baselineFlag.value !== null;

if (updating && targets.length > 0 && !explicitBaseline) {
  console.error(
    "check-design-set: --update-baseline with paths needs --baseline, so a fixture run cannot shrink the real baseline.",
  );
  process.exit(2);
}

if (rootFlag.value !== null && !explicitBaseline) {
  console.error(
    "check-design-set: --root needs --baseline, so the real baseline is always measured against this checkout's HEAD.",
  );
  process.exit(2);
}
const checkoutRoot = rootFlag.value ?? repoRoot;

let ceiling;
try {
  ceiling = readPolicy(policyPath);
} catch (err) {
  console.error(`check-design-set: cannot use ${POLICY_REL}: ${err.message}`);
  process.exit(2);
}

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

  const previous = previousBaseline(baselinePath, checkoutRoot);
  const was = new Map();
  for (const e of previous?.findings ?? []) {
    const key = fingerprint(e);
    const seen = was.get(key);
    was.set(key, {
      count: (seen?.count ?? 0) + (e.count ?? 1),
      sourceHash: seen ? undefined : e.sourceHash,
    });
  }
  const hashes = new Map();
  for (const entry of entries) {
    const before = was.get(fingerprint(entry));
    if (!before && !previous) continue;
    if (before && before.count === entry.count) {
      if (before.sourceHash !== undefined) {
        entry.sourceHash = before.sourceHash;
      }
      continue;
    }
    if (!hashes.has(entry.file)) {
      const abs = path.isAbsolute(entry.file)
        ? entry.file
        : path.join(adminRoot, entry.file);
      try {
        hashes.set(
          entry.file,
          crypto
            .createHash("sha256")
            .update(fs.readFileSync(abs))
            .digest("hex")
            .slice(0, 8),
        );
      } catch {
        hashes.set(entry.file, "missing");
      }
    }
    entry.sourceHash = hashes.get(entry.file);
  }

  const total = totalOf(entries);
  const from = previous ? totalOf(previous.findings) : null;
  const over = total > ceiling.max;
  const grew = from !== null && total > from;
  if (over || grew) {
    const stamp = stampOf(entries);
    if (!over && ceiling.raisedFor === stamp) {
      // Agreed growth: fall through and write.
      console.error(
        `check-design-set: the design-set baseline grew from ${from} to ${total} finding(s), which the ` +
          `raisedFor stamp on ceilings.${CEILING_KEY} agrees to. A reviewer must agree to every new entry.`,
      );
    } else {
      console.error(
        over
          ? `check-design-set: not written: the design-set baseline would hold ${total} finding(s), over its ceiling of ${ceiling.max} in ${POLICY_REL}.`
          : `check-design-set: not written: the design-set baseline would grow from ${from} to ${total} finding(s).`,
      );
      const grown = previous ? grownFiles(entries, was) : [];
      if (grown.length > 0) {
        console.error("New findings by file:");
        for (const [file, rise] of grown.slice(0, LISTED_FILES)) {
          console.error(`  ${file} +${rise}`);
        }
        if (grown.length > LISTED_FILES) {
          console.error(`  and ${grown.length - LISTED_FILES} more file(s)`);
        }
      }
      console.error(
        "`npm run lint:design-set` lists each finding the baseline does not know yet, with its file and line.",
      );
      console.error(
        "A baseline only shrinks. Fix the new finding instead: use a role from " +
          "src/lib/adminDesignSet.ts, or add a `design-ok:` comment saying why the " +
          "literal is right. Growth takes a policy change a reviewer agrees to: when " +
          "the gate itself counts more, set this ceiling in the same change and " +
          `rewrite again (in ${POLICY_REL}):`,
      );
      console.error(
        `  "${CEILING_KEY}": { "max": ${Math.max(ceiling.max, total)}, "raisedFor": "${stamp}" }`,
      );
      console.error(
        "The stamp names this exact baseline, so two changes that each grow one " +
          "conflict in git instead of merging over the ceiling. A ceiling raised by " +
          "hand agrees to nothing.",
      );
      process.exit(1);
    }
  }

  fs.writeFileSync(baselinePath, formatBaseline(entries));
  console.log(
    `check-design-set: baseline written with ${total} known finding(s) ` +
      `across ${entries.length} fingerprint(s)` +
      (from === null ? "." : `, from ${from} to ${total}.`),
  );
  if (total < ceiling.max)
    console.log(ratchetNote({ ceiling: ceiling.max, total }));
  process.exit(0);
}

/**
 * Only the whole-tree run consults the baseline. A run over explicit paths —
 * which is how the meta-test drives this script — reports everything it sees,
 * unless it names a baseline, because a fixture's whole purpose is to be a
 * violation.
 */
const useBaseline = targets.length === 0 || explicitBaseline;

/**
 * The baseline a normal run checks against. No file means no known findings
 * (the end state, when the baseline is deleted). A file that is not a baseline
 * exits 2 and says why, rather than reading as empty and reporting every
 * known finding as new.
 */
function checkedBaseline(file) {
  if (!fs.existsSync(file)) return null;
  let problem;
  try {
    const json = JSON.parse(fs.readFileSync(file, "utf8"));
    problem = baselineProblem(json);
    if (problem === null) return json;
  } catch (err) {
    problem = `it is not JSON (${err.message})`;
  }
  const shown = path.relative(process.cwd(), file) || file;
  console.error(
    `check-design-set: ${shown} is not a design-set baseline: ${problem}. ` +
      "If a merge left conflict markers in it, never keep both sides: run " +
      "`npm run lint:design-set -- --update-baseline` on the merged tree.",
  );
  process.exit(2);
}

const baselineFile = useBaseline ? checkedBaseline(baselinePath) : null;
const known = countByFingerprint(baselineFile?.findings ?? []);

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

const carried = totalOf(baselineFile?.findings ?? []);
if (useBaseline && carried > ceiling.max) {
  console.error(
    `\nThe design-set baseline holds ${carried} finding(s), over its ceiling of ${ceiling.max} ` +
      `in ${POLICY_REL}. A baseline only shrinks; do not raise a ceiling to absorb new findings — fix ` +
      "them. Raise a ceiling only in a change a reviewer agrees to. On main this " +
      "follows two growths that merged with no conflict, or a " +
      "ceiling or baseline edited by hand. To recover, fix the extra " +
      "entries, or run `npm run lint:design-set -- --update-baseline` on the merged tree: it " +
      "prints the ceiling line a reviewer must agree to.\n",
  );
  process.exit(1);
}

console.log(
  `check-design-set: ${files.length} file(s) clean` +
    (carried > 0 ? `, ${carried} known finding(s) still to migrate.` : "."),
);
if (useBaseline && carried > 0 && carried < ceiling.max) {
  console.log(ratchetNote({ ceiling: ceiling.max, total: carried }));
}
