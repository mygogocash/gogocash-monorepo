// The census mongod-side checks (#3029, plan §3 and scan 9): what the
// committed mongosh script (scripts/migration/mongod-checks/checks.mongosh.js)
// read from the restored copy of the archive, compared with what the census
// read from the archive itself.
//
//   mongodChecksPlan()    the code-derived plan the script reads from
//                         CENSUS_MONGOD_PLAN (`census.mjs --mongod-plan`);
//   parseMongodChecks()   the script's one line, parsed strictly;
//   createMongodChecksScan(checks)
//                         the `mongod` section: validate, dbHash, counts,
//                         sizes and listIndexes per namespace;
//   crossCheckIndexedDocuments(result)
//                         the hinted counts against scan 6's
//                         indexed_documents, once every section exists.
//
// THE LINE. The script prints one line of canonical Extended JSON. It holds
// index specs (a partial filter can hold a literal) and the dbHash md5s, so
// it is treated like the archive: read in this process, never echoed. The
// parser accepts exactly the shape the script writes: every key known, every
// count a non-negative safe integer (an Int32, Double or Long is read by
// value), every name a plain namespace, every failed command a server error
// code. Anything else is a MongodChecksError with a fixed code and a location
// built from known keys and indices, never a value. A code unique's entry must
// name the code unique at its position in this checkout's plan, so a line
// made with another commit's plan is refused.
//
// THE SECTION. Value-free like every other: namespaces, labels, counts,
// normalised index names (walker.mjs normalizeSegment, as scan 6 names them),
// the names of differing index options from a fixed list ("other" for any
// other) and per-run HMAC ids. Per namespace outside the system databases and
// the W0 canary namespace (collections named system.* are not compared):
//   - presence and type on both sides, then for a collection:
//   - validate: "valid" when the valid flag is set and every count (invalid
//     and non-compliant documents, corrupt records, errors, extra and missing
//     index entries) is 0, else "invalid", or "failed" when the command
//     failed; warnings are counted, not judged, since the fsync before them
//     is (a failed fsync blocks);
//   - db_hash: HMAC-SHA-256 under the run key of the collection's md5, so it
//     compares within one run only and reveals nothing across runs;
//   - documents: the archive's count against the restored exact count;
//   - sizes (scan 9): count, size, storage_size, total_index_size and
//     avg_obj_size (rounded down) from collStats, and per database the
//     dbStats sizes;
//   - indexes: the archive metadata's specs against listIndexes by name. A
//     spec matches when every option the archive states is equal on the
//     restored side (numbers by value, objects in any key order, the index key
//     in order); `ns` and `background` are ignored, the restored side may add
//     what mongod fills in, with the value it fills in (v 2, the text
//     options' defaults, text and 2dsphere version 3, and any collation field
//     the archive leaves to the locale's defaults), a collation with the
//     simple locale matches none (mongod stores none for it), and a text key
//     compares in mongod's `_fts`/`_ftsx` form.
//
// THE CROSS-CHECK (#3022 decision, I6). Every unique check scan 6 evaluated
// needs a hinted count on the restored mongod equal to its indexed_documents:
// a live (or live-and-code) check by its live index, a code-only check by the
// temporary non-unique twin the script built from the code definition, or,
// when that build failed, by an existing index with the same membership (see
// the script). A code unique whose partial filter uses an operator mongod
// refuses for every partial index (`$ne`, say: anything outside equality,
// $eq, $exists: true, $gt, $gte, $lt, $lte, $type, $in, $and and $or) is
// "not_buildable" when its build failed: mongod can hold no such index, so
// there is no membership to compare, and the D1 emitter defers a code-only
// unique, so I6 never compares it either. Any other failed build (an
// IndexOptionsConflict with no index found to count through, the index cap,
// an interrupt) is "not_counted" and blocks. A hinted count mongod holds for
// no evaluated check is "no_census_check". Neither "not_buildable" nor
// "no_census_check" blocks.
//
// Blockers (each a count):
//   validate_invalid_documents  invalid, non-compliant and corrupt documents,
//                               at least 1 for each collection whose
//                               validate failed or was not valid, and 1 when
//                               the fsync failed (validate can then skip a
//                               table in use with only a warning);
//   count_mismatch              namespaces whose presence, type or document
//                               count differs, or whose count failed;
//   restored_index_mismatch     indexes missing on the restore, extra on it
//                               or defined differently, plus each
//                               listIndexes that failed;
//   indexed_count_mismatch      evaluated unique checks whose hinted count
//                               differs, is missing or failed, or whose name
//                               is ambiguous after normalisation.

import { fileURLToPath } from "node:url";

import { parseNamespaceMetadata } from "../../../packages/data-model/src/archive/index.ts";

import { splitNamespace } from "./engine.mjs";
import { VOCABULARY as RESULT_VOCABULARY, assertValueFree, isReportableDatabase, isReportableNamespace } from "./reporter.mjs";
import { loadCodeUniques } from "./uniqueness.mjs";
import { normalizeSegment } from "./walker.mjs";

const MONGOD_CHECKS_SCHEMA = "census-mongod-checks/v1";
const MONGOD_PLAN_SCHEMA = "census-mongod-plan/v1";

/** The committed mongosh script; the workflow mounts its directory into the container. */
export const MONGOD_CHECKS_SCRIPT = fileURLToPath(new URL("../mongod-checks/checks.mongosh.js", import.meta.url));

export const MONGOD_BLOCKERS = Object.freeze([
  "count_mismatch",
  "indexed_count_mismatch",
  "restored_index_mismatch",
  "validate_invalid_documents",
]);

/** The line is canonical EJSON of an object whose first key is the schema. */
const LINE_PREFIX = `{"schema":"${MONGOD_CHECKS_SCHEMA}",`;
const MAX_TEXT_BYTES = 64 * 1024 * 1024;
const SYSTEM_DATABASES = new Set(["admin", "config", "local"]);
const PLAN_STATUSES = new Set(["ok", "missing", "invalid"]);
const KINDS = new Set(["collection", "view", "timeseries"]);
const MD5 = /^[0-9a-f]{32}$/;
/** What mongod accepts in a partial filter besides equality; `$exists` only as true. */
const PARTIAL_FILTER_OPERATORS = new Set(["$eq", "$exists", "$gt", "$gte", "$lt", "$lte", "$type", "$in"]);
const PARTIAL_FILTER_LOGICAL = new Set(["$and", "$or"]);

/** Index options a mismatch may name; any other option is reported as "other". */
const INDEX_OPTIONS = Object.freeze([
  "key",
  "v",
  "unique",
  "sparse",
  "partialFilterExpression",
  "expireAfterSeconds",
  "collation",
  "hidden",
  "weights",
  "default_language",
  "language_override",
  "textIndexVersion",
  "2dsphereIndexVersion",
  "bits",
  "min",
  "max",
  "wildcardProjection",
  "storageEngine",
  "prepareUnique",
  "clustered",
  "other",
]);
const OPTION_SET = new Set(INDEX_OPTIONS);
const IGNORED_OPTIONS = new Set(["name", "ns", "background"]);
/**
 * What mongod 8.0 sets an option to when a spec leaves it out, given the
 * options the spec states (the text weights follow its text fields); null
 * for an option mongod does not fill in.
 */
function serverDefault(option, spec) {
  switch (option) {
    case "v":
      return 2;
    case "weights":
      return Object.fromEntries(
        Object.entries(isObject(spec.key) ? spec.key : {})
          .filter(([, direction]) => direction === "text")
          .map(([field]) => [field, 1]),
      );
    case "default_language":
      return "english";
    case "language_override":
      return "language";
    case "textIndexVersion":
    case "2dsphereIndexVersion":
      return 3;
    default:
      return null;
  }
}

const VOCABULARY = Object.freeze([
  ...MONGOD_BLOCKERS,
  ...INDEX_OPTIONS.filter((option) => option !== "other"),
  "plan",
  "fsync",
  "ok",
  "missing",
  "invalid",
  "failed",
  "kind",
  "collection",
  "view",
  "timeseries",
  "other",
  "status",
  "compared",
  "not_compared",
  "archive_only",
  "restored_only",
  "type_mismatch",
  "validate",
  "valid",
  "invalid_documents",
  "non_compliant_documents",
  "corrupt_records",
  "warnings",
  "errors",
  "extra_index_entries",
  "missing_index_entries",
  "server_code",
  "db_hash",
  "archive",
  "restored",
  "match",
  "mismatch",
  "sizes",
  "count",
  "size",
  "storage_size",
  "total_index_size",
  "avg_obj_size",
  "indexes",
  "mismatches",
  "index",
  "options",
  "missing_on_restore",
  "extra_on_restore",
  "definition_differs",
  "hinted",
  "source",
  "live",
  "code",
  "live_and_code",
  "counted",
  "not_buildable",
  "not_counted",
  "not_evaluated",
  "ambiguous",
  "no_census_check",
  "indexed_documents",
  "hinted_documents",
  "code_hinted_documents",
  "databases",
  "collections",
  "objects",
  "data_size",
  "index_size",
  "total_size",
]);

export class MongodChecksError extends Error {
  constructor(code, at) {
    super(`${code} at ${at}`);
    this.name = "MongodChecksError";
    this.code = code;
    this.at = at;
  }
}

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

function isPlain(v) {
  if (!isObject(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

const fail = (code, at) => {
  throw new MongodChecksError(code, at);
};

// ---------------------------------------------------------------------------
// The plan

/**
 * The plan the script reads from CENSUS_MONGOD_PLAN: the expected databases
 * and every unique index the committed code contracts declare, in
 * loadCodeUniques order (the order the parser checks the script's entries
 * against). Code-derived only.
 */
export function mongodChecksPlan({ expectedDatabases, codeUniques = loadCodeUniques() }) {
  if (!Array.isArray(expectedDatabases) || expectedDatabases.length === 0 || !expectedDatabases.every(isReportableDatabase)) {
    throw new MongodChecksError("MONGOD_PLAN_DATABASES", "databases");
  }
  return {
    schema: MONGOD_PLAN_SCHEMA,
    databases: [...expectedDatabases],
    code_uniques: codeUniques.map((unique) => {
      const entry = { collection: unique.collection, name: unique.name, key: unique.key, sparse: unique.sparse === true };
      if (unique.partialFilterExpression !== undefined) entry.partialFilterExpression = unique.partialFilterExpression;
      if (unique.collation !== undefined) entry.collation = unique.collation;
      return entry;
    }),
  };
}

/**
 * Whether mongod refuses `filter` for every partial index: it uses an
 * operator outside PARTIAL_FILTER_OPERATORS (or $and and $or around them), or
 * `$exists` with a false value. Only such a code unique may be "not_buildable";
 * anything this does not recognise is treated as buildable, so its failed
 * build blocks.
 */
function refusedPartialFilter(filter) {
  if (!isObject(filter)) return false;
  for (const [field, condition] of Object.entries(filter)) {
    if (field.startsWith("$")) {
      if (!PARTIAL_FILTER_LOGICAL.has(field)) return true;
      if (Array.isArray(condition) && condition.some(refusedPartialFilter)) return true;
      continue;
    }
    if (!isPlain(condition)) continue;
    const operators = Object.keys(condition);
    // A subdocument without operators is an equality.
    if (!operators.some((operator) => operator.startsWith("$"))) continue;
    for (const operator of operators) {
      if (!PARTIAL_FILTER_OPERATORS.has(operator)) return true;
      if (operator === "$exists" && (condition.$exists === false || condition.$exists === 0 || condition.$exists === null)) return true;
    }
  }
  return false;
}

// ---------------------------------------------------------------------------
// The line

/** A JS number, or an EJSON Int32, Double or Long read by value; else null. */
function numberOf(value) {
  if (typeof value === "number") return value;
  if (!isObject(value)) return null;
  if (value._bsontype === "Int32" || value._bsontype === "Double") return value.value;
  if (value._bsontype === "Long") {
    const big = BigInt(value.toString());
    return big >= 0n && big <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(big) : null;
  }
  return null;
}

function count(value, at) {
  const n = numberOf(value);
  if (!Number.isSafeInteger(n) || n < 0) fail("MONGOD_CHECKS_NUMBER", at);
  return n;
}

/** A size: a count, or a finite non-negative number rounded down (avgObjSize). */
function size(value, at) {
  const n = numberOf(value);
  if (typeof n !== "number" || !Number.isFinite(n) || n < 0 || n > Number.MAX_SAFE_INTEGER) {
    fail("MONGOD_CHECKS_NUMBER", at);
  }
  return Math.floor(n);
}

function keysOf(value, at, required, optional = []) {
  if (!isPlain(value)) fail("MONGOD_CHECKS_SHAPE", at);
  const allowed = new Set([...required, ...optional]);
  for (const key of Object.keys(value)) if (!allowed.has(key)) fail("MONGOD_CHECKS_KEY", at);
  for (const key of required) if (!Object.hasOwn(value, key)) fail("MONGOD_CHECKS_KEY", `${at}.${key}`);
  return value;
}

const isFailure = (value) => isPlain(value) && Object.keys(value).length === 1 && Object.hasOwn(value, "error");

/** `{ value }` from `read`, or `{ error }` when the script recorded a failed command. */
function outcome(value, at, read) {
  if (isFailure(value)) return { error: count(value.error, `${at}.error`) };
  return { value: read(value, at) };
}

function list(value, at) {
  if (!Array.isArray(value)) fail("MONGOD_CHECKS_SHAPE", at);
  return value;
}

function label(value, allowed, at) {
  if (typeof value !== "string" || !allowed.has(value)) fail("MONGOD_CHECKS_LABEL", at);
  return value;
}

function readValidate(value, at) {
  keysOf(value, at, [
    "valid",
    "nInvalidDocuments",
    "nNonCompliantDocuments",
    "corruptRecords",
    "warnings",
    "errors",
    "extraIndexEntries",
    "missingIndexEntries",
  ]);
  if (typeof value.valid !== "boolean") fail("MONGOD_CHECKS_SHAPE", `${at}.valid`);
  return {
    valid: value.valid,
    invalid: count(value.nInvalidDocuments, `${at}.nInvalidDocuments`),
    nonCompliant: count(value.nNonCompliantDocuments, `${at}.nNonCompliantDocuments`),
    corrupt: count(value.corruptRecords, `${at}.corruptRecords`),
    warnings: count(value.warnings, `${at}.warnings`),
    errors: count(value.errors, `${at}.errors`),
    extra: count(value.extraIndexEntries, `${at}.extraIndexEntries`),
    missing: count(value.missingIndexEntries, `${at}.missingIndexEntries`),
  };
}

function readStats(value, at) {
  keysOf(value, at, ["count", "size", "storageSize", "totalIndexSize", "avgObjSize"]);
  return {
    count: size(value.count, `${at}.count`),
    size: size(value.size, `${at}.size`),
    storage_size: size(value.storageSize, `${at}.storageSize`),
    total_index_size: size(value.totalIndexSize, `${at}.totalIndexSize`),
    avg_obj_size: size(value.avgObjSize, `${at}.avgObjSize`),
  };
}

function readDatabaseStats(value, at) {
  keysOf(value, at, ["collections", "objects", "dataSize", "storageSize", "indexSize", "totalSize"]);
  return {
    collections: size(value.collections, `${at}.collections`),
    objects: size(value.objects, `${at}.objects`),
    data_size: size(value.dataSize, `${at}.dataSize`),
    storage_size: size(value.storageSize, `${at}.storageSize`),
    index_size: size(value.indexSize, `${at}.indexSize`),
    total_size: size(value.totalSize, `${at}.totalSize`),
  };
}

function readIndexes(value, at) {
  return list(value, at).map((spec, i) => {
    if (!isPlain(spec) || typeof spec.name !== "string" || !isPlain(spec.key)) {
      fail("MONGOD_CHECKS_INDEX", `${at}[${i}]`);
    }
    return spec;
  });
}

function readHinted(value, at) {
  return list(value, at).map((entry, i) => {
    const where = `${at}[${i}]`;
    if (isPlain(entry) && Object.hasOwn(entry, "error")) {
      keysOf(entry, where, ["name", "error"]);
    } else {
      keysOf(entry, where, ["name", "count"]);
    }
    if (typeof entry.name !== "string") fail("MONGOD_CHECKS_INDEX", where);
    return Object.hasOwn(entry, "error")
      ? { name: entry.name, error: count(entry.error, `${where}.error`) }
      : { name: entry.name, value: count(entry.count, `${where}.count`) };
  });
}

function readNamespace(value, at) {
  if (!isPlain(value)) fail("MONGOD_CHECKS_SHAPE", at);
  const kind = typeof value.type === "string" && KINDS.has(value.type) ? value.type : "other";
  if (kind === "collection") {
    keysOf(value, at, ["db", "collection", "type", "validate", "dbHash", "count", "stats", "indexes", "hinted"]);
  } else {
    keysOf(value, at, ["db", "collection", "type"]);
  }
  if (typeof value.type !== "string") fail("MONGOD_CHECKS_SHAPE", `${at}.type`);
  const ns = `${value.db}.${value.collection}`;
  if (
    !isReportableDatabase(value.db) ||
    !isReportableNamespace(ns) ||
    SYSTEM_DATABASES.has(value.db) ||
    String(value.collection).startsWith("system.")
  ) {
    fail("MONGOD_CHECKS_NAMESPACE", at);
  }
  const entry = { ns, db: value.db, collection: value.collection, kind };
  if (kind !== "collection") return entry;
  entry.validate = outcome(value.validate, `${at}.validate`, readValidate);
  entry.dbHash = outcome(value.dbHash, `${at}.dbHash`, (md5, where) => {
    if (typeof md5 !== "string" || !MD5.test(md5)) fail("MONGOD_CHECKS_SHAPE", where);
    return md5;
  });
  entry.count = outcome(value.count, `${at}.count`, count);
  entry.stats = outcome(value.stats, `${at}.stats`, readStats);
  entry.indexes = outcome(value.indexes, `${at}.indexes`, readIndexes);
  entry.hinted = readHinted(value.hinted, `${at}.hinted`);
  return entry;
}

const COUNTED_BUILDS = new Set(["ok", "existing"]);

function readCodeUnique(value, at, codeUniques, expectedDatabases) {
  if (!isPlain(value)) fail("MONGOD_CHECKS_SHAPE", at);
  const built = COUNTED_BUILDS.has(value.build);
  keysOf(value, at, built ? ["i", "db", "collection", "name", "build", "count"] : ["i", "db", "collection", "name", "build"]);
  const i = count(value.i, `${at}.i`);
  const unique = codeUniques[i];
  if (unique === undefined || unique.collection !== value.collection || unique.name !== value.name) {
    fail("MONGOD_CHECKS_PLAN_MISMATCH", at);
  }
  const ns = `${value.db}.${value.collection}`;
  if (!isReportableNamespace(ns) || (expectedDatabases !== undefined && !expectedDatabases.includes(value.db))) {
    fail("MONGOD_CHECKS_NAMESPACE", at);
  }
  const build = built ? { value: value.build } : outcome(value.build, `${at}.build`, () => fail("MONGOD_CHECKS_SHAPE", `${at}.build`));
  const entry = { ns, i, name: unique.name, build, refused: refusedPartialFilter(unique.partialFilterExpression) };
  if (built) entry.count = outcome(value.count, `${at}.count`, count);
  return entry;
}

/**
 * Parses the script's output: the one line that starts with the schema (any
 * other line, such as a mongosh notice, is ignored) as canonical EJSON, with
 * the shape checked as the header says. `codeUniques` defaults to the
 * committed code contracts' uniques; `expectedDatabases`, when given, bounds
 * the databases a code unique may be counted in.
 */
export function parseMongodChecks(text, { codeUniques = loadCodeUniques(), expectedDatabases } = {}) {
  if (typeof text !== "string") fail("MONGOD_CHECKS_LINE", "$");
  if (Buffer.byteLength(text, "utf8") > MAX_TEXT_BYTES) fail("MONGOD_CHECKS_TOO_LARGE", "$");
  const lines = text.split("\n").filter((line) => line.startsWith(LINE_PREFIX));
  if (lines.length !== 1) fail("MONGOD_CHECKS_LINE", `${lines.length} schema lines`);
  let raw;
  try {
    raw = parseNamespaceMetadata(lines[0].trimEnd());
  } catch {
    // The parser's message can quote the line.
    fail("MONGOD_CHECKS_JSON", "$");
  }
  keysOf(raw, "$", ["schema", "plan", "fsync", "databases", "namespaces", "code_uniques"]);
  const fsync = outcome(raw.fsync, "$.fsync", (value, at) => label(value, new Set(["ok"]), at));
  const databases = list(raw.databases, "$.databases").map((entry, i) => {
    const at = `$.databases[${i}]`;
    keysOf(entry, at, ["db", "stats"]);
    if (!isReportableDatabase(entry.db) || SYSTEM_DATABASES.has(entry.db)) fail("MONGOD_CHECKS_NAMESPACE", at);
    return { db: entry.db, stats: outcome(entry.stats, `${at}.stats`, readDatabaseStats) };
  });
  const namespaces = list(raw.namespaces, "$.namespaces").map((entry, i) => readNamespace(entry, `$.namespaces[${i}]`));
  const seen = new Set();
  namespaces.forEach((entry, i) => {
    if (seen.has(entry.ns)) fail("MONGOD_CHECKS_DUPLICATE", `$.namespaces[${i}]`);
    seen.add(entry.ns);
  });
  const code = list(raw.code_uniques, "$.code_uniques").map((entry, i) =>
    readCodeUnique(entry, `$.code_uniques[${i}]`, codeUniques, expectedDatabases),
  );
  const seenCode = new Set();
  code.forEach((entry, i) => {
    const key = `${entry.i}\0${entry.ns}`;
    if (seenCode.has(key)) fail("MONGOD_CHECKS_DUPLICATE", `$.code_uniques[${i}]`);
    seenCode.add(key);
  });
  return Object.freeze({
    plan: label(raw.plan, PLAN_STATUSES, "$.plan"),
    fsync,
    databases,
    namespaces,
    code,
  });
}

// ---------------------------------------------------------------------------
// Index specs

function numberText(x) {
  if (Number.isNaN(x)) return "n:NaN";
  return Number.isInteger(x) ? `n:${BigInt(x)}` : `n:${x}`;
}

function bytesText(bytes) {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("hex");
}

/** A spelling equal for equal values: numbers by value, objects in any key order. */
function canonical(value) {
  if (value === null || value === undefined) return "null";
  if (typeof value === "boolean") return String(value);
  if (typeof value === "string") return `s:${JSON.stringify(value)}`;
  if (typeof value === "number") return numberText(value);
  if (typeof value === "bigint") return `n:${value}`;
  if (value instanceof Date) return `date:${value.getTime()}`;
  if (value instanceof Uint8Array) return `bytes:${bytesText(value)}`;
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (typeof value !== "object") return `?:${typeof value}`;
  const tag = value._bsontype;
  if (tag === "Int32" || tag === "Double") return numberText(value.value);
  if (tag === "Long") return `n:${value.toString()}`;
  if (tag === "Decimal128") return `decimal:${value.toString()}`;
  if (tag === "ObjectId") return `oid:${value.toHexString()}`;
  const fields = Object.keys(value)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`)
    .join(",");
  return tag === undefined ? `{${fields}}` : `bson:${tag}{${fields}}`;
}

/** The index key in mongod's stored form: text fields become `_fts`/`_ftsx`. */
function storedKey(key) {
  const entries = Object.entries(key);
  if (entries.some(([field]) => field === "_fts")) return entries;
  const out = [];
  let text = false;
  for (const [field, direction] of entries) {
    if (direction === "text") {
      if (!text) out.push(["_fts", "text"], ["_ftsx", 1]);
      text = true;
    } else {
      out.push([field, direction]);
    }
  }
  return out;
}

function keysEqual(archive, restored) {
  if (!isObject(archive) || !isObject(restored)) return false;
  const a = storedKey(archive);
  const r = storedKey(restored);
  return a.length === r.length && a.every(([field, direction], i) => field === r[i][0] && canonical(direction) === canonical(r[i][1]));
}

/** Every collation field the archive states is equal on the restored side. */
function collationCovered(archive, restored) {
  if (!isObject(archive) || !isObject(restored)) return false;
  return Object.keys(archive).every((field) => Object.hasOwn(restored, field) && canonical(archive[field]) === canonical(restored[field]));
}

/** The names of the options that differ (see the header), as labels. */
function specDifferences(archived, restored) {
  // The simple locale is no collation: mongod stores none for it.
  const simple = isObject(archived.collation) && archived.collation.locale === "simple";
  const archive = simple ? Object.fromEntries(Object.entries(archived).filter(([option]) => option !== "collation")) : archived;
  const differ = new Set();
  for (const option of new Set([...Object.keys(archive), ...Object.keys(restored)])) {
    if (IGNORED_OPTIONS.has(option)) continue;
    const inArchive = Object.hasOwn(archive, option);
    const inRestored = Object.hasOwn(restored, option);
    let same;
    if (!inRestored) same = false;
    else if (!inArchive) same = serverDefault(option, archive) !== null && canonical(serverDefault(option, archive)) === canonical(restored[option]);
    else if (option === "key") same = keysEqual(archive.key, restored.key);
    else if (option === "collation") same = collationCovered(archive.collation, restored.collation);
    else same = canonical(archive[option]) === canonical(restored[option]);
    if (!same) differ.add(OPTION_SET.has(option) ? option : "other");
  }
  return INDEX_OPTIONS.filter((option) => differ.has(option));
}

const indexRef = (name) => ({ segments: [normalizeSegment(typeof name === "string" ? name : null, 0)] });

/** The archive's index specs against the restored ones, by name. */
function compareIndexes(archiveSpecs, restoredSpecs) {
  const byName = (specs) => new Map(specs.map((spec) => [spec.name, spec]));
  const archive = byName(archiveSpecs);
  const restored = byName(restoredSpecs);
  const mismatches = [];
  for (const name of new Set([...archive.keys(), ...restored.keys()])) {
    const a = archive.get(name);
    const r = restored.get(name);
    if (r === undefined) mismatches.push({ index: indexRef(name), status: "missing_on_restore" });
    else if (a === undefined) mismatches.push({ index: indexRef(name), status: "extra_on_restore" });
    else {
      const options = specDifferences(a, r);
      if (options.length > 0) mismatches.push({ index: indexRef(name), status: "definition_differs", options });
    }
  }
  // Archive specs whose names are not unique, or not strings, cannot be
  // matched one to one: each extra one is a mismatch of its own.
  for (const specs of [archiveSpecs, restoredSpecs]) {
    const extra = specs.length - new Set(specs.map((spec) => spec.name)).size;
    for (let i = 0; i < extra; i += 1) mismatches.push({ index: indexRef(null), status: "definition_differs", options: ["other"] });
  }
  mismatches.sort((x, y) => {
    const a = `${x.index.segments[0]}\0${x.status}`;
    const b = `${y.index.segments[0]}\0${y.status}`;
    return a < b ? -1 : a > b ? 1 : 0;
  });
  return { archive: archiveSpecs.length, restored: restoredSpecs.length, mismatches };
}

// ---------------------------------------------------------------------------
// The section

const serverCode = (failure) => ({ status: "failed", server_code: failure.error });

function validateRow(outcomeOf) {
  if (outcomeOf.error !== undefined) return { row: serverCode(outcomeOf), blockers: 1 };
  const v = outcomeOf.value;
  const bad = v.invalid + v.nonCompliant + v.corrupt;
  const valid = v.valid && bad === 0 && v.errors === 0 && v.extra === 0 && v.missing === 0;
  return {
    row: {
      status: valid ? "valid" : "invalid",
      invalid_documents: v.invalid,
      non_compliant_documents: v.nonCompliant,
      corrupt_records: v.corrupt,
      warnings: v.warnings,
      errors: v.errors,
      extra_index_entries: v.extra,
      missing_index_entries: v.missing,
    },
    blockers: valid ? 0 : Math.max(1, bad),
  };
}

const kindOf = (type) => (KINDS.has(type) ? type : "other");

/** The archive side and the restored side of one compared collection. */
function compareCollection(ctx, ns, archive, restored, blockers) {
  const row = { ns, status: "compared", kind: "collection" };
  const validate = validateRow(restored.validate);
  row.validate = validate.row;
  blockers.validate_invalid_documents += validate.blockers;
  if (restored.dbHash.error === undefined) row.db_hash = ctx.hmac(`dbHash:${restored.dbHash.value}`);
  else row.db_hash = serverCode(restored.dbHash);
  if (restored.count.error === undefined) {
    const same = restored.count.value === archive.documents;
    row.documents = { archive: archive.documents, restored: restored.count.value, status: same ? "match" : "mismatch" };
    if (!same) blockers.count_mismatch += 1;
  } else {
    row.documents = { archive: archive.documents, ...serverCode(restored.count) };
    blockers.count_mismatch += 1;
  }
  row.sizes = restored.stats.error === undefined ? restored.stats.value : serverCode(restored.stats);
  if (restored.indexes.error === undefined) {
    const compared = compareIndexes(archive.indexes, restored.indexes.value);
    row.indexes = { ...compared, status: compared.mismatches.length === 0 ? "match" : "mismatch" };
    blockers.restored_index_mismatch += compared.mismatches.length;
  } else {
    row.indexes = { archive: archive.indexes.length, ...serverCode(restored.indexes) };
    blockers.restored_index_mismatch += 1;
  }
  return row;
}

/** The provisional hinted rows, before crossCheckIndexedDocuments joins them with scan 6. */
function hintedRows(checks) {
  const rows = [];
  for (const entry of checks.namespaces) {
    if (entry.kind !== "collection") continue;
    for (const hinted of entry.hinted) {
      const row = { ns: entry.ns, index: indexRef(hinted.name), kind: "live" };
      if (hinted.error === undefined) rows.push({ ...row, status: "counted", hinted_documents: hinted.value });
      else rows.push({ ...row, ...serverCode(hinted) });
    }
  }
  for (const entry of checks.code) {
    const row = { ns: entry.ns, index: indexRef(entry.name), kind: "code" };
    // Only a filter mongod refuses outright makes a failed build expected.
    if (entry.build.error !== undefined && entry.refused) rows.push({ ...row, status: "not_buildable", server_code: entry.build.error });
    else if (entry.build.error !== undefined) rows.push({ ...row, ...serverCode(entry.build) });
    else if (entry.count.error === undefined) rows.push({ ...row, status: "counted", hinted_documents: entry.count.value });
    else rows.push({ ...row, ...serverCode(entry.count) });
  }
  // Two indexes whose names normalise alike cannot be told apart by scan 6's
  // rows, so neither count is used.
  const groups = new Map();
  for (const row of rows) {
    const key = `${row.ns}\0${row.kind}\0${row.index.segments[0]}`;
    groups.set(key, (groups.get(key) ?? 0) + 1);
  }
  return rows
    .map((row) => (groups.get(`${row.ns}\0${row.kind}\0${row.index.segments[0]}`) > 1 ? { ns: row.ns, index: row.index, kind: row.kind, status: "ambiguous" } : row))
    .sort((a, b) => {
      const x = `${a.ns}\0${a.kind}\0${a.index.segments[0]}`;
      const y = `${b.ns}\0${b.kind}\0${b.index.segments[0]}`;
      return x < y ? -1 : x > y ? 1 : 0;
    });
}

function mongodSection(ctx, checks, archiveMetadata) {
  const skip = new Set(ctx.options.skipDatabases ?? []);
  const canary = new Set(ctx.options.canaryNamespaces ?? []);
  const archive = new Map();
  for (const ns of ctx.namespaceNames()) {
    if (skip.has(splitNamespace(ns).db) || canary.has(ns)) continue;
    const metadata = archiveMetadata.get(ns);
    archive.set(ns, {
      kind: kindOf(metadata?.type ?? "collection"),
      indexes: metadata?.indexes ?? [],
      documents: ctx.totals(ns).documents,
    });
  }
  const restored = new Map(checks.namespaces.map((entry) => [entry.ns, entry]));
  const blockers = Object.fromEntries(MONGOD_BLOCKERS.map((name) => [name, 0]));
  // Without the checkpoint, validate may have skipped a table in use and said
  // so only in a warning: no collection's validate is proven.
  if (checks.fsync.error !== undefined) blockers.validate_invalid_documents += 1;
  const namespaces = [];
  let compared = 0;
  for (const ns of [...new Set([...archive.keys(), ...restored.keys()])].sort()) {
    const a = archive.get(ns);
    const r = restored.get(ns);
    if (r === undefined && splitNamespace(ns).collection.startsWith("system.")) {
      namespaces.push({ ns, status: "not_compared", kind: a.kind });
    } else if (a === undefined) {
      namespaces.push({ ns, status: "restored_only", kind: r.kind });
      blockers.count_mismatch += 1;
    } else if (r === undefined) {
      namespaces.push({ ns, status: "archive_only", kind: a.kind, documents: { archive: a.documents } });
      blockers.count_mismatch += 1;
    } else if (a.kind !== r.kind) {
      namespaces.push({ ns, status: "type_mismatch", kind: r.kind });
      blockers.count_mismatch += 1;
    } else if (r.kind !== "collection") {
      namespaces.push({ ns, status: "not_compared", kind: r.kind });
    } else {
      namespaces.push(compareCollection(ctx, ns, a, r, blockers));
      compared += 1;
    }
  }
  const databases = checks.databases.map(({ db, stats }) =>
    stats.error === undefined ? { db, ...stats.value } : { db, ...serverCode(stats) },
  );
  const hinted = hintedRows(checks);
  return {
    plan: checks.plan,
    fsync: checks.fsync.error === undefined ? "ok" : "failed",
    totals: { namespaces: namespaces.length, compared, hinted: hinted.length },
    namespaces,
    hinted,
    databases,
    blockers,
  };
}

/**
 * The `mongod` section's scan (id "mongod"), over the parsed checks. It reads
 * the archive's namespace metadata through the engine and the counts at
 * finish; crossCheckIndexedDocuments completes it once scan 6 has finished.
 */
export function createMongodChecksScan(checks) {
  return Object.freeze({
    id: "mongod",
    vocabulary: VOCABULARY,
    create(ctx) {
      const metadata = new Map();
      return {
        namespace(ns, entry) {
          metadata.set(ns, entry);
        },
        finish() {
          return mongodSection(ctx, checks, metadata);
        },
      };
    },
  });
}

// ---------------------------------------------------------------------------
// The cross-check

const BLOCKING = new Set(["mismatch", "not_counted", "ambiguous"]);

function sortedObject(record) {
  return Object.fromEntries(Object.entries(record).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

/**
 * Joins the `mongod` section's hinted counts with scan 6's unique checks (see
 * the header) and returns the result with the final `hinted` rows and the
 * indexed_count_mismatch blocker, checked value-free again. A result without
 * a `mongod` section is returned as it is.
 */
export function crossCheckIndexedDocuments(result) {
  const mongod = result?.sections?.mongod;
  if (!isObject(mongod)) return result;
  const pending = new Map();
  for (const row of mongod.hinted) {
    const key = `${row.ns}\0${row.kind}\0${row.index.segments[0]}`;
    pending.set(key, row);
  }
  const take = (ns, kind, name) => {
    const key = `${ns}\0${kind}\0${name}`;
    const row = pending.get(key);
    pending.delete(key);
    return row;
  };
  const rows = [];
  let blocking = 0;
  for (const space of result.sections.uniqueness?.namespaces ?? []) {
    for (const check of space.checks) {
      const name = check.index.segments[0];
      const live = check.source !== "code" ? take(space.ns, "live", name) : undefined;
      const code = check.source !== "live" ? take(space.ns, "code", name) : undefined;
      const row = { ns: space.ns, index: check.index, source: check.source };
      if (check.status !== "evaluated") {
        rows.push({ ...row, status: "not_evaluated" });
        continue;
      }
      row.indexed_documents = check.indexed_documents;
      const primary = check.source === "code" ? code : live;
      let status;
      if (primary === undefined || primary.status === "failed") status = "not_counted";
      else if (primary.status === "ambiguous") status = "ambiguous";
      else if (primary.status === "not_buildable") status = "not_buildable";
      else status = primary.hinted_documents === check.indexed_documents ? "match" : "mismatch";
      if (primary?.hinted_documents !== undefined) row.hinted_documents = primary.hinted_documents;
      if (primary?.server_code !== undefined) row.server_code = primary.server_code;
      // A live-and-code check is also counted on the code definition's twin
      // when it has the live index's name; both counts must agree.
      if (check.source === "live_and_code" && code?.status === "counted") {
        row.code_hinted_documents = code.hinted_documents;
        if (status === "match" && code.hinted_documents !== check.indexed_documents) status = "mismatch";
      }
      if (BLOCKING.has(status)) blocking += 1;
      rows.push({ ...row, status });
    }
  }
  for (const row of pending.values()) {
    const left = { ns: row.ns, index: row.index, source: row.kind, status: "no_census_check" };
    if (row.hinted_documents !== undefined) left.hinted_documents = row.hinted_documents;
    if (row.server_code !== undefined) left.server_code = row.server_code;
    rows.push(left);
  }
  const before = mongod.blockers.indexed_count_mismatch ?? 0;
  const section = {
    ...mongod,
    totals: { ...mongod.totals, hinted: rows.length },
    hinted: rows,
    blockers: sortedObject({ ...mongod.blockers, indexed_count_mismatch: blocking }),
  };
  const out = {
    ...result,
    blockers: sortedObject({
      ...result.blockers,
      indexed_count_mismatch: (result.blockers.indexed_count_mismatch ?? 0) - before + blocking,
    }),
    sections: { ...result.sections, mongod: section },
  };
  const vocabulary = result[RESULT_VOCABULARY];
  assertValueFree(out, vocabulary === undefined ? {} : { vocabulary });
  if (vocabulary !== undefined) Object.defineProperty(out, RESULT_VOCABULARY, { value: vocabulary, enumerable: false });
  return out;
}
