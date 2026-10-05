// Scan 6: uniqueness (#3029, plan §3 and §4).
//
// Two parts, one section.
//
// Unique checks. Every live unique index (from the archive's namespace
// metadata) and every intended one (from the committed code contracts,
// packages/db/contracts/code, #3044) is re-checked over the raw documents
// with the key §4 gives the PG constraint: type class plus canonical value.
// Int32, Int64, Double and Decimal128 are one class, "number", keyed by the
// shortest round-trip decimal, so 5 = 5.0 = 5n and -0 = 0 as in Mongo; a
// string keys by its exact bytes, or by its ASCII-lowercased bytes under a
// case-insensitive collation (strength 1 or 2); every other type keys by its
// own class and exact bytes, so an ObjectId never equals its hex string. Mongo's
// index semantics are kept: a missing field keys as null unless the index is
// sparse, an array keys each distinct item (an empty array is one key of its
// own), a compound key is the product of its fields, and a partial filter
// decides which documents are indexed. Compound fields that run through one
// array (`{ "items.a": 1, "items.b": 1 }`) key each item's tuple, as mongod
// does, never the product across items; a field an item lacks is null in
// that item's tuple. Two fields that run through different arrays are
// "parallel arrays": mongod refuses such a document, so it is counted, not
// indexed, and a check with any is a blocker
// (unique_checks_with_parallel_arrays), since its other documents were
// checked without it. Two indexes with the same fields,
// sparseness, collation and filter are one check, sourced "live_and_code".
// A check the census cannot evaluate (a filter operator or key kind it does
// not implement) is reported as not evaluated and counted as a blocker:
// "no duplicates" is never claimed for it.
//
// The `_id` index is not re-checked. mongod enforces it for every collection,
// the restored-mongod validate runs in the workflow, and re-checking it would
// hold every id of every collection in memory.
//
// mycashback_linked_ids. Each item is normalised as the resolver does it
// (apps/api/src/user/mycashback-link.ts): new ObjectId(String(v)).toHexString(),
// so an ObjectId and its 24-hex string, in either case, are one id. Per user:
// (a) same-type repeats, an item equal in type and normalised value to an
// earlier item; (b) cross-type repeats, equal only after normalisation. Across
// users: (c) collisions, one normalised id held by more than one user. Each
// (c) is a money-risk ticket: two users could settle against one balance. It
// is "exact_key" when two holders store the same BSON value, which a live
// unique index would have refused, and "normalised_only" when they differ in
// type or hex case, which the type-sensitive index cannot see.
//
// Values never leave the process. Keys and ids are held in memory while the
// census runs; the section carries counts, labels, normalised paths and
// per-run HMAC ids only. Tickets carry at most TICKET_ID_CAP ids each and a
// check at most TICKET_CAP tickets; what is left out is counted, never silent.
//
// Memory is one map entry per distinct key per check: measured at about 180
// bytes per indexed document for a one-field unique, so the largest case
// (1.41M usermycashbacks under buyerId_1) holds about 250 MB while it runs.

import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { BSON_TYPE, walkDocument } from "../../../packages/data-model/src/bson-walk.ts";

import { splitNamespace } from "./engine.mjs";
import { idCanonical } from "./hmac-ids.mjs";
import { doubleBitsOf, int64Of, normalizeSegment, stringContentOf } from "./walker.mjs";

const TICKET_CAP = 200;
const TICKET_ID_CAP = 20;

const DEFAULT_CODE_CONTRACTS = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../packages/db/contracts/code",
);

const TYPE_NAMES = new Map(Object.entries(BSON_TYPE).map(([name, byte]) => [byte, name]));
const typeNameOf = (type) => TYPE_NAMES.get(type) ?? "unknown";

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

function bump(map, key, n = 1) {
  map.set(key, (map.get(key) ?? 0) + n);
}

const sortedCounts = (map) => Object.fromEntries([...map.entries()].sort());

function latin1(bytes, start, end) {
  return Buffer.from(bytes.buffer, bytes.byteOffset + start, end - start).toString("latin1");
}

/** A plain element view: what every value accessor in walker.mjs reads. */
function view(bytes, el) {
  return { bytes, type: el.type, valueStart: el.valueStart, valueEnd: el.valueEnd };
}

// Numbers. A finite number is m x 10^e with m a bigint and no trailing zeros
// in m; the canonical key spells it as `${m}e${e}`.

function scaled(m, e) {
  if (m === 0n) return { kind: "finite", m: 0n, e: 0 };
  let mantissa = m;
  let exponent = e;
  while (mantissa % 10n === 0n) {
    mantissa /= 10n;
    exponent += 1;
  }
  return { kind: "finite", m: mantissa, e: exponent };
}

const F64 = new Float64Array(1);
const U64 = new BigUint64Array(F64.buffer);

/** A double as its shortest round-trip decimal (the plan's money and key rule). */
function fromDouble(x) {
  if (Number.isNaN(x)) return { kind: "nan" };
  if (x === Infinity) return { kind: "inf" };
  if (x === -Infinity) return { kind: "-inf" };
  if (x === 0) return scaled(0n, 0);
  // toExponential() without an argument prints the shortest digits that
  // round-trip, as Number::toString does.
  const [mantissa, exponent] = x.toExponential().split("e");
  const negative = mantissa.startsWith("-");
  const digits = mantissa.replace("-", "").replace(".", "");
  const m = BigInt(digits);
  return scaled(negative ? -m : m, Number(exponent) - (digits.length - 1));
}

function readUint64(bytes, offset) {
  let value = 0n;
  for (let i = 7; i >= 0; i -= 1) value = (value << 8n) | BigInt(bytes[offset + i]);
  return value;
}

function readInt32(bytes, offset) {
  return (
    bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24)
  );
}

const DECIMAL_MAX_COEFFICIENT = 10n ** 34n - 1n;

/** A Decimal128 (BID) as an exact decimal; non-canonical encodings read as zero. */
function fromDecimal(bytes, offset) {
  const low = readUint64(bytes, offset);
  const high = readUint64(bytes, offset + 8);
  const negative = high >> 63n === 1n;
  const combination = (high >> 58n) & 0x1fn;
  if (combination === 0x1fn) return { kind: "nan" };
  if (combination === 0x1en) return { kind: negative ? "-inf" : "inf" };
  if (((high >> 61n) & 0x3n) === 0x3n) return scaled(0n, 0);
  const exponent = Number((high >> 49n) & 0x3fffn) - 6176;
  const coefficient = ((high & 0x1ffffffffffffn) << 64n) | low;
  if (coefficient > DECIMAL_MAX_COEFFICIENT) return scaled(0n, 0);
  return scaled(negative ? -coefficient : coefficient, exponent);
}

function numberOf(el) {
  switch (el.type) {
    case BSON_TYPE.double:
      U64[0] = doubleBitsOf(el);
      return fromDouble(F64[0]);
    case BSON_TYPE.int:
      return scaled(BigInt(readInt32(el.bytes, el.valueStart)), 0);
    case BSON_TYPE.long:
      return scaled(int64Of(el), 0);
    case BSON_TYPE.decimal:
      return fromDecimal(el.bytes, el.valueStart);
    default:
      return null;
  }
}

const numberKey = (n) => (n.kind === "finite" ? `number:${n.m}e${n.e}` : `number:${n.kind}`);

const RANK = { "-inf": 0, finite: 1, inf: 2 };

/** -1, 0 or 1; null when either side is NaN, which no range operator matches. */
function compareNumbers(a, b) {
  if (a.kind === "nan" || b.kind === "nan") return null;
  if (a.kind !== "finite" || b.kind !== "finite") return Math.sign(RANK[a.kind] - RANK[b.kind]);
  let left = a.m;
  let right = b.m;
  if (a.e > b.e) left *= 10n ** BigInt(a.e - b.e);
  else if (b.e > a.e) right *= 10n ** BigInt(b.e - a.e);
  return left < right ? -1 : left > right ? 1 : 0;
}

// Keys. `${class}:${payload}`, where the payload is exact bytes as latin1.

const NULL_KEY = "null:";
const EMPTY_ARRAY_KEY = "empty_array:";
const STRING_LIKE = new Set([BSON_TYPE.string, BSON_TYPE.symbol]);
const NUMERIC = new Set([BSON_TYPE.double, BSON_TYPE.int, BSON_TYPE.long, BSON_TYPE.decimal]);
const NON_ASCII = /[\u0080-\u00ff]/;

function stringText(el) {
  const { start, end } = stringContentOf(el);
  return latin1(el.bytes, start, end);
}

/** The index key of one value; `stats.ciNonAscii` counts what lower() cannot fold. */
function keyOf(el, ci, stats) {
  if (NUMERIC.has(el.type)) return numberKey(numberOf(el));
  if (STRING_LIKE.has(el.type)) {
    let text = stringText(el);
    if (ci) {
      if (NON_ASCII.test(text)) stats.ciNonAscii += 1;
      text = text.replace(/[A-Z]+/g, (run) => run.toLowerCase());
    }
    return `string:${text}`;
  }
  if (el.type === BSON_TYPE.null || el.type === BSON_TYPE.undefined) return NULL_KEY;
  return `${typeNameOf(el.type)}:${latin1(el.bytes, el.valueStart, el.valueEnd)}`;
}

const classOf = (key) => key.slice(0, key.indexOf(":"));

// Paths. A dotted index or filter field resolves to the values Mongo would
// reach: an object descends by name (the first element with that name, as
// mongod reads a duplicated field), an array by position for a numeric
// component and, implicitly, into each object item.

const UTF8 = new TextEncoder();

function compilePath(dotted) {
  return dotted.split(".").map((part) => ({
    bytes: UTF8.encode(part),
    index: /^(?:0|[1-9][0-9]*)$/.test(part) ? Number(part) : -1,
  }));
}

function nameIs(bytes, el, part) {
  const length = el.nameEnd - el.nameStart;
  if (length !== part.bytes.length) return false;
  for (let i = 0; i < length; i += 1) {
    if (bytes[el.nameStart + i] !== part.bytes[i]) return false;
  }
  return true;
}

function intoObject(bytes, start, depth, parts, k, out, state) {
  for (const el of walkDocument(bytes, start, depth)) {
    if (!nameIs(bytes, el, parts[k])) continue;
    reach(bytes, el, depth, parts, k, out, state);
    return;
  }
}

function reach(bytes, el, depth, parts, k, out, state) {
  if (k === parts.length - 1) {
    out.push(view(bytes, el));
  } else if (el.type === BSON_TYPE.object) {
    intoObject(bytes, el.valueStart, depth + 1, parts, k + 1, out, state);
  } else if (el.type === BSON_TYPE.array) {
    state.crossedArray = true;
    const items = walkDocument(bytes, el.valueStart, depth + 1);
    const part = parts[k + 1];
    if (part.index >= 0 && part.index < items.length) {
      reach(bytes, items[part.index], depth + 1, parts, k + 1, out, state);
    }
    for (const item of items) {
      if (item.type === BSON_TYPE.object) {
        intoObject(bytes, item.valueStart, depth + 2, parts, k + 1, out, state);
      }
    }
  }
}

function resolvePath(raw, parts, state = { crossedArray: false }) {
  const out = [];
  intoObject(raw, 0, 0, parts, 0, out, state);
  return out;
}

function itemsOf(term) {
  return walkDocument(term.bytes, term.valueStart, 1).map((el) => view(term.bytes, el));
}

/** Each term, and the items of each array term: what a query operator tests. */
function candidatesOf(terms) {
  const out = [];
  for (const term of terms) {
    out.push(term);
    if (term.type === BSON_TYPE.array) out.push(...itemsOf(term));
  }
  return out;
}

// Partial filters. The operators Mongo allows in a partialFilterExpression
// (equality, $eq, $exists, $gt, $gte, $lt, $lte, $type, $in, $and, $or) plus
// $ne, which a code contract declares. Anything else throws UNSUPPORTED and
// the check is reported as not evaluated.

const UNSUPPORTED = Symbol("unsupported");

function unsupported() {
  throw UNSUPPORTED;
}

/** A literal from canonical EJSON or plain JSON, as a key and a comparable form. */
function literalOf(value) {
  if (value === null) return { key: NULL_KEY, kind: "null" };
  if (typeof value === "string") {
    const text = Buffer.from(value, "utf8").toString("latin1");
    return { key: `string:${text}`, kind: "string", text };
  }
  if (typeof value === "boolean") {
    return { key: `bool:${value ? "\u0001" : "\u0000"}`, kind: "bool" };
  }
  let number = null;
  if (typeof value === "number") number = fromDouble(value);
  else if (typeof value === "bigint") number = scaled(value, 0);
  else if (value?._bsontype === "Int32") number = scaled(BigInt(value.value), 0);
  else if (value?._bsontype === "Double") number = fromDouble(value.value);
  else if (value?._bsontype === "Long") number = scaled(BigInt(value.toString()), 0);
  else if (value?._bsontype === "Decimal128") number = fromDecimal(value.bytes, 0);
  if (number !== null) return { key: numberKey(number), kind: "number", number };
  if (value?._bsontype === "ObjectId") {
    return { key: `objectId:${Buffer.from(value.id).toString("latin1")}`, kind: "objectId" };
  }
  if (value instanceof Date) {
    const bytes = new Uint8Array(8);
    new DataView(bytes.buffer).setBigInt64(0, BigInt(value.getTime()), true);
    return {
      key: `date:${Buffer.from(bytes).toString("latin1")}`,
      kind: "date",
      millis: BigInt(value.getTime()),
    };
  }
  return unsupported();
}

const TYPE_CODES = new Map([...TYPE_NAMES.entries()]);
TYPE_CODES.set(-1, "minKey");
const NUMBER_TYPES = ["double", "int", "long", "decimal"];

function typeSet(operand, out = new Set()) {
  if (Array.isArray(operand)) {
    for (const item of operand) typeSet(item, out);
    return out;
  }
  if (operand === "number") {
    for (const name of NUMBER_TYPES) out.add(name);
    return out;
  }
  if (typeof operand === "string" && Object.hasOwn(BSON_TYPE, operand)) {
    out.add(operand);
    return out;
  }
  const code = typeof operand === "number" ? operand : operand?.value;
  const name = typeof code === "number" ? TYPE_CODES.get(code) : undefined;
  if (name === undefined) unsupported();
  out.add(name);
  return out;
}

function truthy(operand) {
  if (typeof operand === "boolean") return operand;
  if (typeof operand === "number") return operand !== 0;
  if (typeof operand?.value === "number") return operand.value !== 0;
  return unsupported();
}

function equals(terms, literal) {
  if (literal.key === NULL_KEY) {
    return (
      terms.length === 0 ||
      candidatesOf(terms).some((c) => c.type === BSON_TYPE.null || c.type === BSON_TYPE.undefined)
    );
  }
  return candidatesOf(terms).some((c) => keyOf(c, false, null) === literal.key);
}

function comparator(literal) {
  if (literal.kind === "string") {
    // Binary order of the UTF-8 bytes, as the simple collation compares.
    return (c) => {
      if (!STRING_LIKE.has(c.type)) return null;
      const text = stringText(c);
      return text < literal.text ? -1 : text > literal.text ? 1 : 0;
    };
  }
  if (literal.kind === "number") {
    return (c) => (NUMERIC.has(c.type) ? compareNumbers(numberOf(c), literal.number) : null);
  }
  if (literal.kind === "date") {
    return (c) => {
      if (c.type !== BSON_TYPE.date) return null;
      const millis = int64Of(c);
      return millis < literal.millis ? -1 : millis > literal.millis ? 1 : 0;
    };
  }
  return unsupported();
}

const RANGES = {
  $gt: (order) => order > 0,
  $gte: (order) => order >= 0,
  $lt: (order) => order < 0,
  $lte: (order) => order <= 0,
};

function compileOperator(op, operand) {
  if (op === "$exists") {
    const wanted = truthy(operand);
    return (terms) => terms.length > 0 === wanted;
  }
  if (op === "$type") {
    const names = typeSet(operand);
    return (terms) => candidatesOf(terms).some((c) => names.has(typeNameOf(c.type)));
  }
  if (op === "$eq" || op === "$ne") {
    const literal = literalOf(operand);
    return op === "$eq" ? (terms) => equals(terms, literal) : (terms) => !equals(terms, literal);
  }
  if (op === "$in") {
    if (!Array.isArray(operand)) unsupported();
    const literals = operand.map(literalOf);
    return (terms) => literals.some((literal) => equals(terms, literal));
  }
  if (Object.hasOwn(RANGES, op)) {
    const order = comparator(literalOf(operand));
    const accept = RANGES[op];
    return (terms) =>
      candidatesOf(terms).some((c) => {
        const result = order(c);
        return result !== null && accept(result);
      });
  }
  return unsupported();
}

const isPlain = (v) =>
  isObject(v) &&
  v._bsontype === undefined &&
  !(v instanceof Date) &&
  (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null);

function compileField(field, condition) {
  const parts = compilePath(field);
  const keys = isPlain(condition) ? Object.keys(condition) : [];
  if (keys.length > 0 && keys.every((key) => key.startsWith("$"))) {
    const tests = keys.map((op) => compileOperator(op, condition[op]));
    return (raw) => {
      const terms = resolvePath(raw, parts);
      return tests.every((t) => t(terms));
    };
  }
  if (isPlain(condition) || Array.isArray(condition)) unsupported();
  const literal = literalOf(condition);
  return (raw) => equals(resolvePath(raw, parts), literal);
}

function compileFilter(filter) {
  if (!isPlain(filter)) unsupported();
  const tests = [];
  for (const [key, condition] of Object.entries(filter)) {
    if (key === "$and" || key === "$or") {
      if (!Array.isArray(condition) || condition.length === 0) unsupported();
      const parts = condition.map(compileFilter);
      tests.push(
        key === "$and" ? (raw) => parts.every((t) => t(raw)) : (raw) => parts.some((t) => t(raw)),
      );
    } else if (key.startsWith("$")) {
      unsupported();
    } else {
      tests.push(compileField(key, condition));
    }
  }
  return (raw) => tests.every((t) => t(raw));
}

/** A stable spelling of a filter, for matching a live index to a code one. */
function stable(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (value instanceof Date) return `{"$date":${value.getTime()}}`;
  const tag = value._bsontype;
  if (tag === "Int32" || tag === "Double") return JSON.stringify(value.value);
  if (tag === "Long" || tag === "Decimal128") return JSON.stringify(value.toString());
  if (tag === "ObjectId") return `{"$oid":"${value.toHexString()}"}`;
  if (tag !== undefined) return `{"$bson":${JSON.stringify(tag)}}`;
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  return `{${Object.keys(value)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stable(value[key])}`)
    .join(",")}}`;
}

function countOf(value) {
  if (typeof value === "number") return value;
  if (typeof value?.value === "number") return value.value;
  return null;
}

/** ICU strength 1 or 2 ignores case; "simple" is binary. */
function caseInsensitive(collation) {
  if (!isObject(collation) || collation.locale === "simple") return false;
  const strength = countOf(collation.strength);
  return strength !== null && strength <= 2;
}

/**
 * One unique check from a live index spec (`key` an object) or a code
 * contract spec (`key` a list of [field, direction] pairs).
 */
function specOf(index, source) {
  const pairs = Array.isArray(index.key)
    ? index.key
    : isObject(index.key)
      ? Object.entries(index.key)
      : [];
  const fields = pairs.map(([field]) => String(field));
  const filter = isObject(index.partialFilterExpression) ? index.partialFilterExpression : null;
  const sparse = index.sparse === true;
  const ci = caseInsensitive(index.collation);
  let reason = null;
  if (fields.length === 0) reason = "unsupported_key";
  for (const [field, direction] of pairs) {
    if (typeof direction === "string" || String(field).includes("$**")) reason = "unsupported_key";
  }
  let test = null;
  if (reason === null && filter !== null) {
    try {
      test = compileFilter(filter);
    } catch (error) {
      if (error !== UNSUPPORTED) throw error;
      reason = "unsupported_filter";
    }
  }
  const options = [];
  if (ci) options.push("case_insensitive");
  if (filter !== null) options.push("partial");
  if (sparse) options.push("sparse");
  return {
    name: typeof index.name === "string" ? index.name : "",
    source,
    fields,
    parts: fields.map(compilePath),
    sparse,
    ci,
    test,
    reason,
    options,
    signature: stable([fields, sparse, ci, filter]),
  };
}

/**
 * The I6 membership test of one unique from a code contract (#3022, plan §0
 * I6), for the loader's verify: the same spec (specOf) and the same decision
 * (membershipOf) as the census, so the verify and the census cannot disagree
 * on which documents mongod indexes. `reason` is null when the census can
 * evaluate the index, else its not-evaluated reason ("unsupported_filter",
 * "unsupported_key"); `indexes` then throws rather than guess.
 *
 * @param {{ name?: string, key: ReadonlyArray<readonly [string, unknown]>, sparse?: boolean, partialFilterExpression?: Record<string, unknown>, collation?: Record<string, unknown> }} index
 * @returns {{ readonly reason: string | null, indexes(raw: Uint8Array): "indexed" | "not-indexed" | "parallel" }}
 */
export function uniqueMembership(index) {
  const spec = specOf(index, "code");
  const reason = spec.reason;
  return Object.freeze({
    reason,
    indexes(raw) {
      if (reason !== null) throw new Error(`uniqueMembership: not evaluated (${reason})`);
      return membershipOf(spec, raw).status;
    },
  });
}

/** A key map entry once a second document holds the key. */
class Duplicate {
  constructor(first) {
    this.documents = 1;
    this.ids = first === "" ? [] : [first];
    this.withoutId = first === "" ? 1 : 0;
  }

  add(id) {
    this.documents += 1;
    if (id === "") this.withoutId += 1;
    else if (this.ids.length < TICKET_ID_CAP) this.ids.push(id);
  }
}

function newCheck(spec) {
  return {
    spec,
    indexed: 0,
    keys: new Map(),
    duplicates: [],
    fieldClasses: spec.fields.map(() => new Map()),
    stats: { ciNonAscii: 0 },
    parallelArrays: 0,
    arrayTraversals: 0,
    withoutId: 0,
  };
}

/**
 * The distinct keys of one field of one document (null when it is missing),
 * whether they came from an array, whether the path crossed an array on the
 * way, and how many string keys lower() could not fully fold.
 */
function fieldKeys(raw, parts, ci) {
  const state = { crossedArray: false };
  const terms = resolvePath(raw, parts, state);
  const stats = { ciNonAscii: 0 };
  if (terms.length === 0) return { keys: null, multi: false, crossed: state.crossedArray, stats };
  const keys = new Set();
  let multi = terms.length > 1;
  for (const term of terms) {
    if (term.type === BSON_TYPE.array) {
      const items = itemsOf(term);
      if (items.length === 0) keys.add(EMPTY_ARRAY_KEY);
      for (const item of items) keys.add(keyOf(item, ci, stats));
      multi = true;
    } else {
      keys.add(keyOf(term, ci, stats));
    }
  }
  return { keys: [...keys], multi, crossed: state.crossedArray, stats };
}

const PARALLEL = Symbol("parallel arrays");

/** The first element named `part` in the object at `start`, as mongod reads it; or null. */
function namedIn(bytes, start, depth, part) {
  for (const el of walkDocument(bytes, start, depth)) {
    if (nameIs(bytes, el, part)) return el;
  }
  return null;
}

/**
 * Where a dotted path first meets an array under the object at `start`:
 * `{ kind: "missing" }`, `{ kind: "value", el }` with no array on the way, or
 * `{ kind: "array", el, at, depth }` when the value at parts[0..at] is an
 * array (at = parts.length - 1 when the field's own value is the array).
 */
function firstArray(bytes, start, depth, parts) {
  let from = start;
  let level = depth;
  for (let k = 0; k < parts.length; k += 1) {
    const el = namedIn(bytes, from, level, parts[k]);
    if (el === null) return { kind: "missing" };
    if (el.type === BSON_TYPE.array) return { kind: "array", el, at: k, depth: level };
    if (k === parts.length - 1) return { kind: "value", el };
    if (el.type !== BSON_TYPE.object) return { kind: "missing" };
    from = el.valueStart;
    level += 1;
  }
  return { kind: "missing" };
}

/** Every combination of one key per field, as tuples in field order. */
function product(lists) {
  let tuples = [[]];
  for (const keys of lists) {
    const next = [];
    for (const tuple of tuples) for (const key of keys) next.push([...tuple, key]);
    tuples = next;
  }
  return tuples;
}

/**
 * The key tuples of the object at `start` for the fields `partsList`, or
 * PARALLEL when two of them run through different arrays. With at most one
 * field reaching an array, the tuples are the product of each field's keys.
 * When several reach the same array, each item contributes its own tuple
 * (recursively, so a deeper shared array works the same way); a field the
 * item lacks is null, and a field whose own value is the shared array keys
 * the item itself. A numeric component right after the shared array (a
 * positional path) is not modelled: it reads as PARALLEL, so the document is
 * counted and the check blocks rather than being keyed by a guess.
 */
function objectTuples(bytes, start, depth, partsList, ci, stats) {
  const located = partsList.map((parts) => firstArray(bytes, start, depth, parts));
  const viaArray = [];
  located.forEach((loc, i) => {
    if (loc.kind === "array") viaArray.push(i);
  });
  if (viaArray.length < 2) {
    return product(
      partsList.map((parts) => {
        const state = { crossedArray: false };
        const out = [];
        intoObject(bytes, start, depth, parts, 0, out, state);
        if (out.length === 0) return [NULL_KEY];
        const keys = new Set();
        for (const term of out) {
          if (term.type === BSON_TYPE.array) {
            const items = itemsOf(term);
            if (items.length === 0) keys.add(EMPTY_ARRAY_KEY);
            for (const item of items) keys.add(keyOf(item, ci, stats));
          } else {
            keys.add(keyOf(term, ci, stats));
          }
        }
        return [...keys];
      }),
    );
  }
  const shared = located[viaArray[0]];
  for (const i of viaArray) {
    const loc = located[i];
    if (loc.el.valueStart !== shared.el.valueStart) return PARALLEL;
    if ((partsList[i][loc.at + 1]?.index ?? -1) >= 0) return PARALLEL;
  }
  // Fields that do not reach the array: one key each, the same for every item.
  const fixed = located.map((loc) => {
    if (loc.kind === "value") return keyOf(view(bytes, loc.el), ci, stats);
    return NULL_KEY;
  });
  const rests = viaArray.map((i) => partsList[i].slice(located[i].at + 1));
  const items = walkDocument(bytes, shared.el.valueStart, shared.depth + 1);
  const perItem = [];
  if (items.length === 0) {
    perItem.push(rests.map((rest) => (rest.length === 0 ? EMPTY_ARRAY_KEY : NULL_KEY)));
  }
  const deeper = rests.filter((rest) => rest.length > 0);
  const keysItem = deeper.length < rests.length;
  for (const item of items) {
    let inner = [deeper.map(() => NULL_KEY)];
    if (deeper.length > 0 && item.type === BSON_TYPE.object) {
      inner = objectTuples(bytes, item.valueStart, shared.depth + 2, deeper, ci, stats);
      if (inner === PARALLEL) return PARALLEL;
    }
    // Only a field whose own value is the shared array keys the item itself.
    const own = keysItem ? keyOf(view(bytes, item), ci, stats) : null;
    for (const tuple of inner) {
      let next = 0;
      perItem.push(rests.map((rest) => (rest.length === 0 ? own : tuple[next++])));
    }
  }
  return perItem.map((tuple) => {
    const out = [...fixed];
    viaArray.forEach((i, k) => {
      out[i] = tuple[k];
    });
    return out;
  });
}

/** One composite key; a one-field index keys by the field's key itself. */
const compositeOf = (tuple) =>
  tuple.length === 1 ? tuple[0] : tuple.map((key) => `${key.length}|${key}`).join("");

/**
 * Whether mongod indexes one document under `spec`. The census (indexDocument)
 * and the loader's I6 verify (uniqueMembership) both decide it here, so they
 * cannot drift apart. `status` is "not-indexed" when the index is sparse and
 * every key field is missing, or the partial filter rejects the document;
 * "parallel" when two key fields run through different arrays, which mongod
 * refuses ("cannot index parallel arrays"); else "indexed", with each
 * field's keys, the per-item tuples when two or more fields reach one shared
 * array (null otherwise), and how many string keys lower() could not fold.
 */
function membershipOf(spec, raw) {
  const perField = spec.parts.map((parts) => fieldKeys(raw, parts, spec.ci));
  if (spec.sparse && perField.every((f) => f.keys === null)) return { status: "not-indexed" };
  if (spec.test !== null && !spec.test(raw)) return { status: "not-indexed" };
  if (perField.filter((f) => f.multi || f.crossed).length > 1) {
    // Two or more fields reach an array: per item when it is one array,
    // refused by mongod when they differ.
    const stats = { ciNonAscii: 0 };
    const tuples = objectTuples(raw, 0, 0, spec.parts, spec.ci, stats);
    if (tuples === PARALLEL) return { status: "parallel" };
    return { status: "indexed", perField, tuples, ciNonAscii: stats.ciNonAscii };
  }
  const ciNonAscii = perField.reduce((n, f) => n + f.stats.ciNonAscii, 0);
  return { status: "indexed", perField, tuples: null, ciNonAscii };
}

function indexDocument(check, raw, id) {
  const { spec } = check;
  const member = membershipOf(spec, raw);
  if (member.status === "not-indexed") return;
  if (member.status === "parallel") {
    check.parallelArrays += 1;
    return;
  }
  const { perField } = member;
  const tuples = member.tuples ?? product(perField.map((f) => f.keys ?? [NULL_KEY]));
  check.stats.ciNonAscii += member.ciNonAscii;
  check.indexed += 1;
  if (id === "") check.withoutId += 1;
  if (perField.some((f) => f.crossed)) check.arrayTraversals += 1;
  spec.fields.forEach((_field, i) => {
    for (const key of new Set(tuples.map((tuple) => tuple[i]))) {
      bump(check.fieldClasses[i], classOf(key));
    }
  });
  const composite = new Set(tuples.map(compositeOf));
  for (const key of composite) {
    const entry = check.keys.get(key);
    if (entry === undefined) {
      check.keys.set(key, id);
    } else if (entry instanceof Duplicate) {
      entry.add(id);
    } else {
      const duplicate = new Duplicate(entry);
      duplicate.add(id);
      check.keys.set(key, duplicate);
      check.duplicates.push(duplicate);
    }
  }
}

function idTickets(ctx, list) {
  return list.slice(0, TICKET_CAP).map((d) => ({
    documents: d.documents,
    ids: d.ids.map((id) => ctx.hmac(id)),
    ids_omitted: d.documents - d.ids.length,
  }));
}

function reportCheck(ctx, check) {
  const { spec } = check;
  const out = {
    index: { segments: [normalizeSegment(spec.name, 0)] },
    source: spec.source,
    fields: spec.fields.map((field, i) => {
      const entry = { path: field.split(".").map((s) => normalizeSegment(s, 0)) };
      if (spec.reason === null) entry.key_classes = sortedCounts(check.fieldClasses[i]);
      return entry;
    }),
    options: spec.options,
    status: spec.reason === null ? "evaluated" : "not_evaluated",
  };
  if (spec.reason !== null) {
    out.reason = spec.reason;
    return out;
  }
  const duplicateDocuments = check.duplicates.reduce((n, d) => n + d.documents, 0);
  return {
    ...out,
    indexed_documents: check.indexed,
    duplicate_keys: check.duplicates.length,
    duplicate_documents: duplicateDocuments,
    ci_non_ascii_keys: check.stats.ciNonAscii,
    parallel_arrays: check.parallelArrays,
    array_traversals: check.arrayTraversals,
    documents_without_id: check.withoutId,
    tickets: idTickets(ctx, check.duplicates),
    tickets_omitted: Math.max(0, check.duplicates.length - TICKET_CAP),
  };
}

// mycashback_linked_ids.

/** Types whose String() could, in principle, spell 24 hex digits. */
const UNVERIFIED = new Set([
  BSON_TYPE.binData,
  BSON_TYPE.decimal,
  BSON_TYPE.array,
  BSON_TYPE.javascript,
  BSON_TYPE.javascriptWithScope,
]);

function isHexRange(bytes, start, end) {
  for (let i = start; i < end; i += 1) {
    const c = bytes[i];
    if (!((c >= 0x30 && c <= 0x39) || (c >= 0x41 && c <= 0x46) || (c >= 0x61 && c <= 0x66))) {
      return false;
    }
  }
  return true;
}

/**
 * The resolver's normalisation, new ObjectId(String(v)).toHexString(), on a
 * raw element: `{ status: "valid", key }` with the 12 id bytes as latin1, or
 * a status of "null" (skipped), "invalid" (dropped by ObjectId.isValid) or
 * "unverified" (a type whose String() form the census does not reproduce).
 * In-process only.
 */
export function linkedIdKey(el) {
  if (el.type === BSON_TYPE.objectId) {
    return { status: "valid", key: latin1(el.bytes, el.valueStart, el.valueEnd) };
  }
  if (STRING_LIKE.has(el.type)) {
    const { start, end } = stringContentOf(el);
    if (end - start !== 24 || !isHexRange(el.bytes, start, end))
      return { status: "invalid", key: null };
    const hex = latin1(el.bytes, start, end);
    return { status: "valid", key: Buffer.from(hex, "hex").toString("latin1") };
  }
  if (el.type === BSON_TYPE.null || el.type === BSON_TYPE.undefined)
    return { status: "null", key: null };
  if (UNVERIFIED.has(el.type)) return { status: "unverified", key: null };
  return { status: "invalid", key: null };
}

function newLinks() {
  return {
    users: 0,
    usersWithLinks: 0,
    notArray: 0,
    items: 0,
    itemTypes: new Map(),
    nullItems: 0,
    invalidItems: 0,
    unverifiedItems: 0,
    sameType: { items: 0, users: 0 },
    crossType: { items: 0, users: 0 },
    holders: new Map(),
    pending: null,
  };
}

const LINKS_POINTER = "/mycashback_linked_ids";
const LINK_ITEMS_POINTER = "/mycashback_linked_ids/*";

function linksVisit(links, el) {
  if (el.depth === 1 && el.pointer === LINKS_POINTER) {
    links.pending ??= [];
    if (el.type !== BSON_TYPE.array) links.notArray += 1;
  } else if (el.depth === 2 && el.pointer === LINK_ITEMS_POINTER) {
    links.pending ??= [];
    links.pending.push({
      typeName: el.typeName,
      ...linkedIdKey(el),
      exact: `${el.type}:${latin1(el.bytes, el.valueStart, el.valueEnd)}`,
    });
  }
}

function linksDocument(links, id, ordinal) {
  links.users += 1;
  const items = links.pending ?? [];
  links.pending = null;
  const sameType = new Set();
  const normalised = new Set();
  const exactByKey = new Map();
  let same = 0;
  let cross = 0;
  for (const item of items) {
    links.items += 1;
    bump(links.itemTypes, item.typeName);
    if (item.status === "null") links.nullItems += 1;
    if (item.status === "invalid") links.invalidItems += 1;
    if (item.status === "unverified") links.unverifiedItems += 1;
    if (item.status !== "valid") continue;
    const typed = `${item.typeName}:${item.key}`;
    if (sameType.has(typed)) same += 1;
    else if (normalised.has(item.key)) cross += 1;
    sameType.add(typed);
    normalised.add(item.key);
    let exact = exactByKey.get(item.key);
    if (exact === undefined) {
      exact = new Set();
      exactByKey.set(item.key, exact);
    }
    exact.add(item.exact);
  }
  if (normalised.size > 0) links.usersWithLinks += 1;
  links.sameType.items += same;
  links.crossType.items += cross;
  if (same > 0) links.sameType.users += 1;
  if (cross > 0) links.crossType.users += 1;
  for (const [key, exact] of exactByKey) {
    let holders = links.holders.get(key);
    if (holders === undefined) {
      holders = [];
      links.holders.set(key, holders);
    }
    holders.push({ id, ordinal, exact });
  }
}

function reportLinks(ctx, ns, links) {
  const collisions = [];
  let exactKey = 0;
  let users = 0;
  for (const [key, holders] of links.holders) {
    if (holders.length < 2) continue;
    collisions.push({ key, holders });
    users += holders.length;
    const seen = new Set();
    let shared = false;
    for (const holder of holders) {
      for (const exact of holder.exact) {
        if (seen.has(exact)) shared = true;
      }
      for (const exact of holder.exact) seen.add(exact);
    }
    if (shared) exactKey += 1;
  }
  return {
    ns,
    users: links.users,
    users_with_links: links.usersWithLinks,
    not_array: links.notArray,
    items: links.items,
    item_types: sortedCounts(links.itemTypes),
    null_items: links.nullItems,
    invalid_items: links.invalidItems,
    unverified_items: links.unverifiedItems,
    same_type_repeats: { ...links.sameType },
    cross_type_repeats: { ...links.crossType },
    cross_user_collisions: {
      ids: collisions.length,
      users,
      exact_key: exactKey,
      normalised_only: collisions.length - exactKey,
    },
    tickets: collisions.slice(0, TICKET_CAP).map(({ key, holders }) => {
      const ids = holders.filter((h) => h.id !== "").slice(0, TICKET_ID_CAP);
      return {
        risk: "money",
        mycashback_id: ctx.hmac(`objectId:${Buffer.from(key, "latin1").toString("hex")}`),
        documents: holders.length,
        ids: ids.map((h) => ctx.hmac(h.id)),
        ids_omitted: holders.length - ids.length,
      };
    }),
    tickets_omitted: Math.max(0, collisions.length - TICKET_CAP),
  };
}

/**
 * The unique indexes the committed code contracts declare (#3044), as
 * `{ collection, name, key, unique, sparse, partialFilterExpression?,
 * collation? }`.
 */
export function loadCodeUniques(directory = DEFAULT_CODE_CONTRACTS) {
  const out = [];
  for (const file of readdirSync(directory)
    .filter((f) => f.endsWith(".json"))
    .sort()) {
    const contract = JSON.parse(readFileSync(join(directory, file), "utf8"));
    const collection = contract?.namespace?.collection;
    if (typeof collection !== "string" || !Array.isArray(contract.indexes)) continue;
    for (const index of contract.indexes) {
      if (index?.unique === true) out.push({ collection, ...index });
    }
  }
  return out;
}

const VOCABULARY = Object.freeze([
  "checks",
  "index",
  "source",
  "live",
  "code",
  "live_and_code",
  "fields",
  "key_classes",
  "number",
  "options",
  "case_insensitive",
  "partial",
  "sparse",
  "status",
  "evaluated",
  "not_evaluated",
  "reason",
  "unsupported_filter",
  "unsupported_key",
  "metadata_after_documents",
  "indexed_documents",
  "duplicate_keys",
  "duplicate_documents",
  "ci_non_ascii_keys",
  "parallel_arrays",
  "array_traversals",
  "documents_without_id",
  "tickets",
  "tickets_omitted",
  "ids_omitted",
  "mycashback_links",
  "users",
  "users_with_links",
  "not_array",
  "items",
  "item_types",
  "null_items",
  "invalid_items",
  "unverified_items",
  "same_type_repeats",
  "cross_type_repeats",
  "cross_user_collisions",
  "exact_key",
  "normalised_only",
  "risk",
  "money",
  "mycashback_id",
  "ticket_counts",
  "duplicate",
  "money_risk",
  "unique_checks_not_evaluated",
  "unique_checks_with_parallel_arrays",
]);

/**
 * The scan. `intended` replaces the committed code contracts as the list of
 * intended uniques (tests pin their own); by default they are read from
 * packages/db/contracts/code when the census starts.
 */
export function createUniquenessScan({ intended } = {}) {
  return Object.freeze({
    id: "uniqueness",
    vocabulary: VOCABULARY,

    create(ctx) {
      const byCollection = new Map();
      for (const index of intended ?? loadCodeUniques()) {
        const list = byCollection.get(index.collection) ?? [];
        list.push(index);
        byCollection.set(index.collection, list);
      }
      const expected = ctx.options.expectedDatabases;
      const spaces = new Map();
      const space = (ns) => {
        let s = spaces.get(ns);
        if (s === undefined) {
          const { db, collection } = splitNamespace(ns);
          s = { documents: 0, checks: [], links: collection === "users" ? newLinks() : null };
          if (expected === undefined || expected.includes(db)) {
            for (const index of byCollection.get(collection) ?? []) {
              s.checks.push(newCheck(specOf(index, "code")));
            }
          }
          spaces.set(ns, s);
        }
        return s;
      };

      return {
        namespace(ns, metadata) {
          const s = space(ns);
          for (const index of metadata.indexes) {
            if (index.unique !== true) continue;
            const spec = specOf(index, "live");
            // Documents already counted would be missing from the check.
            if (s.documents > 0 && spec.reason === null) spec.reason = "metadata_after_documents";
            const same = s.checks.find(
              (c) => c.spec.source === "code" && c.spec.signature === spec.signature,
            );
            if (same === undefined) {
              s.checks.push(newCheck(spec));
            } else {
              same.spec.source = "live_and_code";
              same.spec.name = spec.name;
            }
          }
        },

        visit(ns, el) {
          if (el.depth > 2) return;
          const { links } = space(ns);
          if (links !== null) linksVisit(links, el);
        },

        document(ns, raw, info) {
          const s = space(ns);
          s.documents += 1;
          const id = info.id === null ? "" : idCanonical(info.id);
          if (s.links !== null) linksDocument(s.links, id, s.documents);
          for (const check of s.checks) {
            if (check.spec.reason === null) indexDocument(check, raw, id);
          }
        },

        finish() {
          const namespaces = [];
          const mycashbackLinks = [];
          let notEvaluated = 0;
          let withParallelArrays = 0;
          let duplicates = 0;
          let moneyRisk = 0;
          for (const ns of [...spaces.keys()].sort()) {
            const s = spaces.get(ns);
            if (s.documents === 0) continue;
            if (s.links !== null) {
              const links = reportLinks(ctx, ns, s.links);
              moneyRisk += links.cross_user_collisions.ids;
              mycashbackLinks.push(links);
            }
            if (s.checks.length === 0) continue;
            const checks = s.checks.map((check) => reportCheck(ctx, check));
            for (const check of checks) {
              if (check.status === "not_evaluated") {
                notEvaluated += 1;
              } else {
                duplicates += check.duplicate_keys;
                if (check.parallel_arrays > 0) withParallelArrays += 1;
              }
            }
            namespaces.push({ ns, documents: s.documents, checks });
          }
          return {
            namespaces,
            mycashback_links: mycashbackLinks,
            ticket_counts: { duplicate: duplicates, money_risk: moneyRisk },
            blockers: {
              unique_checks_not_evaluated: notEvaluated,
              unique_checks_with_parallel_arrays: withParallelArrays,
            },
          };
        },
      };
    },
  });
}

/** The scan over the committed code contracts plus the archive's live indexes. */
export const uniquenessScan = createUniquenessScan();
