#!/usr/bin/env node
/**
 * mongo-auth-census — who authenticates to MongoDB, read from its own logs
 * (#3030, plan G0-b).
 *
 * WHY. G6 (least-privilege roles) and the "no external writer" proof both need
 * the list of principals that actually connect to production Mongo, and the
 * application each one connects from. mongod already logs both: every
 * authentication ("Successfully authenticated", id 5286306, or "Authentication
 * failed", id 5286307) names the user, auth database and mechanism, and every
 * driver handshake ("client metadata", id 51800) names the appName. The two are
 * separate lines joined only by the connection context (`ctx: "conn123"`), so
 * this script joins them within one run.
 *
 * WHAT IT READS. stdin only: `railway logs --json` lines (the mongod line kept
 * as `message`, or its fields lifted into attributes, nested or flattened as
 * `attr.user`) or plain mongod JSON log lines. It is dependency-free and makes
 * no network calls.
 *
 * WHAT IT WRITES. A strict allowlist, never a raw line: user, auth database,
 * appName, mechanism, success and failure counts, first and last UTC dates, and
 * line totals. IPs, hosts, ports, connection ids, error text and every other
 * field (slow-query command documents can hold customer values) are dropped on
 * read. A label that is client-controlled and shaped like a host, an address, a
 * URI or an email, or that carries control or bidi characters, is reported as
 * "(redacted)". A missing appName is "(none)". Malformed lines are counted as
 * skipped and never printed. Output is sorted, so the same input gives the same
 * bytes and the same SHA-256.
 *
 * FAILS CLOSED. An authentication or client-metadata line it recognises but
 * cannot attribute (no user, or no attributes) means the log format is not the
 * one this script reads, so a census built from the rest would undercount
 * silently. Such a run, and a run that recognises no authentication or
 * metadata line at all (usually the wrong service), writes nothing and exits 4.
 *
 * USAGE.
 *   railway logs ... --json | node scripts/migration/mongo-auth-census.mjs > day.pairs.json
 *   node scripts/migration/mongo-auth-census.mjs --merge day1.pairs.json day2.pairs.json ...
 *   node scripts/migration/mongo-auth-census.mjs --summary week.pairs.json
 *
 * Runbook: docs/migration/g0b-auth-census.md. Exit 0 done, 1 an input file is
 * invalid, 2 a usage error, 3 no input lines (usually the wrong service, window
 * or Railway login), 4 the input is not a log this script can read in full.
 */
import { createHash } from "node:crypto";
import { readFileSync, realpathSync } from "node:fs";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

export const SCHEMA = "mongo-auth-census/v1";

const NONE = "(none)";
const REDACTED = "(redacted)";
const OTHER = "(other)";
const SENTINELS = new Set([NONE, REDACTED, OTHER]);

// The message text is stable across mongod versions; the ids are the 6.0+ ones.
const KIND_BY_MESSAGE = new Map([
  ["Successfully authenticated", "succeeded"],
  ["Authentication failed", "failed"],
  ["client metadata", "metadata"],
  ["MongoDB starting", "starting"],
]);
const KIND_BY_ID = new Map([
  [5286306, "succeeded"],
  [5286307, "failed"],
  [51800, "metadata"],
  [4615611, "starting"],
]);

const MECHANISMS = new Set([
  "GSSAPI",
  "MONGODB-AWS",
  "MONGODB-CR",
  "MONGODB-OIDC",
  "MONGODB-X509",
  "PLAIN",
  "SCRAM-SHA-1",
  "SCRAM-SHA-256",
]);

const MAX_LABEL = 128;
const TLDS =
  "com|net|org|io|dev|app|internal|cloud|co|th|local|localdomain|invalid|example|test";
const UNSAFE_LABEL = [
  // Control, format (bidi, zero-width), private-use and unassigned code points.
  /[\p{Cc}\p{Cf}\p{Co}\p{Cn}\p{Zl}\p{Zp}]/u,
  /\b\d{1,3}(?:\.\d{1,3}){3}\b/,
  // IPv6: two colons with at most one hex group between them (`::` included).
  /:[0-9a-f]{0,4}:/i,
  /[a-z0-9-]:\d{2,5}\b/i,
  /:\/\//,
  /@[^@\s]*\./,
  /\blocalhost\b/i,
  new RegExp(
    `(?:^|[^a-z0-9-])(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\\.)+(?:${TLDS})(?![a-z0-9-])`,
    "i",
  ),
];

const LINE_KEYS = [
  "total",
  "authSucceeded",
  "authFailed",
  "clientMetadata",
  "unattributed",
  "other",
  "skipped",
];
const PAIR_KEYS = [
  "user",
  "db",
  "appName",
  "mechanism",
  "succeeded",
  "failed",
  "firstSeen",
  "lastSeen",
];
const DAY = /^\d{4}-\d{2}-\d{2}$/;

const USAGE = `Usage:
  <railway logs --json> | node scripts/migration/mongo-auth-census.mjs > day.pairs.json
  node scripts/migration/mongo-auth-census.mjs --merge <pairs.json>...
  node scripts/migration/mongo-auth-census.mjs --summary <pairs.json>
`;

/** An input-file problem. Its message names a rule, never a value. */
class CensusInputError extends Error {}

/** A label as it may be printed: null when absent, "(redacted)" when unsafe. */
function safeLabel(value) {
  if (typeof value !== "string") return null;
  const label = value.trim();
  if (label === "") return null;
  if (SENTINELS.has(label)) return label;
  if (label.length > MAX_LABEL) return REDACTED;
  return UNSAFE_LABEL.some((pattern) => pattern.test(label)) ? REDACTED : label;
}

function mechanismLabel(value) {
  if (typeof value !== "string" || value.trim() === "") return NONE;
  return MECHANISMS.has(value.trim()) ? value.trim() : OTHER;
}

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function parseObject(text) {
  try {
    const value = JSON.parse(text);
    return isObject(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

/** Railway can re-encode a lifted attribute as JSON text. */
function decoded(value) {
  if (typeof value !== "string" || !/^[{["]/.test(value.trim())) return value;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

const UNSAFE_KEYS = new Set(["__proto__", "constructor", "prototype"]);

/** Rebuilds `attr` from lifted attributes flattened as `attr.a.b` keys. */
function dottedAttr(outer) {
  let attr;
  for (const [key, value] of Object.entries(outer)) {
    if (!key.startsWith("attr.")) continue;
    const path = key.slice("attr.".length).split(".");
    if (path.some((part) => part === "" || UNSAFE_KEYS.has(part))) continue;
    attr ??= {};
    let node = attr;
    for (const part of path.slice(0, -1)) {
      if (!isObject(node[part])) node[part] = {};
      node = node[part];
    }
    node[path[path.length - 1]] = decoded(value);
  }
  return attr;
}

/** The UTC calendar date of an ISO 8601 timestamp or epoch milliseconds. */
function dayOf(value) {
  let ms;
  if (typeof value === "number") {
    ms = value;
  } else if (typeof value === "string") {
    const iso =
      /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})$/.exec(
        value.trim(),
      );
    if (iso === null) return null;
    const offset = iso[2].replace(/^([+-]\d{2})(\d{2})$/, "$1:$2");
    ms = Date.parse(`${iso[1]}${offset}`);
  } else {
    return null;
  }
  if (!Number.isFinite(ms)) return null;
  const date = new Date(ms);
  const year = date.getUTCFullYear();
  if (!(year >= 1970 && year <= 9999)) return null;
  return date.toISOString().slice(0, 10);
}

/**
 * One input line as a mongod record plus its UTC day, or null when malformed.
 * Accepts a plain mongod line, a Railway line whose `message` is the mongod
 * line, and a Railway line with the mongod fields lifted into attributes.
 */
function readLine(line) {
  const outer = parseObject(line);
  if (outer === undefined) return null;
  let record;
  let fallbackTime;
  if (typeof outer.msg === "string") {
    record = outer;
  } else if (typeof outer.message === "string") {
    fallbackTime = outer.timestamp;
    const message = outer.message.trim();
    if (message.startsWith("{")) {
      record = parseObject(message);
      if (record === undefined) return null;
    } else {
      record = {
        ...outer,
        msg: message,
        attr: outer.attr ?? dottedAttr(outer),
      };
    }
  } else {
    return null;
  }
  const time = decoded(record.t);
  const day = dayOf(isObject(time) ? time.$date : time) ?? dayOf(fallbackTime);
  return { record, day };
}

function kindOf(record) {
  const byMessage = KIND_BY_MESSAGE.get(record.msg);
  if (byMessage !== undefined) return byMessage;
  return KIND_BY_ID.get(Number(decoded(record.id))) ?? "other";
}

function earlier(a, b) {
  if (a === null) return b;
  if (b === null) return a;
  return a < b ? a : b;
}

function later(a, b) {
  if (a === null) return b;
  if (b === null) return a;
  return a > b ? a : b;
}

function addPair(pairs, pair) {
  const key = JSON.stringify([
    pair.user,
    pair.db,
    pair.appName,
    pair.mechanism,
  ]);
  const existing = pairs.get(key);
  if (existing === undefined) {
    pairs.set(key, { ...pair });
    return;
  }
  existing.succeeded += pair.succeeded;
  existing.failed += pair.failed;
  existing.firstSeen = earlier(existing.firstSeen, pair.firstSeen);
  existing.lastSeen = later(existing.lastSeen, pair.lastSeen);
}

function compareText(a, b) {
  if (a < b) return -1;
  return a > b ? 1 : 0;
}

function comparePairs(a, b) {
  return (
    compareText(a.user, b.user) ||
    compareText(a.db, b.db) ||
    compareText(a.appName, b.appName) ||
    compareText(a.mechanism, b.mechanism)
  );
}

/** The canonical document: fixed key order, sorted pairs and days. */
function buildDocument({ lines, days, pairs }) {
  const sorted = [...pairs.values()].sort(comparePairs);
  const principal = (pair) => JSON.stringify([pair.user, pair.db]);
  const succeeded = new Set(
    sorted.filter((pair) => pair.succeeded > 0).map(principal),
  );
  const failedOnly = new Set(
    sorted
      .filter((pair) => pair.failed > 0 && !succeeded.has(principal(pair)))
      .map(principal),
  );
  return {
    schema: SCHEMA,
    days: [...days].sort(compareText),
    lines: Object.fromEntries(LINE_KEYS.map((key) => [key, lines[key]])),
    totals: {
      pairs: sorted.length,
      principals: succeeded.size,
      failedOnlyPrincipals: failedOnly.size,
      appNames: new Set(sorted.map((pair) => pair.appName)).size,
    },
    pairs: sorted.map((pair) =>
      Object.fromEntries(PAIR_KEYS.map((key) => [key, pair[key]])),
    ),
  };
}

/** A streaming reducer: push() each log line, then finish(). */
export function createCensus() {
  const lines = Object.fromEntries(LINE_KEYS.map((key) => [key, 0]));
  const days = new Set();
  // Connection ids restart at conn1 when mongod restarts, so each one is
  // scoped to the run of lines since the last "MongoDB starting".
  let epoch = 0;
  let unjoinable = 0;
  const appNames = new Map();
  const auths = new Map();
  const connection = (ctx) =>
    typeof ctx === "string" && ctx !== ""
      ? `${epoch}:${ctx}`
      : `${epoch}:\u0000${(unjoinable += 1)}`;
  const seen = (day) => {
    if (day !== null) days.add(day);
  };

  function push(rawLine) {
    const line = rawLine.replace(/^\uFEFF/, "");
    if (line.trim() === "") return;
    lines.total += 1;
    const entry = readLine(line);
    if (entry === null) {
      lines.skipped += 1;
      return;
    }
    const { record, day } = entry;
    const attr = decoded(record.attr);
    const kind = kindOf(record);
    if (kind === "metadata") {
      if (!isObject(attr)) {
        lines.unattributed += 1;
        return;
      }
      lines.clientMetadata += 1;
      seen(day);
      const key = connection(decoded(record.ctx));
      const name = isObject(attr) ? attr.doc?.application?.name : undefined;
      if (!appNames.has(key)) appNames.set(key, safeLabel(name) ?? NONE);
      return;
    }
    if (kind === "succeeded" || kind === "failed") {
      const user = isObject(attr)
        ? safeLabel(attr.user ?? attr.principalName)
        : null;
      if (user === null) {
        lines.unattributed += 1;
        return;
      }
      lines[kind === "succeeded" ? "authSucceeded" : "authFailed"] += 1;
      seen(day);
      const key = connection(decoded(record.ctx));
      if (!auths.has(key)) auths.set(key, []);
      auths.get(key).push({
        user,
        db: safeLabel(attr.db ?? attr.authenticationDatabase) ?? NONE,
        mechanism: mechanismLabel(attr.mechanism),
        succeeded: kind === "succeeded" ? 1 : 0,
        failed: kind === "failed" ? 1 : 0,
        firstSeen: day,
        lastSeen: day,
      });
      return;
    }
    if (kind === "starting") epoch += 1;
    lines.other += 1;
    seen(day);
  }

  function finish() {
    const pairs = new Map();
    for (const [key, events] of auths) {
      const appName = appNames.get(key) ?? NONE;
      for (const event of events) addPair(pairs, { ...event, appName });
    }
    return buildDocument({ lines, days, pairs });
  }

  return { push, finish };
}

export function reduceLines(lines) {
  const census = createCensus();
  for (const line of lines) census.push(line);
  return census.finish();
}

export function serialize(doc) {
  return `${JSON.stringify(doc, null, 2)}\n`;
}

function isCount(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

function isLabel(value) {
  return typeof value === "string" && safeLabel(value) === value;
}

/** Checks a pairs document and returns its parts; throws a value-free error. */
function readDocument(value, label) {
  const fail = (rule) => {
    throw new CensusInputError(`${label}: ${rule}`);
  };
  if (!isObject(value) || value.schema !== SCHEMA) {
    fail(`not a ${SCHEMA} document`);
  }
  const { lines, days, pairs } = value;
  if (!isObject(lines) || !LINE_KEYS.every((key) => isCount(lines[key]))) {
    fail("line totals are missing or not counts");
  }
  const parts = LINE_KEYS.slice(1).reduce((sum, key) => sum + lines[key], 0);
  if (parts !== lines.total) fail("line totals do not add up");
  if (lines.unattributed !== 0) {
    fail("has unattributed lines; the reducer never writes such a file");
  }
  if (
    !Array.isArray(days) ||
    !days.every((day) => typeof day === "string" && DAY.test(day))
  ) {
    fail("days are not UTC dates");
  }
  if (!Array.isArray(pairs)) fail("pairs are missing");
  let succeeded = 0;
  let failed = 0;
  pairs.forEach((pair, index) => {
    const at = `pair ${index + 1}`;
    if (
      !isObject(pair) ||
      Object.keys(pair).some((key) => !PAIR_KEYS.includes(key))
    ) {
      fail(`${at}: unexpected shape`);
    }
    if (!["user", "db", "appName"].every((key) => isLabel(pair[key]))) {
      fail(`${at}: a label is not value-free`);
    }
    if (
      !MECHANISMS.has(pair.mechanism) &&
      pair.mechanism !== NONE &&
      pair.mechanism !== OTHER
    ) {
      fail(`${at}: unknown mechanism`);
    }
    if (
      !isCount(pair.succeeded) ||
      !isCount(pair.failed) ||
      pair.succeeded + pair.failed === 0
    ) {
      fail(`${at}: counts are not positive counts`);
    }
    const dates = [pair.firstSeen, pair.lastSeen];
    if (
      !dates.every(
        (day) => day === null || (typeof day === "string" && DAY.test(day)),
      )
    ) {
      fail(`${at}: dates are not UTC dates`);
    }
    if (dates.every((day) => day !== null) && pair.firstSeen > pair.lastSeen) {
      fail(`${at}: first seen is after last seen`);
    }
    succeeded += pair.succeeded;
    failed += pair.failed;
  });
  if (succeeded !== lines.authSucceeded || failed !== lines.authFailed) {
    fail("pair counts do not add up to the line totals");
  }
  return { lines, days, pairs };
}

/** Sums several pairs documents, e.g. one per day, into one. */
export function mergeDocuments(docs, labels = []) {
  const lines = Object.fromEntries(LINE_KEYS.map((key) => [key, 0]));
  const days = new Set();
  const pairs = new Map();
  docs.forEach((doc, index) => {
    const parts = readDocument(doc, labels[index] ?? `document ${index + 1}`);
    for (const key of LINE_KEYS) lines[key] += parts.lines[key];
    for (const day of parts.days) days.add(day);
    for (const pair of parts.pairs) addPair(pairs, pair);
  });
  return buildDocument({ lines, days, pairs });
}

function parseDocumentText(text, label) {
  try {
    return JSON.parse(text);
  } catch {
    // JSON.parse quotes the input in its message, so it is never echoed.
    throw new CensusInputError(`${label}: not valid JSON`);
  }
}

function cell(value) {
  return String(value).replaceAll("\\", "\\\\").replaceAll("|", "\\|");
}

/**
 * A markdown summary of one pairs file, with the SHA-256 of its bytes for the
 * ledger. Refuses a file that is not exactly what --merge would write, so the
 * digest always identifies a document this tool produced.
 */
export function renderSummary(text, label = "summary file") {
  const doc = mergeDocuments([parseDocumentText(text, label)], [label]);
  if (serialize(doc) !== text) {
    throw new CensusInputError(
      `${label}: not in canonical form; regenerate it with --merge`,
    );
  }
  const sha256 = createHash("sha256").update(text).digest("hex");
  const { days, lines, totals, pairs } = doc;
  const span =
    days.length === 0 ? "" : `, from ${days[0]} to ${days[days.length - 1]}`;
  const rows = pairs.map(
    (pair) =>
      `| ${PAIR_KEYS.map((key) => cell(pair[key] ?? "-")).join(" | ")} |`,
  );
  return [
    "# Mongo auth census",
    "",
    `- Schema: \`${SCHEMA}\``,
    `- SHA-256: \`${sha256}\``,
    `- Days covered (UTC): ${days.length}${span}`,
    `- Lines read: ${lines.total} (authentications succeeded ${lines.authSucceeded}, failed ${lines.authFailed}; client metadata ${lines.clientMetadata}; other ${lines.other}; skipped ${lines.skipped})`,
    `- Distinct principals (user and auth database): ${totals.principals}`,
    `- Users that only failed: ${totals.failedOnlyPrincipals}`,
    `- Distinct appNames, (none) included: ${totals.appNames}`,
    `- Pairs: ${totals.pairs}`,
    "",
    "| user | auth db | appName | mechanism | succeeded | failed | first seen | last seen |",
    "| --- | --- | --- | --- | ---: | ---: | --- | --- |",
    ...rows,
    "",
  ].join("\n");
}

function readInput(readFile, path, label) {
  let text;
  try {
    text = readFile(path);
  } catch {
    throw new CensusInputError(`${label}: cannot be read`);
  }
  return text;
}

export async function main({
  argv = process.argv.slice(2),
  stdin = process.stdin,
  out = (text) => process.stdout.write(text),
  err = (text) => process.stderr.write(`${text}\n`),
  readFile = (path) => readFileSync(path, "utf8"),
} = {}) {
  const [mode, ...rest] = argv;
  const files = rest.filter((arg) => !arg.startsWith("-"));
  const usageError = () => {
    err(
      "mongo-auth-census: unknown or incomplete arguments (values not echoed)",
    );
    err(USAGE.trimEnd());
    return 2;
  };
  try {
    if (mode === "--help" || mode === "-h") {
      if (rest.length > 0) return usageError();
      out(USAGE);
      return 0;
    }
    if (mode === "--merge") {
      if (files.length === 0 || files.length !== rest.length)
        return usageError();
      const labels = files.map(
        (_, index) => `--merge file ${index + 1} of ${files.length}`,
      );
      const docs = files.map((path, index) =>
        parseDocumentText(
          readInput(readFile, path, labels[index]),
          labels[index],
        ),
      );
      out(serialize(mergeDocuments(docs, labels)));
      return 0;
    }
    if (mode === "--summary") {
      if (files.length !== 1 || rest.length !== 1) return usageError();
      const label = "--summary file";
      out(renderSummary(readInput(readFile, files[0], label), label));
      return 0;
    }
    if (mode !== undefined) return usageError();

    const census = createCensus();
    const input = createInterface({ input: stdin, crlfDelay: Infinity });
    for await (const line of input) census.push(line);
    const doc = census.finish();
    if (doc.lines.total === 0) {
      err(
        "mongo-auth-census: no input lines; check the service name, the window and the Railway login",
      );
      return 3;
    }
    const { lines } = doc;
    if (lines.unattributed > 0) {
      err(
        `mongo-auth-census: ${lines.unattributed} authentication or client metadata lines could not be attributed; the log format is not the expected one, so nothing was written`,
      );
      return 4;
    }
    if (lines.authSucceeded + lines.authFailed + lines.clientMetadata === 0) {
      err(
        "mongo-auth-census: no authentication or client metadata line recognised; check the service name and the log format, nothing was written",
      );
      return 4;
    }
    out(serialize(doc));
    err(
      `mongo-auth-census: ${lines.total} lines, ${lines.authSucceeded} authentications succeeded, ${lines.authFailed} failed, ${lines.clientMetadata} client metadata, ${lines.skipped} skipped`,
    );
    return 0;
  } catch (error) {
    if (error instanceof CensusInputError) {
      err(`mongo-auth-census: ${error.message}`);
      return 1;
    }
    // An unexpected error's message could quote input, so only its type is shown.
    err(
      `mongo-auth-census: unexpected ${error?.name ?? "error"} (details not echoed)`,
    );
    return 1;
  }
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
  process.exitCode = await main();
}
