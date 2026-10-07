#!/usr/bin/env node
/**
 * d4-exit-status — the D4 exit tracker (#3012 Q1).
 *
 * WHAT IT REPORTS. Whether the live mirror has met its exit: plan §7's exit
 * for `--env production`, or the §7.6 D4-P exit for `--env preview`. Each
 * criterion in CRITERIA is reported as MET or NOT_MET with a fixed reason
 * code; the exit is MET only when every criterion that gates the profile is
 * MET. The other rows are evaluated and printed as information.
 *
 * WHAT IT READS. Three inputs, and nothing else. It never connects to Mongo,
 * Postgres, a bucket or any service.
 *   - Ledger entries (docs/migration/ledger/entries/*.md). An entry
 *     counts only when verifyLedgerTree (scripts/check-migration-ledger.mjs)
 *     reports no violation for its path. A violation of the ledger itself
 *     means no entry counts. Decision D5 (detached SSH signatures) was
 *     waived 2026-10-06; entries do not need a .sig or a registered signer.
 *   - Value-free evidence files (`--evidence <dir>`): one JSON object per
 *     file, written by the nightly compare and the bridge, in one of the
 *     EVIDENCE_SCHEMAS. Parsing is strict; a file with an unknown schema, an
 *     unknown or missing field or an invalid value is ignored as a whole.
 *   - The committed code contracts (packages/db/contracts/code), which name
 *     the collections that must reach the coverage minimum.
 *
 * DECISIONS IT DOES NOT MAKE. The coverage minimum N is an open founder
 * decision, so without `--coverage-min` the coverage criterion fails closed.
 *
 * VALUE-FREE. Output holds criterion ids, statuses, counts, UTC dates and
 * times, step ids that pass STEP_ID_PATTERN, plain file names, collection
 * names from the code contracts and fixed rule codes. A plain file name is
 * lowercase kebab case with no run of more than 8 hex digits, so a name that
 * embeds an ObjectId, a run id or a phone number is described, not printed.
 * It never holds a run id, an archive key, a database name, a digest, an
 * entry body, an argument the parser refused or an error message, which may
 * quote its input.
 *
 * Exit 0 when the exit is MET, 1 when it is NOT_MET, and 2 for a usage
 * error, unreadable input or a ledger that cannot be verified.
 */
import { readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  LEDGER_ENTRIES_DIR,
  STEP_ID_PATTERN,
  frontMatterFields,
  verifyLedgerTree,
} from "../check-migration-ledger.mjs";
import {
  ArchiveAgeError,
  archiveStampFromKey,
  lastLedgeredApply,
} from "./lib/archive-age.mjs";
import { loadCodeContracts } from "./lib/writer-map.mjs";

export const ENVIRONMENTS = Object.freeze(["production", "preview"]);

/** The ledger step ids the tracker reads. */
export const STEP_IDS = Object.freeze({
  d4pExit: "d4p-exit",
  decision9: "decision-9-production-d4",
  g1: "g1-processor-transfer-update",
  g2: "g2-branch-protection",
  w1: "w-1-synthetic-only-preview-waiver",
  g5: "oplog-retention",
  g7: "g7-spend-headroom",
  collMod: "images-on",
  seedArchive: "d4-seed-archive",
  seedLoad: "d4-seed-load",
  streamOpen: "d4-stream-open",
  conformance: "d4-conformance-14-2-b",
  killResume: "d4-kill-resume",
});

/** Every criterion, in report order. */
export const CRITERIA = Object.freeze([
  "prereq-d4p-exit",
  "prereq-decision-9",
  "prereq-g1",
  "prereq-g2",
  "prereq-g5",
  "prereq-g7",
  "prereq-collmod",
  "prereq-seed-archive",
  "prereq-seed-load",
  "prereq-stream-open",
  "nightly-compares",
  "coverage",
  "dead-letters",
  "namespaces-without-images",
  "unmapped-events",
  "conformance-14-2-b",
  "kill-and-resume",
]);

const FROM_COMPARES = CRITERIA.slice(CRITERIA.indexOf("nightly-compares"));
const PRODUCTION_PREREQUISITES = Object.freeze([
  "prereq-d4p-exit",
  "prereq-decision-9",
  "prereq-g5",
  "prereq-g7",
  "prereq-collmod",
  "prereq-seed-archive",
  "prereq-seed-load",
  "prereq-stream-open",
]);
const PREVIEW_PREREQUISITES = Object.freeze([
  "prereq-g1",
  "prereq-g2",
  "prereq-collmod",
  "prereq-seed-archive",
  "prereq-seed-load",
  "prereq-stream-open",
]);

/**
 * What each environment's exit requires. Production gates on every
 * prerequisite and on every criterion from nightly-compares on (plan §7
 * exit). Preview gates on its prerequisites, the nightly compares and
 * coverage, which is the whole of the §7.6 exit text.
 *
 * `coverageEnvironments` are the environments whose coverage files are read;
 * `coverageSources` the (environment, source) pairs that count. Production
 * counts its own live stream, topped up by the scripted D4-P workload on
 * preview (plan §7); preview's organic stream and a production workload do
 * not count there and are listed as ignored (`source-not-counted`).
 */
export const PROFILES = Object.freeze({
  production: Object.freeze({
    nights: 14,
    prerequisites: PRODUCTION_PREREQUISITES,
    gating: Object.freeze([...PRODUCTION_PREREQUISITES, ...FROM_COMPARES]),
    coverageEnvironments: Object.freeze(["production", "preview"]),
    coverageSources: Object.freeze([
      Object.freeze({ environment: "production", source: "stream" }),
      Object.freeze({ environment: "preview", source: "workload" }),
    ]),
  }),
  preview: Object.freeze({
    nights: 7,
    prerequisites: PREVIEW_PREREQUISITES,
    gating: Object.freeze([
      ...PREVIEW_PREREQUISITES,
      "nightly-compares",
      "coverage",
    ]),
    coverageEnvironments: Object.freeze(["preview"]),
    coverageSources: Object.freeze([
      Object.freeze({ environment: "preview", source: "stream" }),
      Object.freeze({ environment: "preview", source: "workload" }),
    ]),
  }),
});

export const EVIDENCE_SCHEMAS = Object.freeze({
  compareNight: "d4-compare-night/v1",
  bridgeMetrics: "d4-bridge-metrics/v1",
  coverage: "d4-coverage/v1",
});

export const COVERAGE_OPS = Object.freeze([
  "insert",
  "update",
  "replace",
  "delete",
]);

/** A bridge metrics export older than this is stale. */
export const METRICS_MAX_AGE_HOURS = 24;

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
// How far a metrics export may run ahead of this machine's clock before it
// is treated as dated in the future.
const CLOCK_SKEW_MS = 5 * 60_000;
const MAX_EVIDENCE_BYTES = 1024 * 1024;
const MAX_NAMED_PAIRS = 20;

const ISO_UTC =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?Z$/;
const CALENDAR_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const RUN_ID = /^[A-Za-z0-9._-]{1,128}$/;
const SHA256_HEX = /^[0-9a-f]{64}$/;
const COLLECTION_NAME = /^[A-Za-z0-9_.-]{1,120}$/;
const PLAIN_ENTRY_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*\.md$/;
const PLAIN_EVIDENCE_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*\.json$/;
const PLAIN_SIGNATURE_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*\.md\.sig$/;
// A run of more than 8 hex digits: longer than any date in a name (YYYYMMDD
// is 8), and as long as an ObjectId, a UUID part or a phone number's digits.
// The ledger checker refuses a 24-hex run in an entry's text for this reason.
const ID_LIKE_RUN = /[0-9a-f]{9,}/;
// A database name in an `images-on` entry: the shape ops-run accepts in
// OPS_RUN_MONGO_URI (apps/ops-run/src/target.ts). It is never printed.
const DATABASE_NAME = /^[A-Za-z0-9_-]{1,63}$/;
const SERVER_DATABASES = new Set(["admin", "local", "config"]);
// Rules come from the ledger checker and this file, and are fixed strings;
// anything else is described rather than shown.
const PRINTABLE_RULE = /^[A-Za-z0-9 _.-]{1,80}$/;
const ERROR_CODE = /^[A-Z][A-Z0-9_]{0,63}$/;

const NOT_PLAIN_ENTRY = "an entry whose file name is not plain";
const NOT_PLAIN_EVIDENCE = "an evidence file whose file name is not plain";
const NOT_PLAIN_LEDGER_FILE = "a ledger file whose name is not plain";
const UNPRINTABLE_RULE = "a rule the tracker does not print";
const LEDGER_FIXED_FILES = new Set([
  "README.md",
  "TEMPLATE.md",
  "allowed_signers",
]);
const PRINTABLE_FILE_TEXT = new Set([
  ...LEDGER_FIXED_FILES,
  NOT_PLAIN_ENTRY,
  NOT_PLAIN_EVIDENCE,
  NOT_PLAIN_LEDGER_FILE,
]);

// ------------------------------------------------------------------ time

/**
 * Epoch ms of a UTC calendar time, or null when any part is out of range.
 * Date.UTC alone would roll 2026-02-30 over into March, so each part is
 * checked first (the same rule as scripts/migration/lib/archive-age.mjs).
 */
function utcInstant(
  year,
  month,
  day,
  hour = 0,
  minute = 0,
  second = 0,
  ms = 0,
) {
  if (year < 1970 || month < 1 || month > 12) return null;
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  if (day < 1 || day > daysInMonth) return null;
  if (hour > 23 || minute > 59 || second > 59) return null;
  return Date.UTC(year, month - 1, day, hour, minute, second, ms);
}

/** Epoch ms of a strict ISO 8601 UTC time (`YYYY-MM-DDTHH:MM:SS[.mmm]Z`), or null. */
function instantOf(value) {
  const match = typeof value === "string" ? ISO_UTC.exec(value) : null;
  if (match === null) return null;
  const [year, month, day, hour, minute, second] = match
    .slice(1, 7)
    .map(Number);
  const ms = match[7] === undefined ? 0 : Number(match[7].padEnd(3, "0"));
  return utcInstant(year, month, day, hour, minute, second, ms);
}

/** True for a real `YYYY-MM-DD` calendar date. */
function isCalendarDate(value) {
  const match = typeof value === "string" ? CALENDAR_DATE.exec(value) : null;
  return (
    match !== null && utcInstant(...match.slice(1, 4).map(Number)) !== null
  );
}

const isoOf = (ms) => new Date(ms).toISOString().replace(".000Z", "Z");
const utcDateOf = (ms) => new Date(ms).toISOString().slice(0, 10);
const dayBefore = (date) => utcDateOf(Date.parse(`${date}T00:00:00Z`) - DAY_MS);

// ------------------------------------------------------------- printing

/** True when `name` has `pattern`'s plain shape and no id-like run. */
const isPlain = (pattern, name) =>
  typeof name === "string" && pattern.test(name) && !ID_LIKE_RUN.test(name);
const entryFileText = (name) =>
  isPlain(PLAIN_ENTRY_NAME, name) ? name : NOT_PLAIN_ENTRY;
const evidenceFileText = (name) =>
  isPlain(PLAIN_EVIDENCE_NAME, name) ? name : NOT_PLAIN_EVIDENCE;
const ruleText = (rule) =>
  typeof rule === "string" && PRINTABLE_RULE.test(rule)
    ? rule
    : UNPRINTABLE_RULE;

/** What may be printed of a path verifyLedgerTree reports, relative to the ledger root. */
function ledgerPathText(path) {
  if (typeof path !== "string") return NOT_PLAIN_LEDGER_FILE;
  if (LEDGER_FIXED_FILES.has(path)) return path;
  const name = path.startsWith("entries/") ? path.slice("entries/".length) : "";
  return isPlain(PLAIN_ENTRY_NAME, name) || isPlain(PLAIN_SIGNATURE_NAME, name)
    ? name
    : NOT_PLAIN_LEDGER_FILE;
}

/** An ignored item as it may be printed, whoever built it. */
function printableIgnored({ file, rule }) {
  const plain =
    typeof file === "string" &&
    (PRINTABLE_FILE_TEXT.has(file) ||
      isPlain(PLAIN_ENTRY_NAME, file) ||
      isPlain(PLAIN_EVIDENCE_NAME, file) ||
      isPlain(PLAIN_SIGNATURE_NAME, file));
  return {
    file: plain ? file : "a file whose name is not plain",
    rule: ruleText(rule),
  };
}

// --------------------------------------------------------------- ledger

/**
 * The ledger's counting entries. `root` is the ledger directory (the one
 * holding README.md and entries/). Returns `{ entries: [{ file, fields }],
 * ignored: [{ file, rule }], cannotVerify }`; `file` is the entry's name when
 * it is plain and a description otherwise. Throws when the entries directory
 * or an entry cannot be read.
 */
export function readLedger({ root, verify = verifyLedgerTree } = {}) {
  const report = verify({ root });
  if (!Array.isArray(report?.violations)) {
    throw new TypeError("the ledger check returned no list of violations");
  }
  const entriesDir = join(root, "entries");
  const names = readdirSync(entriesDir, { withFileTypes: true })
    .filter((item) => item.isFile() && item.name.endsWith(".md"))
    .map((item) => item.name)
    .sort();
  const entryRules = new Map(names.map((name) => [name, []]));
  const treeIgnored = [];
  for (const { path, rule } of report.violations) {
    const name =
      typeof path === "string" && path.startsWith("entries/")
        ? path.slice("entries/".length)
        : null;
    const rules = name === null ? undefined : entryRules.get(name);
    if (rules === undefined)
      treeIgnored.push({ file: ledgerPathText(path), rule: ruleText(rule) });
    else if (!rules.includes(ruleText(rule))) rules.push(ruleText(rule));
  }
  const cannotVerify = report.cannotVerify === true;

  const entries = [];
  const ignored = [...treeIgnored];
  for (const name of names) {
    const file = entryFileText(name);
    const rules = entryRules.get(name);
    if (rules.length > 0) {
      for (const rule of rules) ignored.push({ file, rule });
      continue;
    }
    // A violation of the ledger itself (its README, its signers, a stray
    // file) leaves no entry trustworthy, and an unverified run proves nothing.
    if (treeIgnored.length > 0 || cannotVerify) {
      ignored.push({ file, rule: "ledger-not-verified" });
      continue;
    }
    const fields = frontMatterFields(
      readFileSync(join(entriesDir, name), "utf8"),
    );
    if (fields === null) ignored.push({ file, rule: "no-front-matter" });
    else entries.push({ file, fields });
  }
  return { entries, ignored, cannotVerify };
}

// ------------------------------------------------------------- evidence

const COUNT = (value) => Number.isSafeInteger(value) && value >= 0;
const isString = (pattern) => (value) =>
  typeof value === "string" && pattern.test(value);
const oneOf = (values) => (value) => values.includes(value);

const EVIDENCE_FIELDS = Object.freeze({
  compareNight: {
    schema: () => true,
    environment: oneOf(ENVIRONMENTS),
    night: isCalendarDate,
    run_id: isString(RUN_ID),
    documents_compared: COUNT,
    unplanned_diffs: COUNT,
    canaries_planted: COUNT,
    canaries_found: COUNT,
    canary_manifest_sha256: isString(SHA256_HEX),
    verdict: oneOf(["EXACT", "DIFF", "INCOMPLETE"]),
  },
  bridgeMetrics: {
    schema: () => true,
    environment: oneOf(ENVIRONMENTS),
    exported_at: (value) => instantOf(value) !== null,
    dead_letters: COUNT,
    namespaces_without_images: COUNT,
    unresolved_unmapped_events: COUNT,
  },
  coverage: {
    schema: () => true,
    environment: oneOf(ENVIRONMENTS),
    source: oneOf(["stream", "workload"]),
    collections: Array.isArray,
  },
});
const COVERAGE_ROW_FIELDS = Object.freeze({
  collection: isString(COLLECTION_NAME),
  ...Object.fromEntries(COVERAGE_OPS.map((op) => [op, COUNT])),
});
const KIND_OF_SCHEMA = new Map(
  Object.entries(EVIDENCE_SCHEMAS).map(([kind, schema]) => [schema, kind]),
);

const isPlainObject = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** The rule an object breaks against a field table, or null. Unknown keys first. */
function fieldRule(value, fields) {
  if (Object.keys(value).some((key) => !Object.hasOwn(fields, key)))
    return "unknown-field";
  for (const key of Object.keys(fields)) {
    if (!Object.hasOwn(value, key)) return "missing-field";
  }
  for (const [key, valid] of Object.entries(fields)) {
    if (!valid(value[key])) return "invalid-field";
  }
  return null;
}

/** A night whose verdict and counts both say every planted canary was found and nothing else differed. */
function isExactNight(record) {
  return (
    record.verdict === "EXACT" &&
    record.unplanned_diffs === 0 &&
    record.canaries_planted >= 1 &&
    record.canaries_found === record.canaries_planted
  );
}

const ignoredAs = (rule) => ({ kind: "ignored", rule });

/**
 * One evidence file. Returns `{ kind, record }`, where record holds exactly
 * the schema's fields, or `{ kind: "ignored", rule }`. The rule never quotes
 * the file. The file name is accepted for symmetry with readEvidence; the
 * verdict depends on the text alone.
 */
export function parseEvidenceFile(text, _file) {
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    return ignoredAs("not-json");
  }
  if (!isPlainObject(value)) return ignoredAs("not-an-object");
  const kind = Object.hasOwn(value, "schema")
    ? KIND_OF_SCHEMA.get(value.schema)
    : undefined;
  if (kind === undefined) return ignoredAs("unknown-schema");
  const broken = fieldRule(value, EVIDENCE_FIELDS[kind]);
  if (broken !== null) return ignoredAs(broken);

  const record = Object.fromEntries(
    Object.keys(EVIDENCE_FIELDS[kind]).map((key) => [key, value[key]]),
  );
  if (
    kind === "compareNight" &&
    record.verdict === "EXACT" &&
    !isExactNight(record)
  ) {
    return ignoredAs("inconsistent-verdict");
  }
  if (kind === "coverage") {
    const seen = new Set();
    const rows = [];
    for (const row of record.collections) {
      if (!isPlainObject(row)) return ignoredAs("invalid-field");
      const rowBroken = fieldRule(row, COVERAGE_ROW_FIELDS);
      if (rowBroken !== null) return ignoredAs(rowBroken);
      if (seen.has(row.collection)) return ignoredAs("duplicate-collection");
      seen.add(row.collection);
      rows.push(
        Object.fromEntries(
          Object.keys(COVERAGE_ROW_FIELDS).map((key) => [key, row[key]]),
        ),
      );
    }
    record.collections = rows;
  }
  return { kind, record };
}

/**
 * The environment an ignored file claims when it names the compare-night
 * schema: its `environment` when that is a known environment, else
 * "unknown". A file that is not JSON at all (for example a truncated
 * upload) could be a compare night for either environment, so it is
 * "unknown" too. Null for any other file.
 */
function compareNightClaim(text) {
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    return "unknown";
  }
  if (!isPlainObject(value) || value.schema !== EVIDENCE_SCHEMAS.compareNight)
    return null;
  return ENVIRONMENTS.includes(value.environment)
    ? value.environment
    : "unknown";
}

/**
 * Every file in `dir`, sorted into `{ compareNights, bridgeMetrics,
 * coverage }` as `{ file, record }` items, and `ignored` as `{ file, rule }`.
 * An ignored file that names the compare-night schema is also listed in
 * `unreadableNights` as `{ file, environment }`, so the night it stands for
 * fails the streak instead of vanishing from it. Only regular `.json` files
 * up to 1 MiB are read; a larger `.json` file, or one that does not parse,
 * cannot be told apart from a compare night, so it is listed there as
 * "unknown". Throws when the directory cannot be listed or a file cannot be
 * read.
 */
export function readEvidence({ dir }) {
  const evidence = {
    compareNights: [],
    bridgeMetrics: [],
    coverage: [],
    unreadableNights: [],
    ignored: [],
  };
  const lists = {
    compareNight: evidence.compareNights,
    bridgeMetrics: evidence.bridgeMetrics,
    coverage: evidence.coverage,
  };
  const items = readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
    a.name < b.name ? -1 : 1,
  );
  for (const item of items) {
    const file = evidenceFileText(item.name);
    if (!item.isFile()) {
      evidence.ignored.push({ file, rule: "not-a-file" });
      continue;
    }
    if (!item.name.endsWith(".json")) {
      evidence.ignored.push({ file, rule: "not-json-file" });
      continue;
    }
    const path = join(dir, item.name);
    if (statSync(path).size > MAX_EVIDENCE_BYTES) {
      evidence.ignored.push({ file, rule: "too-large" });
      evidence.unreadableNights.push({ file, environment: "unknown" });
      continue;
    }
    const text = readFileSync(path, "utf8");
    const parsed = parseEvidenceFile(text, file);
    if (parsed.kind !== "ignored") {
      lists[parsed.kind].push({ file, record: parsed.record });
      continue;
    }
    evidence.ignored.push({ file, rule: parsed.rule });
    const environment = compareNightClaim(text);
    if (environment !== null)
      evidence.unreadableNights.push({ file, environment });
  }
  return evidence;
}

// ----------------------------------------------------------- evaluation

/** Each prerequisite criterion's ledger step, and the environment it is checked in when fixed. */
const PREREQUISITE_STEPS = Object.freeze({
  "prereq-d4p-exit": { stepId: STEP_IDS.d4pExit, environment: "preview" },
  "prereq-decision-9": { stepId: STEP_IDS.decision9 },
  "prereq-g1": { stepId: STEP_IDS.g1 },
  "prereq-g2": { stepId: STEP_IDS.g2 },
  "prereq-g5": { stepId: STEP_IDS.g5 },
  "prereq-g7": { stepId: STEP_IDS.g7 },
  "prereq-collmod": { stepId: STEP_IDS.collMod },
  "prereq-seed-archive": { stepId: STEP_IDS.seedArchive },
  "prereq-seed-load": { stepId: STEP_IDS.seedLoad },
  "prereq-stream-open": { stepId: STEP_IDS.streamOpen },
});

/**
 * The order of each profile's prerequisites, as stages. From stage
 * `orderedFrom` on, a step must come at or after every step of every earlier
 * stage; steps in one stage have no order between them. Production follows
 * plan §7 (G5 and G7, then the collMod, then the seeding archive). Preview
 * follows the same physical sequence after its gates G1 and G2, or after a
 * PASS W-1 synthetic-only preview waiver in place of those gates (plan §7.6).
 *
 * What "after" means depends on the earlier step:
 *   - A RERUNNABLE step may be applied again after a later step without
 *     undoing the order: G5 is re-applied after an unplanned restart (G5
 *     runbook, step 5), and `images-on` runs for a collection created during
 *     D4 (plan §7.1). A later step needs an earlier PASS of it that was
 *     itself in order. A later FAIL still undoes the step through the
 *     latest-entry rule.
 *   - The seeding chain (archive, load, open) is strict: a step must come
 *     after the latest entry of each earlier seeding step, so a newer archive
 *     needs a newer load and a newer open.
 */
const ORDER = Object.freeze({
  production: {
    orderedFrom: 1,
    stages: [
      ["prereq-d4p-exit", "prereq-decision-9"],
      ["prereq-g5", "prereq-g7"],
      ["prereq-collmod"],
      ["prereq-seed-archive"],
      ["prereq-seed-load"],
      ["prereq-stream-open"],
    ],
  },
  preview: {
    orderedFrom: 1,
    stages: [
      ["prereq-g1", "prereq-g2"],
      ["prereq-collmod"],
      ["prereq-seed-archive"],
      ["prereq-seed-load"],
      ["prereq-stream-open"],
    ],
  },
});

const RERUNNABLE = new Set([
  "prereq-d4p-exit",
  "prereq-decision-9",
  "prereq-g1",
  "prereq-g2",
  "prereq-g5",
  "prereq-g7",
  "prereq-collmod",
]);

/**
 * The physical steps from the collMod on. Every entry of these must carry a
 * strict `applied_at`: `approved_at` comes before the apply, so it cannot
 * bound it (the same rule as scripts/migration/lib/archive-age.mjs).
 */
const NEEDS_APPLIED_AT = new Set([
  "prereq-collmod",
  "prereq-seed-archive",
  "prereq-seed-load",
  "prereq-stream-open",
]);

/** The ids a prerequisite must follow under `environment`'s order, or []. */
function predecessorsOf(id, environment) {
  const { orderedFrom, stages } = ORDER[environment];
  const stage = stages.findIndex((ids) => ids.includes(id));
  return stage < orderedFrom ? [] : stages.slice(0, stage).flat();
}

const met = (id, detail) => ({ id, status: "MET", reason: null, detail });
const notMet = (id, reason, detail) => ({
  id,
  status: "NOT_MET",
  reason,
  detail,
});

/** The index key under which a step's untimed entries are counted. */
const untimedKey = (stepId, environment) =>
  `\u0001untimed\u0000${stepId}\u0000${environment}`;

/**
 * Ledger entries with a valid time, grouped by step id and environment. An
 * entry with no valid time is listed under ignored and counted under
 * untimedKey, so it blocks its step's decision rather than vanish from it:
 * it could be a later FAIL.
 */
function indexLedger(ledger, ignored) {
  const index = new Map();
  if (ledger?.cannotVerify === true) return index;
  for (const { file, fields } of ledger?.entries ?? []) {
    const stepId = fields?.step_id;
    if (typeof stepId !== "string" || !STEP_ID_PATTERN.test(stepId)) {
      ignored.push({ file, rule: "invalid-step-id" });
      continue;
    }
    // applied_at when the entry has one, else approved_at. A malformed
    // applied_at does not fall back: approved_at comes before the apply.
    const hasApplied =
      typeof fields.applied_at === "string" && fields.applied_at !== "";
    const time = instantOf(hasApplied ? fields.applied_at : fields.approved_at);
    if (time === null) {
      ignored.push({ file, rule: "no-valid-time" });
      const key = untimedKey(stepId, fields.environment);
      index.set(key, (index.get(key) ?? 0) + 1);
      continue;
    }
    const key = `${stepId}\u0000${fields.environment}`;
    if (!index.has(key)) index.set(key, []);
    index.get(key).push({
      time,
      applied: hasApplied,
      pass: fields.result === "PASS",
      fields,
    });
  }
  return index;
}

const entriesOf = (index, stepId, environment) =>
  index.get(`${stepId}\u0000${environment}`) ?? [];

/** The untimed-entry decision for a step, or null when every entry has a time. */
function untimedDecision(index, stepId, environment) {
  const count = index.get(untimedKey(stepId, environment)) ?? 0;
  if (count === 0) return null;
  return {
    reason: "untimed-entry",
    detail: `${count} ${stepId} entries for ${environment} have no valid time and cannot be ordered; correct them`,
  };
}

/**
 * The step's decision for an environment: the latest entry by time must be
 * PASS. Several entries at the latest time must all be PASS, and no entry
 * may lack a valid time.
 */
/**
 * A counting W-1 PASS on preview, or null. The waiver substitutes for
 * preview G1 and G2 only when every latest entry carries the synthetic-only
 * extras. Production never consults this.
 */
function waiverDecision(index) {
  const decision = latestDecision(index, STEP_IDS.w1, "preview");
  if (decision.reason !== undefined) return null;
  const extrasOk = decision.entries.every(
    (item) =>
      item.fields.data_class === "synthetic" &&
      item.fields.applies_to === "preview" &&
      item.fields.revoked_if === "real-data-detected",
  );
  return extrasOk ? decision : null;
}

function latestDecision(index, stepId, environment) {
  const untimed = untimedDecision(index, stepId, environment);
  if (untimed !== null) return untimed;
  const list = entriesOf(index, stepId, environment);
  if (list.length === 0) {
    return {
      reason: "no-entry",
      detail: `no counting ${stepId} entry for ${environment}`,
    };
  }
  const time = Math.max(...list.map((item) => item.time));
  const atLatest = list.filter((item) => item.time === time);
  if (!atLatest.every((item) => item.pass)) {
    return {
      reason: "latest-not-pass",
      detail: `the latest ${stepId} entry for ${environment}, at ${isoOf(time)}, is not PASS`,
    };
  }
  return { time, earliest: time, entries: atLatest };
}

/** True for a database name an `images-on` entry may carry. */
const isDatabaseName = (value) =>
  typeof value === "string" &&
  DATABASE_NAME.test(value) &&
  !SERVER_DATABASES.has(value);

/**
 * The collMod's decision. `images-on` runs once per database, so each entry
 * names its `database`, and the latest entry of every database must be PASS:
 * a later PASS for one database cannot hide a FAIL for another. `time` is
 * the latest of those, `earliest` the earliest, which the order checks.
 * Database names are counted, never printed.
 */
function collModDecision(index, stepId, environment) {
  const untimed = untimedDecision(index, stepId, environment);
  if (untimed !== null) return untimed;
  const list = entriesOf(index, stepId, environment);
  if (list.length === 0) return latestDecision(index, stepId, environment);
  const unnamed = list.filter(
    (item) => !isDatabaseName(item.fields.database),
  ).length;
  if (unnamed > 0) {
    return {
      reason: "no-database",
      detail: `${unnamed} ${stepId} entries for ${environment} name no valid database`,
    };
  }
  const byDatabase = new Map();
  for (const item of list) {
    if (!byDatabase.has(item.fields.database))
      byDatabase.set(item.fields.database, []);
    byDatabase.get(item.fields.database).push(item);
  }
  const latest = [];
  let failing = 0;
  for (const items of byDatabase.values()) {
    const time = Math.max(...items.map((item) => item.time));
    latest.push(time);
    if (!items.filter((item) => item.time === time).every((item) => item.pass))
      failing += 1;
  }
  if (failing > 0) {
    return {
      reason: "latest-not-pass",
      detail: `the latest ${stepId} entry for ${environment} is not PASS for ${failing} of ${byDatabase.size} databases`,
    };
  }
  return {
    time: Math.max(...latest),
    earliest: Math.min(...latest),
    databases: byDatabase.size,
    entries: list,
  };
}

/** The earliest PASS time of a step at or after `from`, or null. */
function earliestPassFrom(index, stepId, environment, from) {
  const times = entriesOf(index, stepId, environment)
    .filter((item) => item.pass && item.time >= from)
    .map((item) => item.time);
  return times.length === 0 ? null : Math.min(...times);
}

/** The latest PASS entry's time for a step, whatever came after it, or null. */
function latestPassTime(index, stepId, environment) {
  const times = entriesOf(index, stepId, environment)
    .filter((item) => item.pass)
    .map((item) => item.time);
  return times.length === 0 ? null : Math.max(...times);
}

/**
 * The latest `images-on` time the seeding archive must postdate: every
 * `images-on` entry at or before the stream open that followed this archive.
 * An `images-on` after that open (a collection created during D4) does not
 * date the archive; one before it does, and needs a fresh archive (runbook
 * section 7). Without such an open, every `images-on` entry counts. Null
 * when no entry counts.
 */
function collModBound(ctx, archiveTime) {
  const open = latestDecision(ctx.index, STEP_IDS.streamOpen, ctx.environment);
  const cutoff =
    open.reason === undefined && open.time >= archiveTime
      ? open.time
      : Infinity;
  const times = entriesOf(ctx.index, STEP_IDS.collMod, ctx.environment)
    .map((item) => item.time)
    .filter((time) => time <= cutoff);
  return times.length === 0 ? null : Math.max(...times);
}

/** The §3.1 archive rule and the collMod rule for the seeding archive entry. */
function seedArchiveRule(id, decision, collModTime, lastApply) {
  if (decision.entries.length > 1) {
    return notMet(
      id,
      "ambiguous-latest-entry",
      `${decision.entries.length} ${STEP_IDS.seedArchive} entries share the latest time ${isoOf(decision.time)}`,
    );
  }
  let stamp;
  try {
    stamp = archiveStampFromKey(decision.entries[0].fields.archive_key);
  } catch (error) {
    if (!(error instanceof ArchiveAgeError)) throw error;
    return notMet(
      id,
      error.code,
      "the entry's archive_key is not a final backup key with a real UTC stamp",
    );
  }
  if (collModTime !== null && stamp <= collModTime) {
    return notMet(
      id,
      "archive-not-newer-than-collmod",
      `the archive is stamped ${isoOf(stamp)}, not after ${STEP_IDS.collMod} at ${isoOf(collModTime)}`,
    );
  }
  if (lastApply != null && typeof lastApply.code === "string") {
    const code = ERROR_CODE.test(lastApply.code)
      ? lastApply.code
      : "LAST_APPLY_UNREADABLE";
    return notMet(
      id,
      code,
      "the last purge or backfill apply cannot be read from the ledger",
    );
  }
  if (lastApply != null && !Number.isSafeInteger(lastApply.appliedAt)) {
    return notMet(
      id,
      "LAST_APPLY_UNREADABLE",
      "the last purge or backfill apply has no usable time",
    );
  }
  if (lastApply != null && stamp <= lastApply.appliedAt) {
    return notMet(
      id,
      "ARCHIVE_NOT_NEWER_THAN_LAST_APPLY",
      `the archive is stamped ${isoOf(stamp)}, not after the last purge or backfill apply at ${isoOf(lastApply.appliedAt)}`,
    );
  }
  return met(
    id,
    `PASS at ${isoOf(decision.time)}; archive stamped ${isoOf(stamp)}`,
  );
}

function prerequisites(ctx) {
  const results = new Map();
  // For each step that came in order: from when a later step may follow it.
  const followFrom = new Map();
  const ordered = ORDER[ctx.environment].stages.flat();
  const ids = [
    ...ordered,
    ...CRITERIA.filter(
      (id) => id in PREREQUISITE_STEPS && !ordered.includes(id),
    ),
  ];
  for (const id of ids) {
    const { stepId, environment = ctx.environment } = PREREQUISITE_STEPS[id];
    let viaWaiver = false;
    let decision =
      id === "prereq-collmod"
        ? collModDecision(ctx.index, stepId, environment)
        : latestDecision(ctx.index, stepId, environment);
    if (decision.reason !== undefined) {
      const waiver =
        ctx.environment === "preview" &&
        (id === "prereq-g1" || id === "prereq-g2")
          ? waiverDecision(ctx.index)
          : null;
      if (waiver === null) {
        results.set(id, notMet(id, decision.reason, decision.detail));
        continue;
      }
      viaWaiver = true;
      decision = waiver;
    }
    if (NEEDS_APPLIED_AT.has(id)) {
      const missing = entriesOf(ctx.index, stepId, environment).filter(
        (item) => !item.applied,
      ).length;
      if (missing > 0) {
        results.set(
          id,
          notMet(
            id,
            "no-applied-at",
            `${missing} ${stepId} entries for ${environment} have no applied_at; approved_at comes before the apply`,
          ),
        );
        continue;
      }
    }
    const predecessors = predecessorsOf(id, ctx.environment);
    const waiting = predecessors.filter(
      (other) => results.get(other).status !== "MET",
    );
    if (waiting.length > 0) {
      results.set(
        id,
        notMet(id, "previous-step-not-met", `waits for ${waiting.join(", ")}`),
      );
      continue;
    }
    const previous = Math.max(
      -Infinity,
      ...predecessors.map((other) => followFrom.get(other)),
    );
    if (decision.earliest < previous) {
      results.set(
        id,
        notMet(
          id,
          "before-previous-step",
          `${isoOf(decision.earliest)} is before a previous step at ${isoOf(previous)}`,
        ),
      );
      continue;
    }
    followFrom.set(
      id,
      viaWaiver
        ? earliestPassFrom(ctx.index, STEP_IDS.w1, "preview", previous)
        : RERUNNABLE.has(id)
          ? earliestPassFrom(ctx.index, stepId, environment, previous)
          : decision.time,
    );
    let result;
    if (viaWaiver) {
      result = met(id, `via ${STEP_IDS.w1}`);
    } else if (id === "prereq-seed-archive") {
      result = seedArchiveRule(
        id,
        decision,
        collModBound(ctx, decision.time),
        ctx.lastApply,
      );
    } else if (id === "prereq-collmod") {
      result = met(
        id,
        `PASS at ${isoOf(decision.time)}; ${decision.databases} databases`,
      );
    } else {
      result = met(id, `PASS at ${isoOf(decision.time)}`);
    }
    results.set(id, result);
  }
  return results;
}

function nightlyCompares(ctx) {
  const id = "nightly-compares";
  const { nights } = PROFILES[ctx.environment];
  if (ctx.evidence === null)
    return notMet(
      id,
      "no-evidence-dir",
      `streak 0 of ${nights}; no evidence directory was given`,
    );
  const opened = latestPassTime(
    ctx.index,
    STEP_IDS.streamOpen,
    ctx.environment,
  );
  if (opened === null) {
    return notMet(
      id,
      "no-stream-open",
      `streak 0 of ${nights}; no counting ${STEP_IDS.streamOpen} PASS entry for ${ctx.environment}`,
    );
  }
  const openedOn = utcDateOf(opened);
  const today = utcDateOf(ctx.now);
  const yesterday = utcDateOf(ctx.now - DAY_MS);
  // A compare-night file that was ignored stands for a night that cannot be
  // trusted (a missed canary behind an EXACT verdict, an unknown field). It
  // fails the criterion rather than drop out of the streak, which would let
  // the night before it count as the newest. An environment the file does
  // not state readably could be this one.
  const unreadable = (ctx.evidence.unreadableNights ?? []).filter(
    (item) =>
      item.environment === ctx.environment ||
      !ENVIRONMENTS.includes(item.environment),
  ).length;
  const unreadableText = `${unreadable} ${EVIDENCE_SCHEMAS.compareNight} files for ${ctx.environment} cannot be read; each is listed under ignored`;

  const byNight = new Map();
  for (const { file, record } of ctx.evidence.compareNights ?? []) {
    if (record.environment !== ctx.environment) continue;
    if (record.night > today) {
      ctx.ignored.push({ file, rule: "future-night" });
      continue;
    }
    if (!byNight.has(record.night)) byNight.set(record.night, []);
    byNight.get(record.night).push({ file, record });
  }
  for (const items of byNight.values()) {
    if (items.length > 1)
      for (const { file } of items)
        ctx.ignored.push({ file, rule: "duplicate-night" });
  }
  if (byNight.size === 0)
    return unreadable > 0
      ? notMet(
          id,
          "unreadable-night",
          `streak 0 of ${nights}; ${unreadableText}`,
        )
      : notMet(
          id,
          "no-nights",
          `streak 0 of ${nights}; no compare nights for ${ctx.environment}`,
        );

  const counts = (night) => {
    const items = byNight.get(night);
    return (
      items?.length === 1 && night >= openedOn && isExactNight(items[0].record)
    );
  };
  const newest = [...byNight.keys()].sort().at(-1);
  let streak = 0;
  for (let night = newest; counts(night); night = dayBefore(night)) streak += 1;
  const detail = `streak ${streak} of ${nights}; newest night ${newest}; stream opened ${openedOn}`;
  if (unreadable > 0)
    return notMet(id, "unreadable-night", `${detail}; ${unreadableText}`);
  if (newest < yesterday)
    return notMet(
      id,
      "stale",
      `${detail}; the newest night is before ${yesterday}`,
    );
  if (streak < nights) return notMet(id, "streak-short", detail);
  return met(id, detail);
}

const METRIC_CRITERIA = Object.freeze([
  ["dead-letters", "dead_letters"],
  ["namespaces-without-images", "namespaces_without_images"],
  ["unmapped-events", "unresolved_unmapped_events"],
]);

function bridgeMetrics(ctx) {
  const all = (reason, detail) =>
    METRIC_CRITERIA.map(([id]) => notMet(id, reason, detail));
  if (ctx.evidence === null)
    return all("no-evidence-dir", "no evidence directory was given");
  const exports = [];
  for (const { file, record } of ctx.evidence.bridgeMetrics ?? []) {
    if (record.environment !== ctx.environment) continue;
    const time = instantOf(record.exported_at);
    if (time > ctx.now + CLOCK_SKEW_MS)
      ctx.ignored.push({ file, rule: "future-export" });
    else exports.push({ time, record });
  }
  if (exports.length === 0)
    return all("no-metrics", `no bridge metrics export for ${ctx.environment}`);
  const newest = Math.max(...exports.map((item) => item.time));
  if (ctx.now - newest > METRICS_MAX_AGE_HOURS * HOUR_MS) {
    return all(
      "stale-metrics",
      `the newest export, at ${isoOf(newest)}, is older than ${METRICS_MAX_AGE_HOURS} h`,
    );
  }
  // Several exports at the newest time: the worst count decides.
  const atNewest = exports
    .filter((item) => item.time === newest)
    .map((item) => item.record);
  return METRIC_CRITERIA.map(([id, field]) => {
    const count = Math.max(...atNewest.map((record) => record[field]));
    const detail = `${count} in the export at ${isoOf(newest)}`;
    return count === 0 ? met(id, detail) : notMet(id, "nonzero", detail);
  });
}

const saturatingAdd = (a, b) => Math.min(a + b, Number.MAX_SAFE_INTEGER);

function coverage(ctx) {
  const id = "coverage";
  const min = ctx.coverageMin;
  if (!Number.isSafeInteger(min) || min < 1) {
    return notMet(
      id,
      "coverage-min-unset",
      "the coverage minimum N is an open founder decision; pass --coverage-min <N>",
    );
  }
  if (ctx.evidence === null)
    return notMet(id, "no-evidence-dir", "no evidence directory was given");
  if (ctx.expectedCollections.length === 0)
    return notMet(id, "no-expected-collections", "no collection is expected");

  const { coverageEnvironments, coverageSources } = PROFILES[ctx.environment];
  const expected = new Set(ctx.expectedCollections);
  const zeroes = () => Object.fromEntries(COVERAGE_OPS.map((op) => [op, 0]));
  const total = new Map(
    ctx.expectedCollections.map((name) => [name, zeroes()]),
  );
  const withoutWorkload = new Map(
    ctx.expectedCollections.map((name) => [name, zeroes()]),
  );
  const unexpected = new Set();
  for (const { file, record } of ctx.evidence.coverage ?? []) {
    if (!coverageEnvironments.includes(record.environment)) continue;
    const counted = coverageSources.some(
      (item) =>
        item.environment === record.environment &&
        item.source === record.source,
    );
    if (!counted) {
      ctx.ignored.push({ file, rule: "source-not-counted" });
      continue;
    }
    const previewWorkload =
      record.environment === "preview" && record.source === "workload";
    for (const row of record.collections) {
      if (!expected.has(row.collection)) {
        unexpected.add(row.collection);
        continue;
      }
      for (const op of COVERAGE_OPS) {
        total.get(row.collection)[op] = saturatingAdd(
          total.get(row.collection)[op],
          row[op],
        );
        if (!previewWorkload) {
          withoutWorkload.get(row.collection)[op] = saturatingAdd(
            withoutWorkload.get(row.collection)[op],
            row[op],
          );
        }
      }
    }
  }

  const short = [];
  let toppedUp = 0;
  for (const name of ctx.expectedCollections) {
    for (const op of COVERAGE_OPS) {
      if (total.get(name)[op] < min) short.push(`${name}/${op}`);
      else if (withoutWorkload.get(name)[op] < min) toppedUp += 1;
    }
  }
  const pairs = ctx.expectedCollections.length * COVERAGE_OPS.length;
  const parts = [
    `N ${min}`,
    `${pairs - short.length} of ${pairs} pairs reached N`,
  ];
  if (short.length > 0) {
    const named = short.slice(0, MAX_NAMED_PAIRS).join(", ");
    const more =
      short.length > MAX_NAMED_PAIRS
        ? ` +${short.length - MAX_NAMED_PAIRS} more`
        : "";
    parts.push(`short: ${named}${more}`);
  }
  parts.push(
    `${toppedUp} pairs reached ${min} only through preview workload counts`,
  );
  if (unexpected.size > 0)
    parts.push(
      `${unexpected.size} evidence collections are not in the code contracts`,
    );
  return short.length > 0
    ? notMet(id, "pairs-short", parts.join("; "))
    : met(id, parts.join("; "));
}

function ledgerStep(ctx, id, stepId) {
  const decision = latestDecision(ctx.index, stepId, ctx.environment);
  if (decision.reason !== undefined)
    return notMet(id, decision.reason, decision.detail);
  return met(id, `PASS at ${isoOf(decision.time)}`);
}

/**
 * The exit for one environment. `ledger` is readLedger's result, `evidence`
 * readEvidence's (or null when no directory was given), `coverageMin` the
 * founder's N (or null), `expectedCollections` the collection names that must
 * reach N, `lastApply` lastLedgeredApply's result (`{ appliedAt }` or null),
 * or `{ code }` when it threw, and `now` epoch ms. Returns `{ environment,
 * exit, criteria: [{ id, status, gating, reason, detail }], ignored }`.
 */
export function evaluateD4Exit({
  environment,
  ledger,
  evidence,
  coverageMin,
  expectedCollections,
  lastApply,
  now,
}) {
  if (!ENVIRONMENTS.includes(environment))
    throw new TypeError("environment must be production or preview");
  if (!Number.isFinite(now))
    throw new TypeError("now must be epoch milliseconds");
  const collections = [...new Set(expectedCollections ?? [])];
  if (
    !collections.every(
      (name) => typeof name === "string" && COLLECTION_NAME.test(name),
    )
  ) {
    throw new TypeError("an expected collection name is not printable");
  }
  const ignored = [];
  const ctx = {
    environment,
    evidence: evidence ?? null,
    coverageMin,
    expectedCollections: collections,
    lastApply,
    now,
    ignored,
    index: indexLedger(ledger, ignored),
    times: new Map(),
  };
  const found = prerequisites(ctx);
  found.set("nightly-compares", nightlyCompares(ctx));
  found.set("coverage", coverage(ctx));
  for (const item of bridgeMetrics(ctx)) found.set(item.id, item);
  found.set(
    "conformance-14-2-b",
    ledgerStep(ctx, "conformance-14-2-b", STEP_IDS.conformance),
  );
  found.set(
    "kill-and-resume",
    ledgerStep(ctx, "kill-and-resume", STEP_IDS.killResume),
  );

  const { gating } = PROFILES[environment];
  const criteria = CRITERIA.map((id) => {
    const { status, reason, detail } = found.get(id);
    return { id, status, gating: gating.includes(id), reason, detail };
  });
  const exit = criteria.every((item) => !item.gating || item.status === "MET")
    ? "MET"
    : "NOT_MET";
  return {
    environment,
    exit,
    criteria,
    ignored: [
      ...(ledger?.ignored ?? []),
      ...(evidence?.ignored ?? []),
      ...ignored,
    ].map(printableIgnored),
  };
}

/** The text report, one string per line. */
export function formatReport(result) {
  const gating = result.criteria.filter((item) => item.gating);
  const gatingMet = gating.filter((item) => item.status === "MET").length;
  const lines = [
    `d4-exit-status: environment ${result.environment}, exit ${result.exit} (${gatingMet} of ${gating.length} gating criteria MET)`,
  ];
  const width = Math.max(...result.criteria.map((item) => item.id.length));
  for (const item of result.criteria) {
    const why = item.reason ? `${item.reason}: ` : "";
    lines.push(
      `  ${item.status.padEnd(7)}  ${(item.gating ? "gating" : "info").padEnd(6)}  ${item.id.padEnd(width)}  ${why}${item.detail}`,
    );
  }
  const ignored = result.ignored ?? [];
  if (ignored.length > 0) {
    lines.push(`ignored (${ignored.length}):`);
    for (const item of ignored) lines.push(`  ${item.file}: ${item.rule}`);
  }
  return lines;
}

// ------------------------------------------------------------------ CLI

const REPO_ROOT = fileURLToPath(new URL("../../", import.meta.url));
const USAGE =
  "usage: node scripts/migration/d4-exit-status.mjs --env production|preview [--ledger <dir>] [--evidence <dir>] [--coverage-min <N>] [--json]";
const VALUE_FLAGS = new Set([
  "--env",
  "--ledger",
  "--evidence",
  "--coverage-min",
]);
const BOOLEAN_FLAGS = new Set(["--json"]);
const POSITIVE_INTEGER = /^[1-9][0-9]{0,15}$/;

/** `{ options }` or `{ error }`; an error names a known flag at most, never a value. */
function parseArgs(argv) {
  const seen = new Map();
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (BOOLEAN_FLAGS.has(arg) || VALUE_FLAGS.has(arg)) {
      if (seen.has(arg)) return { error: `${arg} is given more than once` };
      if (BOOLEAN_FLAGS.has(arg)) {
        seen.set(arg, true);
        continue;
      }
      const value = argv[i + 1];
      if (typeof value !== "string" || value === "" || value.startsWith("--"))
        return { error: `${arg} needs a value` };
      seen.set(arg, value);
      i += 1;
      continue;
    }
    return { error: "unknown argument (value not echoed)" };
  }
  const environment = seen.get("--env");
  if (environment === undefined) return { error: "--env is required" };
  if (!ENVIRONMENTS.includes(environment))
    return { error: "--env must be production or preview (value not echoed)" };
  let coverageMin = null;
  if (seen.has("--coverage-min")) {
    const raw = seen.get("--coverage-min");
    coverageMin = POSITIVE_INTEGER.test(raw) ? Number(raw) : NaN;
    if (!Number.isSafeInteger(coverageMin))
      return {
        error: "--coverage-min must be a positive integer (value not echoed)",
      };
  }
  return {
    options: {
      environment,
      ledger: seen.get("--ledger"),
      evidence: seen.get("--evidence"),
      coverageMin,
      json: seen.has("--json"),
    },
  };
}

const isDirectory = (path) => {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
};

/** The collection names of the committed code contracts, or of `contractsDir`. */
function contractCollections(contractsDir) {
  const dir =
    contractsDir === undefined
      ? undefined
      : pathToFileURL(`${resolve(contractsDir)}${sep}`);
  const names = loadCodeContracts(dir).map(
    (contract) => contract?.namespace?.collection,
  );
  if (
    names.length === 0 ||
    !names.every(
      (name) => typeof name === "string" && COLLECTION_NAME.test(name),
    )
  ) {
    throw new TypeError("a code contract names no printable collection");
  }
  return names;
}

export function main({
  argv = process.argv.slice(2),
  out = console.log,
  err = console.error,
  now = Date.now(),
  verify = verifyLedgerTree,
  root = REPO_ROOT,
  contractsDir,
} = {}) {
  const fail = (message) => {
    err(`d4-exit-status: ${message}`);
    return 2;
  };
  const parsed = parseArgs(argv);
  if (parsed.error !== undefined) {
    err(`d4-exit-status: ${parsed.error}`);
    err(USAGE);
    return 2;
  }
  const { environment, coverageMin, json } = parsed.options;
  const ledgerRoot =
    parsed.options.ledger === undefined
      ? join(root, dirname(LEDGER_ENTRIES_DIR))
      : resolve(parsed.options.ledger);
  if (!isDirectory(ledgerRoot))
    return fail("the ledger directory cannot be read");

  let ledger;
  try {
    ledger = readLedger({ root: ledgerRoot, verify });
  } catch {
    return fail("the ledger cannot be read");
  }
  if (ledger.cannotVerify) {
    return fail(
      "ssh-keygen could not run, so the ledger signatures cannot be checked; refusing to report",
    );
  }

  // The §3.1 archive rule reads every entry, signed or not; a refusal is
  // reported by its code alone.
  let lastApply;
  try {
    lastApply = lastLedgeredApply({ entriesDir: join(ledgerRoot, "entries") });
  } catch (error) {
    if (!(error instanceof ArchiveAgeError))
      return fail("the ledger cannot be read");
    lastApply = { code: error.code };
  }

  let evidence = null;
  if (parsed.options.evidence !== undefined) {
    const dir = resolve(parsed.options.evidence);
    if (!isDirectory(dir)) return fail("the evidence directory cannot be read");
    try {
      evidence = readEvidence({ dir });
    } catch {
      return fail("an evidence file cannot be read");
    }
  }

  let expectedCollections;
  try {
    expectedCollections = contractCollections(contractsDir);
  } catch {
    return fail("the code contracts cannot be read");
  }

  // An error message may quote what it rejected, so none is printed.
  let result;
  try {
    result = evaluateD4Exit({
      environment,
      ledger,
      evidence,
      coverageMin,
      expectedCollections,
      lastApply,
      now,
    });
  } catch {
    return fail("the report cannot be built");
  }
  if (json) out(JSON.stringify(result, null, 2));
  else for (const line of formatReport(result)) out(line);
  return result.exit === "MET" ? 0 : 1;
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
