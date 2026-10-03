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
 * GRANTS MODE (#3015, G6). `--grants` answers the other half of the question:
 * what each principal is allowed to do. It reads one JSON document on stdin,
 * `{"usersInfo": <reply>, "rolesInfo": <reply>}`, holding the raw replies of
 * `{usersInfo: {forAllDBs: true}}` and `{rolesInfo: 1, showPrivileges: true,
 * showBuiltinRoles: true}`, both run on admin (so custom roles must be defined
 * in admin to resolve). The replies are piped straight in from the export and
 * never written to disk: they hold user names and ids. Plain, relaxed and
 * canonical Extended JSON are all read; in canonical form `ok` is a wrapped
 * number such as {"$numberDouble": "1.0"}. It keeps an allowlist only: user
 * and auth database, role bindings, each role's name, database, built-in flag
 * and inherited roles, and the resource and actions of each custom role's own
 * privileges. User ids, mechanisms, customData, authentication restrictions
 * and every other field are dropped on read, and names pass through the same
 * redaction as the log census. Each user's effective roles are the transitive
 * closure of its bindings. Built-in roles are judged by name (forbidden,
 * allowed, or unreviewed); custom roles by their privileges (anyResource,
 * all-database, database-wide or cluster writes, and user administration,
 * which includes any action on the admin auth catalog). A role the rolesInfo
 * reply does not list is unresolved, which fails the verdict closed.
 * The verdict is PASS only when there is at least one user and every violation
 * belongs to a principal named with `--exempt`. A reply that is not ok, carries
 * credentials (showCredentials), has no users or holds a shape this script
 * does not know writes nothing and exits 4. `--grants-summary` prints the
 * counts, the verdict and the SHA-256 of a grants file, and no name.
 *
 * USAGE.
 *   railway logs ... --json | node scripts/migration/mongo-auth-census.mjs > day.pairs.json
 *   node scripts/migration/mongo-auth-census.mjs --merge day1.pairs.json day2.pairs.json ...
 *   node scripts/migration/mongo-auth-census.mjs --summary week.pairs.json
 *   <mongosh usersInfo and rolesInfo export> | node scripts/migration/mongo-auth-census.mjs --grants --exempt break_glass@admin > grants.json
 *   node scripts/migration/mongo-auth-census.mjs --grants-summary grants.json
 *
 * Runbook: docs/migration/g0b-auth-census.md. Exit 0 done, 1 an input file is
 * invalid, 2 a usage error, 3 no input lines (usually the wrong service, window
 * or Railway login), 4 the input is not a log, or a pair of replies, that this
 * script can read in full. A grants census exits 0 even when it finds
 * violations; the verdict is in the document.
 */
import { createHash } from "node:crypto";
import { readFileSync, realpathSync } from "node:fs";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

import {
  NONE,
  OTHER,
  REDACTED,
  SENTINELS,
  safeLabel,
} from "./lib/safe-label.mjs";

export const SCHEMA = "mongo-auth-census/v1";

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
  <mongosh usersInfo and rolesInfo export> | node scripts/migration/mongo-auth-census.mjs --grants [--exempt <user@db>...] > grants.json
  node scripts/migration/mongo-auth-census.mjs --grants-summary <grants.json>
`;

/** An input-file problem. Its message names a rule, never a value. */
class CensusInputError extends Error {}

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

// ---------------------------------------------------------------------------
// Grants census (#3015, G6): usersInfo and rolesInfo replies, names only.
// ---------------------------------------------------------------------------

export const GRANTS_SCHEMA = "mongo-grants-census/v1";

/**
 * Built-in roles no G6 identity may hold: the plan's root, readWrite and
 * readWriteAnyDatabase, plus every built-in that writes data, restores it or
 * can grant itself more.
 */
export const FORBIDDEN_BUILTIN_ROLES = Object.freeze([
  "__system",
  "clusterAdmin",
  "dbAdmin",
  "dbAdminAnyDatabase",
  "dbOwner",
  "readWrite",
  "readWriteAnyDatabase",
  "restore",
  "root",
  "userAdmin",
  "userAdminAnyDatabase",
]);

/** Built-in roles reviewed for G6: the backup user, monitoring, plain reads. */
export const ALLOWED_BUILTIN_ROLES = Object.freeze([
  "backup",
  "clusterMonitor",
  "read",
]);

// Actions that only read. Any other action on a database-wide, all-database or
// cluster resource counts as a write. Pinned on purpose: a new read action is
// added here, in review.
const READ_ACTIONS = new Set([
  "changeStream",
  "collStats",
  "dbHash",
  "dbStats",
  "find",
  "indexStats",
  "killCursors",
  "listCollections",
  "listDatabases",
  "listIndexes",
  "listSearchIndexes",
  "planCacheRead",
  "replSetGetStatus",
  "serverStatus",
]);

// Actions that manage users or roles, on any resource: each one is a path to
// more privilege than the role was granted.
const USER_ADMIN_ACTIONS = new Set([
  "changeCustomData",
  "changePassword",
  "createRole",
  "createUser",
  "dropRole",
  "dropUser",
  "grantRole",
  "revokeRole",
  "setAuthenticationRestriction",
]);

// The auth catalog in admin. Reading it exposes stored credential keys and
// writing it creates or changes users and roles directly, the path that makes
// restore forbidden, so any action a custom role holds on it counts as user
// administration.
const AUTH_CATALOG = new Set(["system.roles", "system.users", "system.version"]);

const PRIVILEGE_RULES = new Set([
  "privilege:all-databases",
  "privilege:anyResource",
  "privilege:cluster-write",
  "privilege:db-wide-write",
  "privilege:user-admin",
]);

const GRANTS_STDIN_CAP = 16 * 1024 * 1024;
const ACTION_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const GRANTS_USER_KEYS = ["user", "db", "roles", "effectiveRoles", "violations"];
const GRANTS_ROLE_KEYS = ["role", "db", "roles", "privileges"];
const PRIVILEGE_KEYS = ["resource", "actions"];

/** The replies are not ones this census can read in full. Names a rule only. */
class GrantsShapeError extends Error {
  name = "GrantsShapeError";
}

function shapeFail(rule) {
  throw new GrantsShapeError(rule);
}

function isName(value) {
  return typeof value === "string" && value.trim() !== "";
}

function hasExactKeys(value, keys) {
  const actual = Object.keys(value);
  return (
    actual.length === keys.length && keys.every((key, i) => actual[i] === key)
  );
}

/** "name@db" for printing; each part passes through safeLabel. */
function qualified(name, db) {
  return `${safeLabel(name) ?? REDACTED}@${safeLabel(db) ?? REDACTED}`;
}

/** Splits "name@db" at its last "@"; null when either part is not a label. */
function splitQualified(value) {
  if (typeof value !== "string") return null;
  const at = value.lastIndexOf("@");
  if (at <= 0 || at === value.length - 1) return null;
  const name = value.slice(0, at);
  const db = value.slice(at + 1);
  return isLabel(name) && isLabel(db) ? { name, db } : null;
}

/**
 * An --exempt value as written, or null. A redaction sentinel is refused, so
 * "(redacted)@admin" can never exempt every user whose name was redacted.
 */
function exemptPrincipal(value) {
  const parts = splitQualified(value);
  if (parts === null) return null;
  return SENTINELS.has(parts.name) || SENTINELS.has(parts.db) ? null : value;
}

function roleKey({ role, db }) {
  return JSON.stringify([role, db]);
}

function readBinding(value, at) {
  if (!isObject(value) || !isName(value.role) || !isName(value.db)) {
    shapeFail(`${at}: a role binding lacks role or db`);
  }
  return { role: value.role, db: value.db };
}

function readBindings(value, at) {
  if (!Array.isArray(value)) shapeFail(`${at}: role bindings are not a list`);
  return value.map((entry, index) => readBinding(entry, `${at} binding ${index + 1}`));
}

/**
 * A privilege resource as a label and a kind. Only the shapes a custom role can
 * carry and this census can judge are known; anything else fails closed.
 */
function readResource(resource) {
  if (!isObject(resource)) return null;
  const keys = Object.keys(resource).sort(compareText).join(",");
  if (keys === "anyResource" && resource.anyResource === true) {
    return { kind: "anyResource", label: "anyResource" };
  }
  if (keys === "cluster" && resource.cluster === true) {
    return { kind: "cluster", label: "cluster" };
  }
  if (keys !== "collection,db") return null;
  const { db, collection } = resource;
  if (typeof db !== "string" || typeof collection !== "string") return null;
  // Database names cannot contain "."; one that does is not a real resource.
  if (db !== "" && (!isName(db) || db.includes("."))) return null;
  if (collection !== "" && !isName(collection)) return null;
  // "*" is the label of an empty name, so a name that is "*" would be read as
  // a whole database or every database. Refused rather than printed ambiguously.
  if (db === "*" || collection === "*") return null;
  const dbLabel = db === "" ? "*" : (safeLabel(db) ?? REDACTED);
  const collLabel = collection === "" ? "*" : (safeLabel(collection) ?? REDACTED);
  let kind = "collection";
  if (db === "") kind = "all-databases";
  else if (collection === "") kind = "database";
  const authCatalog =
    (db === "admin" || db === "") && AUTH_CATALOG.has(collection);
  return { kind, label: `${dbLabel}.${collLabel}`, authCatalog };
}

function readPrivilege(value, at) {
  if (!isObject(value) || !Array.isArray(value.actions)) {
    shapeFail(`${at}: lacks resource or actions`);
  }
  const resource = readResource(value.resource);
  if (resource === null) shapeFail(`${at}: unknown resource shape`);
  if (
    !value.actions.every(
      (action) => typeof action === "string" && ACTION_NAME.test(action),
    )
  ) {
    shapeFail(`${at}: an action is not an action name`);
  }
  return { resource, actions: [...value.actions] };
}

/** The rules one custom role breaks through its own privileges. */
function privilegeRules(privileges) {
  const rules = new Set();
  for (const { resource, actions } of privileges) {
    const writes = actions.some((action) => !READ_ACTIONS.has(action));
    if (resource.kind === "anyResource") rules.add("privilege:anyResource");
    if (writes && resource.kind === "all-databases") {
      rules.add("privilege:all-databases");
    }
    if (writes && resource.kind === "database") {
      rules.add("privilege:db-wide-write");
    }
    if (writes && resource.kind === "cluster") {
      rules.add("privilege:cluster-write");
    }
    if (
      resource.authCatalog ||
      actions.some((action) => USER_ADMIN_ACTIONS.has(action))
    ) {
      rules.add("privilege:user-admin");
    }
  }
  return [...rules];
}

// The number 1 as canonical Extended JSON spells it (mongosh --json=canonical):
// a promoted JavaScript number is $numberInt, the server's double $numberDouble
// ("1.0", or "1" when written by hand) and a 64-bit integer $numberLong.
const CANONICAL_ONE = new Map([
  ["$numberInt", ["1"]],
  ["$numberDouble", ["1", "1.0"]],
  ["$numberLong", ["1"]],
]);

/** Whether a reply's ok is the number 1, as plain or Extended JSON writes it. */
function isOkOne(ok) {
  if (ok === 1) return true;
  if (!isObject(ok)) return false;
  const keys = Object.keys(ok);
  if (keys.length !== 1) return false;
  return CANONICAL_ONE.get(keys[0])?.includes(ok[keys[0]]) ?? false;
}

/** Checks a reply's envelope and returns its list; never reads other fields. */
function readReply(value, command, key) {
  if (!isObject(value)) shapeFail(`the ${command} reply is missing`);
  if (!isOkOne(value.ok)) shapeFail(`the ${command} reply is not ok: 1`);
  if (!Array.isArray(value[key])) {
    shapeFail(`the ${command} reply: ${key} is not a list`);
  }
  return value[key];
}

/** The rolesInfo reply as a map from (role, db) to the allowlisted fields. */
function readRoles(replyRoles) {
  const roles = new Map();
  const builtinNames = new Set();
  replyRoles.forEach((entry, index) => {
    const at = `rolesInfo role ${index + 1}`;
    if (
      !isObject(entry) ||
      !isName(entry.role) ||
      !isName(entry.db) ||
      typeof entry.isBuiltin !== "boolean"
    ) {
      shapeFail(`${at}: lacks role, db or isBuiltin`);
    }
    const key = roleKey(entry);
    if (roles.has(key)) shapeFail(`${at}: listed twice`);
    if (entry.isBuiltin) {
      // Built-ins are judged by name; their privileges are never read.
      roles.set(key, { role: entry.role, db: entry.db, isBuiltin: true });
      builtinNames.add(entry.role);
      return;
    }
    if (
      !Array.isArray(entry.roles) ||
      !Array.isArray(entry.inheritedRoles) ||
      !Array.isArray(entry.privileges)
    ) {
      shapeFail(
        `${at}: a custom role lacks roles, inheritedRoles or privileges; run rolesInfo with showPrivileges: true`,
      );
    }
    // Only the role's own privileges are read. inheritedPrivileges folds in
    // the privileges of inherited built-ins, which are judged by name, and
    // every inherited custom role is itself in the closure.
    const privileges = entry.privileges.map((value, i) =>
      readPrivilege(value, `${at} privilege ${i + 1}`),
    );
    roles.set(key, {
      role: entry.role,
      db: entry.db,
      isBuiltin: false,
      roles: readBindings(entry.roles, at),
      inherited: readBindings(entry.inheritedRoles, `${at} inherited`),
      privileges,
      rules: privilegeRules(privileges),
    });
  });
  return { roles, builtinNames };
}

/** A user's bindings plus everything they inherit, transitively. */
function effectiveRoles(bindings, roles) {
  const seen = new Map();
  const queue = [...bindings];
  while (queue.length > 0) {
    const binding = queue.shift();
    const key = roleKey(binding);
    if (seen.has(key)) continue;
    seen.set(key, binding);
    const found = roles.get(key);
    if (found !== undefined && !found.isBuiltin) {
      queue.push(...found.roles, ...found.inherited);
    }
  }
  return [...seen.values()];
}

function roleRules(binding, roles, builtinNames) {
  const rules = [];
  const forbidden = FORBIDDEN_BUILTIN_ROLES.includes(binding.role);
  if (forbidden) rules.push(`forbidden-role:${binding.role}`);
  const found = roles.get(roleKey(binding));
  if (found !== undefined && !found.isBuiltin) {
    rules.push(...found.rules);
  } else if (found !== undefined || builtinNames.has(binding.role)) {
    // rolesInfo on admin lists each built-in once, as name@admin, so a
    // built-in bound on another database resolves by name.
    if (!forbidden && !ALLOWED_BUILTIN_ROLES.includes(binding.role)) {
      rules.push(`unreviewed-builtin:${safeLabel(binding.role) ?? REDACTED}`);
    }
  } else if (!forbidden) {
    rules.push(`unresolved-role:${qualified(binding.role, binding.db)}`);
  }
  return rules;
}

function uniqueSorted(values) {
  return [...new Set(values)].sort(compareText);
}

function compareRows(keys) {
  return (a, b) =>
    keys.reduce((order, key) => order || compareText(a[key], b[key]), 0) ||
    compareText(JSON.stringify(a), JSON.stringify(b));
}

function canonicalPrivileges(privileges) {
  const byResource = new Map();
  for (const { resource, actions } of privileges) {
    if (!byResource.has(resource)) byResource.set(resource, new Set());
    for (const action of actions) byResource.get(resource).add(action);
  }
  return [...byResource.keys()]
    .sort(compareText)
    .map((resource) => ({
      resource,
      actions: uniqueSorted(byResource.get(resource)),
    }));
}

/**
 * The canonical grants document: fixed key order, everything sorted, and the
 * violation list, totals and verdict derived from the users and exemptions.
 */
function buildGrantsDocument({ exempt, users, roles }) {
  const exemptList = uniqueSorted(exempt);
  const exempted = new Set(exemptList);
  const userRows = users
    .map((row) => ({
      user: row.user,
      db: row.db,
      roles: uniqueSorted(row.roles),
      effectiveRoles: uniqueSorted(row.effectiveRoles),
      violations: uniqueSorted(row.violations),
    }))
    .sort(compareRows(["user", "db"]));
  const roleRows = roles
    .map((row) => ({
      role: row.role,
      db: row.db,
      roles: uniqueSorted(row.roles),
      privileges: canonicalPrivileges(row.privileges),
    }))
    .sort(compareRows(["role", "db"]));
  const violations = userRows.flatMap((row) => {
    const principal = `${row.user}@${row.db}`;
    return row.violations.map((rule) => ({
      principal,
      rule,
      exempt: exempted.has(principal),
    }));
  });
  const exemptViolations = violations.filter((row) => row.exempt).length;
  const pass =
    userRows.length > 0 && exemptViolations === violations.length;
  return {
    schema: GRANTS_SCHEMA,
    exempt: exemptList,
    users: userRows,
    roles: roleRows,
    violations,
    totals: {
      users: userRows.length,
      customRoles: roleRows.length,
      violations: violations.length,
      exemptViolations,
    },
    verdict: pass ? "PASS" : "FAIL",
  };
}

/**
 * Reduces the raw usersInfo and rolesInfo replies to the grants census. Throws
 * a GrantsShapeError, naming a rule and never a value, when the replies are not
 * ones it can read in full.
 */
export function reduceGrants(input, { exempt = [] } = {}) {
  if (!Array.isArray(exempt) || exempt.some((v) => exemptPrincipal(v) === null)) {
    throw new TypeError("exempt entries must be user@db names");
  }
  if (!isObject(input)) shapeFail("the input is not one JSON document");
  const replyUsers = readReply(input.usersInfo, "usersInfo", "users");
  const replyRoles = readReply(input.rolesInfo, "rolesInfo", "roles");
  if (replyUsers.length === 0) {
    shapeFail("the usersInfo reply has no users; run it on admin with forAllDBs: true");
  }
  // Checked first so that credentials are always the reason given.
  if (replyUsers.some((user) => isObject(user) && Object.hasOwn(user, "credentials"))) {
    shapeFail("a user carries credentials; run usersInfo without showCredentials");
  }
  const { roles, builtinNames } = readRoles(replyRoles);
  const users = replyUsers.map((user, index) => {
    const at = `usersInfo user ${index + 1}`;
    if (
      !isObject(user) ||
      !isName(user.user) ||
      !isName(user.db) ||
      !Array.isArray(user.roles)
    ) {
      shapeFail(`${at}: lacks user, db or roles`);
    }
    const bindings = readBindings(user.roles, at);
    const effective = effectiveRoles(bindings, roles);
    return {
      user: safeLabel(user.user) ?? REDACTED,
      db: safeLabel(user.db) ?? REDACTED,
      roles: bindings.map((b) => qualified(b.role, b.db)),
      effectiveRoles: effective.map((b) => qualified(b.role, b.db)),
      violations: effective.flatMap((b) => roleRules(b, roles, builtinNames)),
    };
  });
  const customRoles = [...roles.values()]
    .filter((role) => !role.isBuiltin)
    .map((role) => ({
      role: safeLabel(role.role) ?? REDACTED,
      db: safeLabel(role.db) ?? REDACTED,
      roles: role.roles.map((b) => qualified(b.role, b.db)),
      privileges: role.privileges.map(({ resource, actions }) => ({
        resource: resource.label,
        actions,
      })),
    }));
  return buildGrantsDocument({ exempt, users, roles: customRoles });
}

function isQualified(value) {
  return splitQualified(value) !== null;
}

function isRule(value) {
  if (typeof value !== "string") return false;
  if (PRIVILEGE_RULES.has(value)) return true;
  const [kind, ...restParts] = value.split(":");
  const rest = restParts.join(":");
  if (kind === "forbidden-role") return FORBIDDEN_BUILTIN_ROLES.includes(rest);
  if (kind === "unreviewed-builtin") return isLabel(rest);
  if (kind === "unresolved-role") return isQualified(rest);
  return false;
}

function isResourceLabel(value) {
  if (value === "anyResource" || value === "cluster") return true;
  if (typeof value !== "string") return false;
  const dot = value.indexOf(".");
  if (dot <= 0) return false;
  const db = value.slice(0, dot);
  const collection = value.slice(dot + 1);
  return (
    (db === "*" || isLabel(db)) && (collection === "*" || isLabel(collection))
  );
}

/** Checks a grants document's parts; throws a value-free CensusInputError. */
function readGrantsDocument(value, label) {
  const fail = (rule) => {
    throw new CensusInputError(`${label}: ${rule}`);
  };
  if (!isObject(value) || value.schema !== GRANTS_SCHEMA) {
    fail(`not a ${GRANTS_SCHEMA} document`);
  }
  const { exempt, users, roles } = value;
  if (!Array.isArray(exempt) || exempt.some((v) => exemptPrincipal(v) === null)) {
    fail("exempt is not a list of user@db names");
  }
  if (!Array.isArray(users) || !Array.isArray(roles)) {
    fail("users or roles are missing");
  }
  const names = (list) => Array.isArray(list) && list.every(isQualified);
  users.forEach((row, index) => {
    const at = `user ${index + 1}`;
    if (!isObject(row) || !hasExactKeys(row, GRANTS_USER_KEYS)) {
      fail(`${at}: unexpected shape`);
    }
    if (
      !isLabel(row.user) ||
      !isLabel(row.db) ||
      !names(row.roles) ||
      !names(row.effectiveRoles)
    ) {
      fail(`${at}: a name is not value-free`);
    }
    if (!Array.isArray(row.violations) || !row.violations.every(isRule)) {
      fail(`${at}: unknown violation rule`);
    }
  });
  roles.forEach((row, index) => {
    const at = `role ${index + 1}`;
    if (!isObject(row) || !hasExactKeys(row, GRANTS_ROLE_KEYS)) {
      fail(`${at}: unexpected shape`);
    }
    if (!isLabel(row.role) || !isLabel(row.db) || !names(row.roles)) {
      fail(`${at}: a name is not value-free`);
    }
    if (
      !Array.isArray(row.privileges) ||
      !row.privileges.every(
        (entry) =>
          isObject(entry) &&
          hasExactKeys(entry, PRIVILEGE_KEYS) &&
          isResourceLabel(entry.resource) &&
          Array.isArray(entry.actions) &&
          entry.actions.every(
            (action) => typeof action === "string" && ACTION_NAME.test(action),
          ),
      )
    ) {
      fail(`${at}: a privilege is not a resource and action names`);
    }
  });
  return { exempt, users, roles };
}

/**
 * A markdown summary of one grants file: counts, verdict and the SHA-256 of its
 * bytes for the ledger, and no name. Refuses a file that is not exactly what
 * --grants would write, so the digest always identifies a document this tool
 * produced and the verdict cannot have been edited.
 */
export function renderGrantsSummary(text, label = "grants summary file") {
  const doc = buildGrantsDocument(
    readGrantsDocument(parseDocumentText(text, label), label),
  );
  if (serialize(doc) !== text) {
    throw new CensusInputError(
      `${label}: not in canonical form; regenerate it with --grants`,
    );
  }
  const sha256 = createHash("sha256").update(text).digest("hex");
  const { totals, verdict } = doc;
  return [
    "# Mongo grants census",
    "",
    `- Schema: \`${GRANTS_SCHEMA}\``,
    `- SHA-256: \`${sha256}\``,
    `- Users: ${totals.users}`,
    `- Custom roles: ${totals.customRoles}`,
    `- Violations: ${totals.violations} (exempt ${totals.exemptViolations})`,
    `- Exempt principals: ${doc.exempt.length}`,
    `- Verdict: **${verdict}**`,
    "",
  ].join("\n");
}

/** All of stdin as text, refusing more than the cap. */
async function readAllInput(stdin, cap) {
  const chunks = [];
  let size = 0;
  for await (const chunk of stdin) {
    const bytes = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
    size += bytes.length;
    if (size > cap) {
      shapeFail(`stdin is larger than the ${cap / (1024 * 1024)} MiB cap`);
    }
    chunks.push(bytes);
  }
  return Buffer.concat(chunks).toString("utf8").replace(/^\uFEFF/, "");
}

function parseGrantsInput(text) {
  try {
    return JSON.parse(text);
  } catch {
    // JSON.parse quotes the input in its message, so it is never echoed.
    return shapeFail("stdin is not valid JSON");
  }
}

/** The --exempt values after --grants, or null for a usage error. */
function parseGrantsArgs(args) {
  const exempt = [];
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] !== "--exempt") return null;
    let taken = 0;
    while (i + 1 < args.length && !args[i + 1].startsWith("--")) {
      i += 1;
      taken += 1;
      if (exemptPrincipal(args[i]) === null) return null;
      exempt.push(args[i]);
    }
    if (taken === 0) return null;
  }
  return exempt;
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
    if (mode === "--grants") {
      const exempt = parseGrantsArgs(rest);
      if (exempt === null) return usageError();
      const text = await readAllInput(stdin, GRANTS_STDIN_CAP);
      if (text.trim() === "") {
        err(
          "mongo-auth-census: no input on stdin; pipe the usersInfo and rolesInfo replies as one JSON document",
        );
        return 3;
      }
      const doc = reduceGrants(parseGrantsInput(text), { exempt });
      out(serialize(doc));
      const { totals } = doc;
      err(
        `mongo-auth-census: grants census of ${totals.users} users, ${totals.customRoles} custom roles, ${totals.violations} violations (${totals.exemptViolations} exempt), verdict ${doc.verdict}`,
      );
      return 0;
    }
    if (mode === "--grants-summary") {
      if (files.length !== 1 || rest.length !== 1) return usageError();
      const label = "--grants-summary file";
      out(renderGrantsSummary(readInput(readFile, files[0], label), label));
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
    if (error instanceof GrantsShapeError) {
      err(`mongo-auth-census: ${error.message}; nothing was written`);
      return 4;
    }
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
