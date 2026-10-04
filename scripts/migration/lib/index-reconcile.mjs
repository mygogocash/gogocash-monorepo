// Scan 8, the index half (#3029, plan §3 "Indexes and money"): the live
// indexes from the archive's namespace metadata, joined with the indexes the
// committed code contracts declare (packages/db/contracts/code, #3044).
//
// The join, per namespace, with the `_id_` index left out on both sides:
//   - a live index with a code index's name is a "match" when their
//     definitions are equal, else a "definition-mismatch" that lists the
//     names of the differing options;
//   - a code index with no live index of its name, but an unclaimed live
//     index with its definition, is a "name-mismatch";
//   - what is left is "code-only" (code) or "live-only" (live).
// A definition is the key (field order and direction; a numeric direction by
// its sign; a text index by its fields), unique, sparse, the partial filter
// (numbers by value, key order ignored, a $type operand by its sorted type
// names), expireAfterSeconds, the collation and the text options. A
// collation is compared on the fields code sets, the rest against ICU's
// root defaults (COLLATION_DEFAULTS; a locale whose own defaults differ,
// such as th with alternate "shifted", reports a definition mismatch even
// when both sides agree), and the simple locale is no collation; `version`
// and `hidden` are not compared. A semantic equal spelled differently (a
// redundant `$exists: true` beside `$type`, say) is a mismatch too: the code
// index then keeps `source: "code"`, which fails safe.
//
// Value-free (plan §14.1). A row names a code index by its name, which is
// code and joins the scan's vocabulary when the scan is built (a name the
// markdown report could not print is refused), and a live-only index by its
// normalised name as path segments. A mismatch lists option names only, so a
// partial-filter literal or a collation locale that differs from code never
// leaves the process. A live-only row carries its normalised key fields, its
// option names, expireAfterSeconds when it is a count, and its partial filter
// only when every term is a $type or $exists test on a field the walker
// prints as itself. Anything a contract could not hold that way is
// "withheld", with the reasons: a name or a key field that normalises to a
// token, a key kind a contract cannot hold value-free (`text`, whose weights
// and language options have no contract field, or `2d` and `geoHaystack`),
// a partial filter with a literal or an operator beyond $type and $exists,
// any collation other than simple (its locale is a literal) and a TTL that
// is not a count.
// lib/contracts.mjs builds live contracts from these rows only, so a
// withheld index stays out of every contract.
//
// `enforced` lists the paths Mongo enforces a unique or a TTL on for every
// document: a single-field live index that is unique, or has
// expireAfterSeconds, and has no partial filter (which narrows it to the
// documents the filter selects). Sparse, hidden, a collation, withheld or
// mismatched do not matter: none of them lets Mongo accept a duplicate value
// or keep an expired document. The contracts set mongo_enforced for unique
// and ttl constraints from it. A namespace whose metadata lists no index,
// not even `_id_`, is reported like one without metadata: the archive reader
// reads absent index metadata as an empty list.
//
// Index mismatches are reported, not blocking: the unique checks (scan 6)
// already re-check every live and code unique over the documents.

import { splitNamespace } from "./engine.mjs";
import { BSON_TYPE_NAMES, normalizeSegment, pointerOf } from "./walker.mjs";
import { loadCodeContracts } from "./writer-map.mjs";

/** Printable ASCII without the space, backtick and pipe the markdown report relies on. */
const SAFE_NAME = /^[\x21-\x5f\x61-\x7b\x7d\x7e]+$/;

const STATUSES = Object.freeze([
  "match",
  "name-mismatch",
  "definition-mismatch",
  "live-only",
  "code-only",
]);

/** The definition fields, in the order a mismatch lists them. */
const DEFINITION_FIELDS = Object.freeze([
  "key",
  "unique",
  "sparse",
  "partialFilterExpression",
  "expireAfterSeconds",
  "collation",
  "weights",
  "default_language",
  "language_override",
]);

const OPTIONS = Object.freeze([
  "case_insensitive",
  "collation",
  "hidden",
  "partial",
  "sparse",
  "ttl",
  "unique",
]);

const WITHHELD = Object.freeze(["collation", "field", "key", "name", "partial_filter", "ttl"]);

const KEY_KINDS = Object.freeze(["text", "2dsphere", "2d", "geoHaystack", "hashed"]);
const DIRECTIONS = Object.freeze(["ascending", "descending", ...KEY_KINDS, "other"]);
/** The directions the contract schema's index key can hold. */
const CONTRACT_DIRECTIONS = new Set(["ascending", "descending", "2dsphere", "hashed"]);

/** ICU's root defaults (the "en" ones) for the collation fields code may leave out. */
const COLLATION_DEFAULTS = Object.freeze({
  strength: 3,
  caseLevel: false,
  caseFirst: "off",
  numericOrdering: false,
  alternate: "non-ignorable",
  maxVariable: "punct",
  normalization: false,
  backwards: false,
});

const TYPE_ALIASES = new Set([...BSON_TYPE_NAMES, "number"]);
/** $type's numeric codes, as BSON type names. */
const TYPE_CODES = new Map([
  [1, "double"],
  [2, "string"],
  [3, "object"],
  [4, "array"],
  [5, "binData"],
  [6, "undefined"],
  [7, "objectId"],
  [8, "bool"],
  [9, "date"],
  [10, "null"],
  [11, "regex"],
  [12, "dbPointer"],
  [13, "javascript"],
  [14, "symbol"],
  [15, "javascriptWithScope"],
  [16, "int"],
  [17, "timestamp"],
  [18, "long"],
  [19, "decimal"],
  [-1, "minKey"],
  [127, "maxKey"],
]);

/** Index scan failures carry a code and never a name or a value. */
export class IndexReconcileError extends Error {
  constructor(code, detail) {
    super(`${code}: ${detail}`);
    this.name = "IndexReconcileError";
    this.code = code;
  }
}

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

/** A plain document: not a BSON wrapper, a Date or an array. */
const isPlain = (v) =>
  isObject(v) &&
  v._bsontype === undefined &&
  (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null);

/** A number from plain JSON or canonical EJSON (Int32, Double, Long), else null. */
function numberOf(value) {
  if (typeof value === "number") return value;
  if (typeof value === "bigint") return Number(value);
  const tag = value?._bsontype;
  if ((tag === "Int32" || tag === "Double") && typeof value.value === "number") return value.value;
  if (tag === "Long" && typeof value.toNumber === "function") return value.toNumber();
  return null;
}

/** A boolean index option: true, or a non-zero number as older servers stored it. */
function flag(value) {
  if (typeof value === "boolean") return value;
  const n = numberOf(value);
  return n !== null && n !== 0;
}

/**
 * A stable spelling of a value for comparison: numbers by value, keys
 * sorted, and a $type operand by its sorted type names, so 2 and "string"
 * agree, and so do [2, 10] and ["null", "string"].
 */
function canonical(value, key = null) {
  const types = key === "$type" ? typeNamesOf(value) : null;
  return types === null ? stable(value) : JSON.stringify([...types].sort());
}

function stable(value) {
  if (value === null || value === undefined) return "null";
  const n = numberOf(value);
  if (n !== null) return `{"$n":${JSON.stringify(String(n))}}`;
  if (typeof value !== "object") return JSON.stringify(value);
  if (value instanceof Date) return `{"$date":${value.getTime()}}`;
  const tag = value._bsontype;
  if (tag === "Decimal128") return `{"$n":${JSON.stringify(value.toString())}}`;
  if (tag === "ObjectId") return `{"$oid":"${value.toHexString()}"}`;
  if (tag !== undefined) return `{"$bson":${JSON.stringify(tag)}}`;
  if (Array.isArray(value)) return `[${value.map((item) => stable(item)).join(",")}]`;
  return `{${Object.keys(value)
    .sort()
    .map((name) => `${JSON.stringify(name)}:${canonical(value[name], name)}`)
    .join(",")}}`;
}

/** $type's operand as BSON type names (or "number"), in order; null if unknown. */
function typeNamesOf(operand) {
  const items = Array.isArray(operand) ? operand : [operand];
  if (items.length === 0) return null;
  const names = [];
  for (const item of items) {
    let name = null;
    if (typeof item === "string") name = TYPE_ALIASES.has(item) ? item : null;
    else {
      const code = numberOf(item);
      name = code === null ? null : (TYPE_CODES.get(code) ?? null);
    }
    if (name === null) return null;
    if (!names.includes(name)) names.push(name);
  }
  return names;
}

/** An index key as [field, direction] pairs: a contract's list or a live spec's object. */
function pairsOf(key) {
  if (Array.isArray(key)) return key.filter((pair) => Array.isArray(pair) && pair.length === 2);
  return isObject(key) ? Object.entries(key) : [];
}

function directionOf(value) {
  if (typeof value === "string") return KEY_KINDS.includes(value) ? value : "other";
  const n = numberOf(value);
  if (n === null || n === 0 || Number.isNaN(n)) return "other";
  return n > 0 ? "ascending" : "descending";
}

/**
 * The key as comparable terms. Text fields become one term of their sorted
 * names: code lists them as "text" entries, and the server as `_fts` and
 * `_ftsx` with the fields in `weights`.
 */
function keyTermsOf(pairs, weights) {
  const terms = [];
  let text = false;
  const textFields = pairs.filter(([, d]) => d === "text").map(([f]) => String(f));
  for (const [field, direction] of pairs) {
    const name = String(field);
    if (name === "_ftsx") continue;
    if (direction === "text") {
      if (text) continue;
      text = true;
      const fields = name === "_fts" && isObject(weights) ? Object.keys(weights) : textFields;
      terms.push(`text:${[...fields].sort().join(",")}`);
      continue;
    }
    terms.push(`${name}:${directionOf(direction)}`);
  }
  return JSON.stringify(terms);
}

/** A collation that is not binary, or null: absent and the simple locale are the same. */
function effectiveCollation(collation) {
  if (!isObject(collation) || collation.locale === "simple") return null;
  return collation;
}

function collationsDiffer(live, code) {
  const l = effectiveCollation(live);
  const c = effectiveCollation(code);
  if (l === null || c === null) return l !== c;
  if (canonical(l.locale) !== canonical(c.locale)) return true;
  for (const [field, fallback] of Object.entries(COLLATION_DEFAULTS)) {
    const left = canonical(field in l ? l[field] : fallback);
    const right = canonical(field in c ? c[field] : fallback);
    if (left !== right) return true;
  }
  return false;
}

/** The comparable definition of a live spec or a code contract index. */
function definitionOf(index) {
  const pairs = pairsOf(index.key);
  const textIndex = pairs.some(([, d]) => d === "text");
  const weights = isObject(index.weights)
    ? Object.values(index.weights).every((w) => numberOf(w) === 1)
      ? null
      : canonical(index.weights)
    : null;
  const optionText = (value, fallback) =>
    value === undefined || value === fallback ? null : canonical(value);
  return {
    key: keyTermsOf(pairs, index.weights),
    unique: flag(index.unique),
    sparse: flag(index.sparse),
    partialFilterExpression: isObject(index.partialFilterExpression)
      ? canonical(index.partialFilterExpression)
      : null,
    expireAfterSeconds:
      index.expireAfterSeconds === undefined ? null : canonical(index.expireAfterSeconds),
    collation: index.collation,
    weights: textIndex ? weights : null,
    default_language: textIndex ? optionText(index.default_language, "english") : null,
    language_override: textIndex ? optionText(index.language_override, "language") : null,
  };
}

function differencesOf(live, code) {
  return DEFINITION_FIELDS.filter((field) =>
    field === "collation"
      ? collationsDiffer(live.collation, code.collation)
      : live[field] !== code[field],
  );
}

/** A dotted field name as path segments, and whether every segment prints as itself. */
function fieldPathOf(field) {
  const text = String(field);
  const path = text.split(".").map((segment) => normalizeSegment(segment, 0));
  return { path, exact: path.join(".") === text };
}

/** The $type and $exists terms of a partial filter, or null when it holds anything else. */
function filterTermsOf(filter) {
  if (!isPlain(filter)) return null;
  const terms = [];
  for (const [field, condition] of Object.entries(filter)) {
    if (field.startsWith("$")) return null;
    const { path, exact } = fieldPathOf(field);
    if (!exact || !isPlain(condition)) return null;
    const operators = Object.keys(condition);
    if (operators.length === 0) return null;
    for (const op of operators) {
      const operand = condition[op];
      if (op === "$exists") {
        if (typeof operand !== "boolean" && numberOf(operand) === null) return null;
        terms.push({ path, exists: flag(operand) ? "yes" : "no" });
      } else if (op === "$type") {
        const types = typeNamesOf(operand);
        if (types === null) return null;
        terms.push({ path, types });
      } else {
        return null;
      }
    }
  }
  return terms.sort((a, b) => {
    const left = pointerOf(a.path);
    const right = pointerOf(b.path);
    return left < right ? -1 : left > right ? 1 : 0;
  });
}

function liveOnlyRow(spec) {
  const index = spec.raw;
  const withheld = new Set();
  const name = normalizeSegment(spec.name, 0);
  if (name !== spec.name) withheld.add("name");
  const fields = pairsOf(index.key).map(([field, value]) => {
    const { path, exact } = fieldPathOf(field);
    if (!exact) withheld.add("field");
    const direction = directionOf(value);
    if (!CONTRACT_DIRECTIONS.has(direction)) withheld.add("key");
    return { path, direction };
  });
  if (fields.length === 0) withheld.add("key");

  const options = [];
  if (flag(index.unique)) options.push("unique");
  if (flag(index.sparse)) options.push("sparse");
  if (flag(index.hidden)) options.push("hidden");
  const collation = effectiveCollation(index.collation);
  if (collation !== null) {
    options.push("collation");
    const strength = numberOf(collation.strength);
    if (strength !== null && strength <= 2) options.push("case_insensitive");
    withheld.add("collation");
  }
  let filter = null;
  if (index.partialFilterExpression !== undefined) {
    options.push("partial");
    filter = filterTermsOf(index.partialFilterExpression);
    if (filter === null) withheld.add("partial_filter");
  }
  let expire = null;
  if (index.expireAfterSeconds !== undefined) {
    options.push("ttl");
    const seconds = numberOf(index.expireAfterSeconds);
    if (Number.isSafeInteger(seconds) && seconds >= 0) expire = seconds;
    else withheld.add("ttl");
  }

  const row = { live_index: { segments: [name] }, status: "live-only", fields, options: options.sort() };
  if (filter !== null) row.filter = filter;
  if (expire !== null) row.expire_after_seconds = expire;
  if (withheld.size > 0) row.withheld = [...withheld].sort();
  return row;
}

/**
 * Paths with a single-field live unique or TTL index that is not partial:
 * what Mongo enforces on every document of the path.
 */
function enforcedOf(specs) {
  const found = new Map();
  for (const { raw } of specs) {
    const pairs = pairsOf(raw.key);
    if (pairs.length !== 1 || raw.partialFilterExpression !== undefined) continue;
    const [field, value] = pairs[0];
    const direction = directionOf(value);
    if (direction !== "ascending" && direction !== "descending") continue;
    const { path } = fieldPathOf(field);
    const add = (constraint) => found.set(`${pointerOf(path)} ${constraint}`, { path, constraint });
    if (flag(raw.unique)) add("unique");
    if (raw.expireAfterSeconds !== undefined) add("ttl");
  }
  return [...found.keys()].sort().map((key) => found.get(key));
}

const rowName = (row) => row.code_index ?? row.live_index.segments[0];

/**
 * Joins one namespace's live index specs (as the archive reader parses them)
 * with its code contract indexes. Returns value-free counts, one row per
 * index, sorted by name, and the enforced unique and ttl paths.
 */
export function reconcileIndexes(liveIndexes, codeIndexes) {
  const live = liveIndexes
    .filter((index) => isObject(index) && index.name !== "_id_")
    .map((index) => ({
      name: typeof index.name === "string" ? index.name : "",
      raw: index,
      definition: definitionOf(index),
    }));
  const code = codeIndexes.map((index) => ({ name: index.name, definition: definitionOf(index) }));

  const claimed = new Set();
  const rows = [];
  const unnamed = [];
  for (const index of code) {
    const same = live.find((spec) => spec.name === index.name);
    if (same === undefined) {
      unnamed.push(index);
      continue;
    }
    claimed.add(same);
    const differences = differencesOf(same.definition, index.definition);
    rows.push(
      differences.length === 0
        ? { code_index: index.name, status: "match" }
        : { code_index: index.name, status: "definition-mismatch", differences },
    );
  }
  for (const index of unnamed) {
    const twin = live.find(
      (spec) => !claimed.has(spec) && differencesOf(spec.definition, index.definition).length === 0,
    );
    if (twin === undefined) {
      rows.push({ code_index: index.name, status: "code-only" });
      continue;
    }
    claimed.add(twin);
    rows.push({ code_index: index.name, status: "name-mismatch", differences: ["name"] });
  }
  for (const spec of live) if (!claimed.has(spec)) rows.push(liveOnlyRow(spec));
  rows.sort((a, b) => (rowName(a) < rowName(b) ? -1 : rowName(a) > rowName(b) ? 1 : 0));
  return {
    live_indexes: live.length,
    code_indexes: code.length,
    indexes: rows,
    enforced: enforcedOf(live),
  };
}

/**
 * The scan. `codeContracts` replaces the committed code contracts (tests pin
 * their own); a collection's code indexes are those of the contract with its
 * name, in any database, as lib/contracts.mjs joins them.
 */
export function createIndexScan({ codeContracts } = {}) {
  const byCollection = new Map();
  const names = new Set();
  for (const contract of codeContracts ?? loadCodeContracts()) {
    const collection = contract?.namespace?.collection;
    const indexes = Array.isArray(contract?.indexes) ? contract.indexes : [];
    if (typeof collection !== "string") continue;
    for (const index of indexes) {
      if (typeof index?.name !== "string" || !SAFE_NAME.test(index.name)) {
        throw new IndexReconcileError(
          "INDEX_NAME_UNSAFE",
          `a code index of ${SAFE_NAME.test(collection) ? collection : "a collection"} has a name the report cannot print`,
        );
      }
      names.add(index.name);
    }
    byCollection.set(collection, indexes);
  }

  return Object.freeze({
    id: "indexes",
    vocabulary: Object.freeze([
      "basis",
      "archive-metadata",
      "metadata",
      "present",
      "live_indexes",
      "code_indexes",
      "indexes",
      "code_index",
      "live_index",
      "status",
      ...STATUSES,
      "differences",
      "name",
      ...DEFINITION_FIELDS,
      "fields",
      "direction",
      ...DIRECTIONS,
      "options",
      ...OPTIONS,
      "filter",
      "exists",
      "yes",
      "no",
      "number",
      "expire_after_seconds",
      "withheld",
      ...WITHHELD,
      "enforced",
      "constraint",
      "status_counts",
      "withheld_indexes",
      ...[...names].sort(),
    ]),

    create(ctx) {
      const metadata = new Map();
      return {
        namespace(ns, entry) {
          metadata.set(ns, entry);
        },

        finish() {
          const skipped = new Set(ctx.options.skipDatabases ?? []);
          const counts = Object.fromEntries(STATUSES.map((status) => [status, 0]));
          let withheld = 0;
          const namespaces = [];
          for (const ns of ctx.namespaceNames()) {
            const { db, collection } = splitNamespace(ns);
            const entry = metadata.get(ns);
            if (skipped.has(db) || entry?.type === "view") continue;
            // No prelude entry, or one that lists no index at all (not even
            // _id_): the archive reader reads absent index metadata as an
            // empty list, so neither says which indexes are live.
            if (entry === undefined || entry.indexes.length === 0) {
              namespaces.push({ ns, metadata: "missing" });
              continue;
            }
            const reconciled = reconcileIndexes(entry.indexes, byCollection.get(collection) ?? []);
            for (const row of reconciled.indexes) {
              counts[row.status] += 1;
              if (row.withheld !== undefined) withheld += 1;
            }
            namespaces.push({ ns, metadata: "present", ...reconciled });
          }
          return {
            basis: "archive-metadata",
            namespaces,
            status_counts: counts,
            withheld_indexes: withheld,
          };
        },
      };
    },
  });
}

/** The scan over the committed code contracts. */
export const indexScan = createIndexScan();
