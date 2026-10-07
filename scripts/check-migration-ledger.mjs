#!/usr/bin/env node
/**
 * check-migration-ledger — the migration ledger's tripwire (#3043, plan §2.2).
 *
 * WHY. Every Gate-2 approval and every "signed" item of the Mongo -> Neon
 * migration is an entry under docs/migration/ledger/entries/. Founder
 * decision 2026-10-06 11:38 ICT, quoted exactly: "skip signature and merge".
 * Decision D5 (detached SSH signatures) is waived. An entry counts as
 * approved when the founder merges the pull request that contains it.
 *
 * WHAT IT CHECKS.
 *   - Only README.md, TEMPLATE.md, allowed_signers, templates/*.md (gate
 *     templates) and entries/*.md (+ optional .sig) live under the ledger.
 *     Templates carry no personal data or connection details either.
 *   - allowed_signers may be empty. If it holds a key, it is at most one
 *     key restricted to the ledger namespace (kept for a future re-enable
 *     of D5). Entries do not need a .sig or a registered signer.
 *   - Every entry has the required front-matter fields, each on one line
 *     only, a lowercase kebab-case step_id, and no personal data or
 *     connection details.
 *   - A G7 entry (step id g7-*, #3035) also records the Railway hard limit
 *     before and after the raise, the projection it was sized from, the alert
 *     thresholds, the database extras alert and the Depot runner region, each
 *     in its shape, with pending-g3 in both database alert fields or in
 *     neither, and a result of exactly PASS, FAIL or ABORTED. Unless the
 *     result is FAIL or ABORTED, it must show a hard limit of at least twice
 *     the projection and alerts at 75% and 90% (plan §2.1 G7, Amendment A1).
 *   - A W-1 entry (step id w-1-*, #3009) is the synthetic-only preview waiver.
 *     It records data_class, applies_to and revoked_if in their shape,
 *     environment preview, and a result of PASS, FAIL, ABORTED or
 *     PENDING-FOUNDER. It never applies to production.
 *
 * Output names a path and a rule, never a value. Exit 0 clean, 1 a violation,
 * 2 a usage error (unknown argument or missing ledger directory).
 *
 * This is a tripwire, not a lock, until branch protection exists (#2785):
 * automerge refuses ledger PRs, and the founder merges them interactively.
 */
import {
  existsSync,
  readdirSync,
  readFileSync,
  realpathSync,
} from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

export const NAMESPACE = "gogocash-migration-ledger";

/** The entries directory, relative to the repository root. */
export const LEDGER_ENTRIES_DIR = "docs/migration/ledger/entries";

/**
 * A step id as ops-run writes it: lowercase kebab-case. The archive rule
 * (scripts/migration/lib/archive-age.mjs) finds applies by the `purge-` and
 * `backfill-` prefixes, so an id spelled any other way could hide one.
 */
export const STEP_ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

const REQUIRED_FIELDS = [
  "step_id",
  "environment",
  "plan_digest",
  "operator",
  "approver",
  "approval_quote",
  "approved_at",
  "pre_counts",
  "post_counts",
  "run_id",
  "result",
];

// Raw evidence belongs in the private evidence bucket, never in git.
const VALUE_RULES = [
  ["email", /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/],
  ["phone number", /\+\d{8,15}\b/],
  // A Mongo ObjectId. Plan digests (16-hex) and image digests (64-hex) never
  // match: there is no word boundary inside a longer hex run.
  ["24-hex id", /\b[0-9a-fA-F]{24}\b/],
  [
    "connection URI",
    /\b(?:mongodb(?:\+srv)?|postgres(?:ql)?|redis|amqps?):\/\//i,
  ],
  ["internal hostname", /\.(?:railway\.internal|up\.railway\.app)\b/i],
];

// #3035: plan §2.1 G7, read through Amendment A1 (PlanetScale replaces the
// Neon usage alert with an alert on storage, backup and egress extras, set on
// whichever console bills the database). Each field's accepted shape.
//
// A G7 id is recognised in any case, quoted, or with `_` as its separator, so
// a misspelt one still gets the G7 rules as well as "invalid step_id".
const G7_STEP = /^["']?g7(?:[-_]|["']?$)/i;
const W1_STEP = /^["']?w-1(?:[-_]|["']?$)/i;
const RESULTS = ["PASS", "FAIL", "ABORTED"];
const W1_RESULTS = ["PASS", "FAIL", "ABORTED", "PENDING-FOUNDER"];
const WHOLE_USD = /^(?:0|[1-9]\d{0,8})$/;
const REGION_LIST =
  /^[a-z0-9]+(?:-[a-z0-9]+)*(?:,\s*[a-z0-9]+(?:-[a-z0-9]+)*)*$/;
const G7_FIELDS = {
  spend_limit_before_usd: (value) => value === "none" || WHOLE_USD.test(value),
  spend_limit_usd: (value) => value === "none" || WHOLE_USD.test(value),
  projected_monthly_usd: (value) => WHOLE_USD.test(value) && value !== "0",
  alert_thresholds_pct: (value) => percentList(value) !== null,
  database_alert_usd: (value) =>
    value === "pending-g3" || WHOLE_USD.test(value),
  database_alert_on: (value) =>
    ["planetscale", "cloudflare", "pending-g3"].includes(value),
  runner_region: (value) => REGION_LIST.test(value),
};

// #3009: W-1 is preview-only and synthetic-only. Each field's accepted shape.
const W1_FIELDS = {
  data_class: (value) => value === "synthetic",
  applies_to: (value) => value === "preview",
  revoked_if: (value) => value === "real-data-detected",
};

// Fields a duplicate rule may name. Any other repeated key is reported
// without its name, since a key the ledger does not define may hold anything.
const NAMED_FIELDS = new Set([
  ...REQUIRED_FIELDS,
  "applied_at",
  ...Object.keys(G7_FIELDS),
  ...Object.keys(W1_FIELDS),
]);

/** `[75, 90]` as numbers, or null unless it is a list of 1-100 integers. */
function percentList(value) {
  const match = /^\[\s*(\d{1,3}(?:\s*,\s*\d{1,3})*)\s*\]$/.exec(value);
  if (match === null) return null;
  const list = match[1].split(",").map((item) => Number(item.trim()));
  return list.every((pct) => pct >= 1 && pct <= 100) ? list : null;
}

/**
 * G7 rules an entry breaks, by name only, read from its front-matter pairs.
 * validateEntry refuses a repeated key ("duplicate <key>"), so each field is
 * read once: its first line with a value, trimmed of all whitespace (a stray
 * carriage return included) but not of quotes, so `"PASS"` is not PASS.
 */
function g7Violations(pairs) {
  const fields = new Map();
  for (const [key, raw] of pairs) {
    const value = raw.trim();
    if (value !== "" && !fields.has(key)) fields.set(key, value);
  }
  const violations = [];
  for (const [field, valid] of Object.entries(G7_FIELDS)) {
    if (!fields.has(field)) violations.push(`missing ${field}`);
    else if (!valid(fields.get(field))) {
      violations.push(`g7 ${field}: wrong shape`);
    }
  }
  // The PASS rules compare the limit, projection and alert values, so they
  // need every G7 field present and in its shape.
  const fieldsOk = violations.length === 0;
  // pending-g3 means no database alert exists yet, which is true of both
  // fields or of neither.
  const databaseAlert = ["database_alert_usd", "database_alert_on"]
    .filter((field) => fields.has(field))
    .map((field) => fields.get(field) === "pending-g3");
  if (databaseAlert.includes(true) && databaseAlert.includes(false)) {
    violations.push("g7 database alert: inconsistent");
  }
  const result = fields.get("result");
  if (result !== undefined && !RESULTS.includes(result)) {
    violations.push("g7 result: wrong shape");
  }
  // A FAIL or ABORTED entry truthfully records what fell short; only a PASS
  // claims the headroom and the alerts. The PASS rules are skipped only when
  // the result is exactly FAIL or ABORTED, so a misspelt PASS or a missing
  // result cannot hide a pass.
  const claimsNoPass = result === "FAIL" || result === "ABORTED";
  if (!fieldsOk || claimsNoPass) return violations;
  const limit = fields.get("spend_limit_usd");
  const projected = fields.get("projected_monthly_usd");
  if (limit === "none") violations.push("g7 PASS: no hard limit");
  else if (Number(limit) < 2 * Number(projected)) {
    violations.push("g7 PASS: hard limit below 2x projected spend");
  }
  const alerts = percentList(fields.get("alert_thresholds_pct"));
  if (!alerts.includes(75)) violations.push("g7 PASS: no 75% alert");
  if (!alerts.includes(90)) violations.push("g7 PASS: no 90% alert");
  return violations;
}

/**
 * W-1 rules an entry breaks, by name only. A W-1 id is recognised in any
 * case, quoted, or with `_` as its separator, so a misspelt one still gets
 * the W-1 rules as well as "invalid step_id".
 */
function w1Violations(pairs) {
  const fields = new Map();
  for (const [key, raw] of pairs) {
    const value = raw.trim();
    if (value !== "" && !fields.has(key)) fields.set(key, value);
  }
  const violations = [];
  for (const [field, valid] of Object.entries(W1_FIELDS)) {
    if (!fields.has(field)) violations.push(`missing ${field}`);
    else if (!valid(fields.get(field))) {
      violations.push(`w1 ${field}: wrong shape`);
    }
  }
  const environment = fields.get("environment");
  if (environment !== undefined && environment !== "preview") {
    violations.push("w1 environment: must be preview");
  }
  const result = fields.get("result");
  if (result !== undefined && !W1_RESULTS.includes(result)) {
    violations.push("w1 result: wrong shape");
  }
  return violations;
}

const FIXED_FILES = new Set([
  "README.md",
  "TEMPLATE.md",
  "allowed_signers",
  "entries/.gitkeep",
]);
const ENTRY = /^entries\/[^/]+\.md$/;
const SIGNATURE = /^entries\/[^/]+\.md\.sig$/;
const GATE_TEMPLATE = /^templates\/[^/]+\.md$/;

/** Value rules a ledger text breaks, by name only. */
function valueViolations(text) {
  return VALUE_RULES.filter(([, pattern]) => pattern.test(text)).map(
    ([rule]) => rule,
  );
}

const FRONT_MATTER = /^---\n([\s\S]*?)\n---\n/;
// The `s` flag lets a value hold a stray carriage return, so such a line
// still parses, as it did before this parser was shared.
const FIELD_LINE = /^([a-z_]+):[ \t]*(.*?)[ \t]*$/s;

/** [key, value trimmed of spaces and tabs] per field line, or null. */
function frontMatterPairs(text) {
  const match = FRONT_MATTER.exec(text);
  if (match === null) return null;
  return match[1].split("\n").flatMap((line) => {
    const field = FIELD_LINE.exec(line);
    return field === null ? [] : [[field[1], field[2]]];
  });
}

/**
 * The front matter as `key -> value`, or null when there is none. Values are
 * trimmed and lose one pair of surrounding double quotes. A repeated key
 * keeps its first value, as the census workflow's ledger gate reads it;
 * validateEntry refuses the repeat (repeatedFrontMatterKeys). The object has
 * no prototype, so a `__proto__` key is an ordinary field.
 */
export function frontMatterFields(text) {
  const pairs = frontMatterPairs(text);
  if (pairs === null) return null;
  const fields = Object.create(null);
  for (const [key, value] of pairs) {
    if (Object.hasOwn(fields, key)) continue;
    const quoted =
      value.length >= 2 && value.startsWith('"') && value.endsWith('"');
    fields[key] = quoted ? value.slice(1, -1) : value;
  }
  return fields;
}

/**
 * The keys that appear on more than one front-matter line, each once, in the
 * order of their first line, or null when there is no front matter. A blank
 * repeat counts: readers disagree on which line wins (frontMatterFields and
 * the census workflow gate keep the first, a YAML parser the last), so the
 * archive rule refuses an entry that repeats step_id or applied_at, and
 * validateEntry refuses any repeat.
 */
export function repeatedFrontMatterKeys(text) {
  const pairs = frontMatterPairs(text);
  if (pairs === null) return null;
  const seen = new Set();
  const repeated = new Set();
  for (const [key] of pairs) {
    if (seen.has(key)) repeated.add(key);
    seen.add(key);
  }
  return [...repeated];
}

/** Rules an entry breaks, by name only. */
export function validateEntry(text) {
  const violations = [];
  const pairs = frontMatterPairs(text);
  if (pairs === null) {
    violations.push("missing front matter");
  } else {
    // A field counts when any line of it has a value before quotes are
    // stripped, so `approval_quote: ""` is present and `run_id:` is not.
    const keys = new Set(
      pairs.filter(([, value]) => /\S/.test(value)).map(([key]) => key),
    );
    for (const field of REQUIRED_FIELDS) {
      if (!keys.has(field)) violations.push(`missing ${field}`);
    }
    // Checked as frontMatterFields reads it: the first step_id line, unquoted.
    if (
      keys.has("step_id") &&
      !STEP_ID_PATTERN.test(frontMatterFields(text).step_id)
    ) {
      violations.push("invalid step_id");
    }
    for (const key of repeatedFrontMatterKeys(text)) {
      const rule = NAMED_FIELDS.has(key)
        ? `duplicate ${key}`
        : "duplicate front-matter field";
      if (!violations.includes(rule)) violations.push(rule);
    }
    // #3035: a G7 id on any step_id line, in any spelling, brings the G7
    // rules, so neither a second line nor a misspelling sheds them.
    if (
      pairs.some(
        ([key, value]) => key === "step_id" && G7_STEP.test(value.trim()),
      )
    ) {
      violations.push(...g7Violations(pairs));
    }
    if (
      pairs.some(
        ([key, value]) => key === "step_id" && W1_STEP.test(value.trim()),
      )
    ) {
      violations.push(...w1Violations(pairs));
    }
  }
  violations.push(...valueViolations(text));
  return violations;
}

function listFiles(root, dir = root) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return listFiles(root, path);
    return [relative(root, path).split("\\").join("/")];
  });
}

/** The one registered key, or null; violations go to `report`. */
function readSigners(root, report) {
  const path = join(root, "allowed_signers");
  if (!existsSync(path)) {
    report("allowed_signers", "missing");
    return null;
  }
  const lines = readFileSync(path, "utf8")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("#"));
  if (lines.length === 0) return null;
  if (lines.length > 1) report("allowed_signers", "more than one key");
  const fields = lines[0].split(/\s+/);
  const principal = fields[0];
  const keyAt = fields.findIndex((field) => /^(?:ssh-|ecdsa-|sk-)/.test(field));
  const options = fields.slice(1, keyAt === -1 ? undefined : keyAt).join(" ");
  if (!new RegExp(`(?:^|,)namespaces="${NAMESPACE}"(?:,|$)`).test(options)) {
    report("allowed_signers", `key not restricted to ${NAMESPACE}`);
  }
  if (keyAt === -1 || fields[keyAt + 1] === undefined) {
    report("allowed_signers", "unreadable key");
    return null;
  }
  return { principal, publicKey: `${fields[keyAt]} ${fields[keyAt + 1]}` };
}

export function verifyLedgerTree({ root }) {
  const violations = [];
  const report = (path, rule) => violations.push({ path, rule });

  const files = listFiles(root);
  for (const file of files) {
    if (file === "TEMPLATE.md" || GATE_TEMPLATE.test(file)) {
      const text = readFileSync(join(root, file), "utf8");
      for (const rule of valueViolations(text)) report(file, rule);
    } else if (
      !FIXED_FILES.has(file) &&
      !ENTRY.test(file) &&
      !SIGNATURE.test(file)
    ) {
      report(file, "unexpected file");
    }
  }
  const entries = files.filter((file) => ENTRY.test(file)).sort();
  for (const sig of files.filter((file) => SIGNATURE.test(file))) {
    if (!files.includes(sig.slice(0, -".sig".length)))
      report(sig, "signature without an entry");
  }

  // Hygiene only: a future D5 re-enable still wants at most one namespaced
  // key. Entries do not need a signer or a .sig (D5 waived 2026-10-06).
  readSigners(root, report);

  for (const entry of entries) {
    const text = readFileSync(join(root, entry), "utf8");
    for (const rule of validateEntry(text)) report(entry, rule);
  }
  return { entries: entries.length, violations, cannotVerify: false };
}

export function main({
  argv = process.argv.slice(2),
  out = console.log,
  err = console.error,
} = {}) {
  let root = fileURLToPath(
    new URL("../docs/migration/ledger", import.meta.url),
  );
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--root" && argv[i + 1] !== undefined) {
      root = argv[i + 1];
      i += 1;
    } else {
      err("check-migration-ledger: unknown argument (value not echoed)");
      return 2;
    }
  }
  if (!existsSync(root)) {
    err("check-migration-ledger: ledger directory not found");
    return 2;
  }
  const { entries, violations, cannotVerify } = verifyLedgerTree({ root });
  for (const { path, rule } of violations)
    err(`check-migration-ledger: ${path}: ${rule}`);
  if (violations.length > 0) return 1;
  if (cannotVerify) {
    err("check-migration-ledger: ledger could not be verified");
    return 2;
  }
  out(`check-migration-ledger: ${entries} entries, clean`);
  return 0;
}

// Real paths: Node resolves symlinks in import.meta.url but not in argv[1].
function startedAsScript() {
  try {
    return (
      realpathSync(process.argv[1] ?? "") ===
      realpathSync(fileURLToPath(import.meta.url))
    );
  } catch {
    return false;
  }
}

if (startedAsScript()) {
  process.exitCode = main();
}
