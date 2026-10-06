// Scan 3: the BSON edge census (#3029, plan §3).
//
// Per path, a counter for every shape that a typed PG column, a JSON
// encoding or a JS driver can lose. Every nonzero counter needs a contract
// disposition (block, type-tag or fidelity column), so each one is named for
// what it is, and only nonzero counters are listed.
//
//   Names        key_dotted, key_dollar_prefixed, key_ejson_wrapper,
//                key_integer_like, key_empty, key_non_ascii,
//                key_invalid_utf8, key_too_long (more than 63 bytes, PG's
//                identifier limit), key_duplicate (a repeated name in one
//                document), key_case_collision (a different name equal
//                ignoring case, in the same object), key_reserved_collision
//                (a PG metadata column, or a sibling's generated column such
//                as amount__t, in the same object)
//   Levels       the same collisions across documents, counted once per
//                level at finish over the union of every document's names
//                under one final parent path: level_case_collisions,
//                level_suffix_collisions (x__t, x_state, x_text, x_neg_zero,
//                x__subtype, x_ejson or x_bson next to x) and
//                level_truncation_collisions (names equal once truncated to
//                63 bytes). A column set is built from every document, so
//                Email in one document and email in another still collide.
//                Each counts the names beyond the first of a group. Map keys
//                (a `<map>` segment) and value-like names are left out: they
//                are never columns. A level holding more than
//                LEVEL_NAME_CAP distinct names is not checked and says so
//                with level_names_unchecked.
//   Arrays       array_index_mismatch (a stored key that is not the position)
//   Strings      string_nul (U+0000 inside the value), string_invalid_utf8
//                (string, symbol, code, regex and DBPointer text)
//   Numbers      double_negative_zero, double_nan, double_positive_infinity,
//                double_negative_infinity, int64_beyond_safe_integer,
//                decimal128 (every Decimal128), decimal128_nan,
//                decimal128_infinity, decimal128_negative_zero, and
//                numeric_type_split (the number of numeric values at a path
//                holding more than one of int, long, double and decimal; the
//                split itself is in numeric_types)
//   Dates        date_outside_js_range, date_outside_pg_range (timestamptz)
//   Binary       binary_non_generic_subtype, binary_uuid_bad_length, with the
//                subtype distribution in binary_subtypes
//   Regex        regex_unknown_flag, regex_flags_unordered, with the flag
//                distribution in regex_flags
//   Types        uncommon_types (undefined, DBPointer, symbol, code,
//                code-with-scope, timestamp, minKey, maxKey)
//   tx_hash      tx_hash_non_ascii: lower() equals ICU strength 2 only for
//                ASCII, so the ci unique index on tx_hash needs ASCII values;
//                tx_hash_not_ascii_hex: plan §4 asserts ASCII hex
//                (/^(0x)?[0-9A-Fa-f]*$/) before lower(tx_hash) stands in for
//                the collation, so any other string (non-ASCII included) is
//                counted
//
// Per namespace: the largest document, documents above the 8 MiB alert line
// and the 16 MiB limit, and the per-run HMAC ids of the oversized documents
// (at most 20), so they can be ticketed without printing an id.
//
// The -0, NaN and infinity classes come from @gogocash/money's float64
// classifier, read from the raw IEEE-754 bits so a NaN payload survives.

import { BSON_TYPE } from "../../../packages/data-model/src/bson-walk.ts";
import { classifyF64 } from "../../../packages/money/src/float64.ts";

import { idCanonical } from "./hmac-ids.mjs";
import {
  MAP_SEGMENT,
  MAX_IDENTIFIER_BYTES,
  binaryOf,
  codeWithScopeCodeOf,
  dateMillisOf,
  dbPointerNamespaceOf,
  decimal128Of,
  doubleBitsOf,
  hasGeneratedSibling,
  hasNulByte,
  int64Of,
  isAsciiRange,
  isValidUtf8,
  isValueLikeName,
  pointerOf,
  regexOf,
  stringContentOf,
  truncatedIdentifier,
} from "./walker.mjs";

const ALERT_BYTES = 8 * 1024 * 1024;
const LIMIT_BYTES = 16 * 1024 * 1024;
const OVERSIZED_ID_CAP = 20;
/**
 * The most distinct names one level keeps for the collision checks. A level
 * of columns is far below it (offers declares 113 top-level fields); a level
 * above it is keyed by data and is reported as unchecked rather than held.
 */
const LEVEL_NAME_CAP = 1000;

const SAFE_INTEGER = BigInt(Number.MAX_SAFE_INTEGER);
/** ECMA-262: a Date holds at most 8.64e15 ms either side of the epoch. */
const JS_DATE_LIMIT = 8_640_000_000_000_000n;
/**
 * PG timestamptz runs from 4714-11-24 00:00 BC to before 294277-01-01 UTC
 * (MIN_TIMESTAMP and END_TIMESTAMP in PG's datatype/timestamp.h, which count
 * microseconds from 2000-01-01), here in Unix milliseconds.
 */
const PG_MIN_MILLIS = -210_866_803_200_000n;
const PG_END_MILLIS = 9_224_318_016_000_000n;

/** Extended JSON v2 wrapper names, plus the legacy v1 forms. */
const EJSON_WRAPPERS = new Set([
  "$oid",
  "$symbol",
  "$numberInt",
  "$numberLong",
  "$numberDouble",
  "$numberDecimal",
  "$binary",
  "$uuid",
  "$code",
  "$scope",
  "$timestamp",
  "$regularExpression",
  "$dbPointer",
  "$date",
  "$minKey",
  "$maxKey",
  "$undefined",
  "$regex",
  "$options",
  "$type",
]);

/** PG metadata columns on a table (plan §4). `id` is where `_id` lands. */
const TOP_LEVEL_RESERVED = new Set([
  "id",
  "_null_present",
  "_extra",
  "_extra_ejson",
  "_extra_bson",
  "_src_ts",
  "_image_source",
  "_migrated_at",
  "_row_hash",
]);
const TOP_LEVEL_RESERVED_PREFIXES = ["_null_present_", "_row_hash_", "_src_ts_"];
/** Columns of a child table built from a subdocument array. */
const CHILD_RESERVED = new Set([
  "parent_id",
  "ordinal",
  "_null_present",
  "_extra",
  "_extra_ejson",
  "_extra_bson",
]);

const UNCOMMON_TYPES = new Set([
  BSON_TYPE.undefined,
  BSON_TYPE.dbPointer,
  BSON_TYPE.symbol,
  BSON_TYPE.javascript,
  BSON_TYPE.javascriptWithScope,
  BSON_TYPE.timestamp,
  BSON_TYPE.minKey,
  BSON_TYPE.maxKey,
]);

const NUMERIC_TYPES = new Set([
  BSON_TYPE.double,
  BSON_TYPE.int,
  BSON_TYPE.long,
  BSON_TYPE.decimal,
]);

const BINARY_SUBTYPES = [
  "generic",
  "function",
  "binary_old",
  "uuid_old",
  "uuid",
  "md5",
  "encrypted",
  "column",
  "sensitive",
  "vector",
];

function subtypeLabel(subtype) {
  if (subtype < BINARY_SUBTYPES.length) return BINARY_SUBTYPES[subtype];
  return subtype >= 0x80 ? "user_defined" : "reserved";
}

/** Valid regex flags, in the alphabetical order BSON requires. */
const REGEX_FLAGS = ["i", "l", "m", "s", "u", "x"];

const DOUBLE_COUNTERS = {
  neg_zero: "double_negative_zero",
  nan: "double_nan",
  pos_inf: "double_positive_infinity",
  neg_inf: "double_negative_infinity",
};

const COUNTERS = [
  "key_dotted",
  "key_dollar_prefixed",
  "key_ejson_wrapper",
  "key_integer_like",
  "key_empty",
  "key_non_ascii",
  "key_invalid_utf8",
  "key_too_long",
  "key_duplicate",
  "key_case_collision",
  "key_reserved_collision",
  "array_index_mismatch",
  "string_nul",
  "string_invalid_utf8",
  ...Object.values(DOUBLE_COUNTERS),
  "int64_beyond_safe_integer",
  "decimal128",
  "decimal128_nan",
  "decimal128_infinity",
  "decimal128_negative_zero",
  "numeric_type_split",
  "date_outside_js_range",
  "date_outside_pg_range",
  "binary_non_generic_subtype",
  "binary_uuid_bad_length",
  "regex_unknown_flag",
  "regex_flags_unordered",
  "uncommon_types",
  "tx_hash_non_ascii",
  "tx_hash_not_ascii_hex",
];

const LEVEL_COUNTERS = [
  "level_case_collisions",
  "level_suffix_collisions",
  "level_truncation_collisions",
  "level_names_unchecked",
];

const INTEGER_LIKE = /^-?[0-9]+$/;
const TX_HASH_NAMES = new Set(["tx_hash", "txHash"]);
/**
 * Plan §4: the census asserts ASCII hex for tx_hash, /^(0x)?[0-9A-Fa-f]*$/,
 * checked on the bytes of [start, end) without decoding them.
 */
function isAsciiHex(bytes, start, end) {
  let i = start;
  if (end - start >= 2 && bytes[i] === 0x30 && bytes[i + 1] === 0x78) i += 2;
  for (; i < end; i += 1) {
    const c = bytes[i];
    const hex = (c >= 0x30 && c <= 0x39) || (c >= 0x41 && c <= 0x46) || (c >= 0x61 && c <= 0x66);
    if (!hex) return false;
  }
  return true;
}

function bump(map, key, n = 1) {
  map.set(key, (map.get(key) ?? 0) + n);
}

function blank(path) {
  return {
    path,
    counters: new Map(),
    binary: new Map(),
    regex: new Map(),
    numeric: new Map(),
    names: new Set(),
    namesOverflow: false,
  };
}

/** Adds a stored name for the level checks, up to LEVEL_NAME_CAP. In-process only. */
function addName(holder, name) {
  if (holder.namesOverflow || holder.names.has(name)) return;
  if (holder.names.size >= LEVEL_NAME_CAP) {
    holder.namesOverflow = true;
    holder.names.clear();
    return;
  }
  holder.names.add(name);
}

/** The names of a group beyond its first: every group of more than one counts. */
function surplus(groups) {
  let n = 0;
  for (const size of groups.values()) if (size > 1) n += size - 1;
  return n;
}

/** The level counters for one set of stored names (none of them reported). */
function levelCounters(names) {
  const lower = new Map();
  const truncated = new Map();
  let suffix = 0;
  for (const name of names) {
    bump(lower, name.toLowerCase());
    bump(truncated, truncatedIdentifier(name));
    if (hasGeneratedSibling(name, names)) suffix += 1;
  }
  const counters = {};
  const cases = surplus(lower);
  if (cases > 0) counters.level_case_collisions = cases;
  if (suffix > 0) counters.level_suffix_collisions = suffix;
  const truncations = surplus(truncated);
  if (truncations > 0) counters.level_truncation_collisions = truncations;
  return counters;
}

function checkText(acc, bytes, start, end, nul) {
  if (nul && hasNulByte(bytes, start, end)) bump(acc.counters, "string_nul");
  if (!isValidUtf8(bytes, start, end)) bump(acc.counters, "string_invalid_utf8");
}

function checkName(acc, el) {
  if (el.inArray) {
    if (el.indexMismatch) bump(acc.counters, "array_index_mismatch");
    return;
  }
  const name = el.name;
  if (name === null) {
    bump(acc.counters, "key_invalid_utf8");
  } else {
    if (name === "") bump(acc.counters, "key_empty");
    if (name.includes(".")) bump(acc.counters, "key_dotted");
    if (name.startsWith("$")) bump(acc.counters, "key_dollar_prefixed");
    if (EJSON_WRAPPERS.has(name)) bump(acc.counters, "key_ejson_wrapper");
    if (INTEGER_LIKE.test(name)) bump(acc.counters, "key_integer_like");
    if (!isAsciiRange(el.bytes, el.nameStart, el.nameEnd)) bump(acc.counters, "key_non_ascii");
    const reserved =
      (el.depth === 1 &&
        (TOP_LEVEL_RESERVED.has(name) ||
          TOP_LEVEL_RESERVED_PREFIXES.some((prefix) => name.startsWith(prefix)))) ||
      (el.parentIsArrayItem && CHILD_RESERVED.has(name));
    if (reserved || el.suffixCollision) bump(acc.counters, "key_reserved_collision");
  }
  if (el.nameEnd - el.nameStart > MAX_IDENTIFIER_BYTES) bump(acc.counters, "key_too_long");
  if (el.duplicate) bump(acc.counters, "key_duplicate");
  if (el.caseCollision) bump(acc.counters, "key_case_collision");
}

function checkValue(acc, el) {
  const { bytes } = el;
  switch (el.type) {
    case BSON_TYPE.string:
    case BSON_TYPE.symbol:
    case BSON_TYPE.javascript: {
      const { start, end } = stringContentOf(el);
      checkText(acc, bytes, start, end, true);
      if (el.type === BSON_TYPE.string && el.name !== null && TX_HASH_NAMES.has(el.name)) {
        if (!isAsciiRange(bytes, start, end)) bump(acc.counters, "tx_hash_non_ascii");
        if (!isAsciiHex(bytes, start, end)) bump(acc.counters, "tx_hash_not_ascii_hex");
      }
      break;
    }
    case BSON_TYPE.javascriptWithScope: {
      const { start, end } = codeWithScopeCodeOf(el);
      checkText(acc, bytes, start, end, true);
      break;
    }
    case BSON_TYPE.dbPointer: {
      const { start, end } = dbPointerNamespaceOf(el);
      checkText(acc, bytes, start, end, true);
      break;
    }
    case BSON_TYPE.regex: {
      const { pattern, flags } = regexOf(el);
      checkText(acc, bytes, pattern.start, pattern.end, false);
      checkText(acc, bytes, flags.start, flags.end, false);
      let previous = -1;
      let unknown = false;
      let unordered = false;
      for (let i = flags.start; i < flags.end; i += 1) {
        const rank = REGEX_FLAGS.indexOf(String.fromCharCode(bytes[i]));
        if (rank === -1) {
          unknown = true;
          continue;
        }
        bump(acc.regex, `flag_${REGEX_FLAGS[rank]}`);
        if (rank <= previous) unordered = true;
        previous = rank;
      }
      if (unknown) bump(acc.counters, "regex_unknown_flag");
      if (unordered) bump(acc.counters, "regex_flags_unordered");
      break;
    }
    case BSON_TYPE.double: {
      const counter = DOUBLE_COUNTERS[classifyF64(doubleBitsOf(el)).kind];
      if (counter !== undefined) bump(acc.counters, counter);
      break;
    }
    case BSON_TYPE.long: {
      const value = int64Of(el);
      if (value > SAFE_INTEGER || value < -SAFE_INTEGER) {
        bump(acc.counters, "int64_beyond_safe_integer");
      }
      break;
    }
    case BSON_TYPE.decimal: {
      bump(acc.counters, "decimal128");
      const decimal = decimal128Of(el);
      if (decimal.kind === "nan") bump(acc.counters, "decimal128_nan");
      else if (decimal.kind === "infinity") bump(acc.counters, "decimal128_infinity");
      else if (decimal.zero && decimal.negative) bump(acc.counters, "decimal128_negative_zero");
      break;
    }
    case BSON_TYPE.date: {
      const millis = dateMillisOf(el);
      if (millis > JS_DATE_LIMIT || millis < -JS_DATE_LIMIT) {
        bump(acc.counters, "date_outside_js_range");
      }
      if (millis < PG_MIN_MILLIS || millis >= PG_END_MILLIS) {
        bump(acc.counters, "date_outside_pg_range");
      }
      break;
    }
    case BSON_TYPE.binData: {
      const { length, subtype } = binaryOf(el);
      bump(acc.binary, subtypeLabel(subtype));
      if (subtype !== 0) bump(acc.counters, "binary_non_generic_subtype");
      if ((subtype === 3 || subtype === 4) && length !== 16) {
        bump(acc.counters, "binary_uuid_bad_length");
      }
      break;
    }
    default:
      break;
  }
  if (UNCOMMON_TYPES.has(el.type)) bump(acc.counters, "uncommon_types");
  if (NUMERIC_TYPES.has(el.type)) bump(acc.numeric, el.typeName);
}

const sortedCounts = (map) => Object.fromEntries([...map.entries()].sort());

function addAll(into, from) {
  for (const [key, n] of Object.entries(from)) into[key] = (into[key] ?? 0) + n;
}

export const edgeCensusScan = Object.freeze({
  id: "edges",
  vocabulary: Object.freeze([
    ...COUNTERS,
    ...LEVEL_COUNTERS,
    "levels",
    "documents_over_8mb",
    "documents_over_16mb",
    "oversized_document_ids",
    "binary_subtypes",
    ...BINARY_SUBTYPES,
    "user_defined",
    "reserved",
    "regex_flags",
    ...REGEX_FLAGS.map((flag) => `flag_${flag}`),
    "numeric_types",
  ]),

  create(ctx) {
    const spaces = new Map();
    const space = (ns) => {
      let s = spaces.get(ns);
      if (s === undefined) {
        s = { documents: 0, maxBytes: 0, over8: 0, over16: 0, oversizedIds: [], paths: new Map() };
        spaces.set(ns, s);
      }
      return s;
    };

    return {
      visit(ns, el, path) {
        const s = space(ns);
        let acc = s.paths.get(el.pointer);
        if (acc === undefined) {
          acc = blank(path);
          s.paths.set(el.pointer, acc);
        }
        checkName(acc, el);
        checkValue(acc, el);
        // Names for the level checks: a field of an object, readable, not a
        // map key and not a value spelled as a key. A literal segment is its
        // name, which is never value-like, so only tokens need the check.
        const segment = path[path.length - 1];
        if (
          !el.inArray &&
          el.name !== null &&
          segment !== MAP_SEGMENT &&
          (segment === el.name || !isValueLikeName(el.name))
        ) {
          addName(acc, el.name);
        }
      },

      document(ns, _raw, info) {
        const s = space(ns);
        s.documents += 1;
        if (info.bytes > s.maxBytes) s.maxBytes = info.bytes;
        if (info.bytes > LIMIT_BYTES) s.over16 += 1;
        if (info.bytes > ALERT_BYTES) {
          s.over8 += 1;
          if (info.id !== null && s.oversizedIds.length < OVERSIZED_ID_CAP) {
            s.oversizedIds.push(ctx.hmac(idCanonical(info.id)));
          }
        }
      },

      finish() {
        const totals = {};
        const namespaces = [];
        for (const ns of [...spaces.keys()].sort()) {
          const s = spaces.get(ns);
          const merged = new Map();
          const levels = new Map();
          for (const acc of s.paths.values()) {
            const path = ctx.finalPath(ns, acc.path);
            const pointer = pointerOf(path);
            let into = merged.get(pointer);
            if (into === undefined) {
              into = blank(path);
              merged.set(pointer, into);
            }
            for (const field of ["counters", "binary", "regex", "numeric"]) {
              for (const [key, n] of acc[field]) bump(into[field], key, n);
            }
            // A child folded into <map> at finish is a map key, not a column.
            if (path[path.length - 1] === MAP_SEGMENT) continue;
            if (acc.names.size === 0 && !acc.namesOverflow) continue;
            const parent = path.slice(0, -1);
            const parentPointer = pointerOf(parent);
            let level = levels.get(parentPointer);
            if (level === undefined) {
              level = { path: parent, names: new Set(), namesOverflow: false };
              levels.set(parentPointer, level);
            }
            if (acc.namesOverflow) {
              level.namesOverflow = true;
              level.names.clear();
            }
            for (const name of acc.names) addName(level, name);
          }
          const levelEntries = [];
          for (const pointer of [...levels.keys()].sort()) {
            const level = levels.get(pointer);
            const found = level.namesOverflow
              ? { level_names_unchecked: 1 }
              : levelCounters(level.names);
            if (Object.keys(found).length > 0) {
              levelEntries.push({ path: [...level.path], counters: found });
            }
          }
          const counters = {};
          const paths = [];
          for (const pointer of [...merged.keys()].sort()) {
            const m = merged.get(pointer);
            if (m.numeric.size > 1) {
              const values = [...m.numeric.values()].reduce((a, b) => a + b, 0);
              bump(m.counters, "numeric_type_split", values);
            }
            const entry = { path: [...m.path], counters: sortedCounts(m.counters) };
            if (m.binary.size > 0) entry.binary_subtypes = sortedCounts(m.binary);
            if (m.regex.size > 0) entry.regex_flags = sortedCounts(m.regex);
            if (m.numeric.size > 1) entry.numeric_types = sortedCounts(m.numeric);
            const listed =
              m.counters.size > 0 || m.binary.size > 0 || m.regex.size > 0;
            if (listed) {
              paths.push(entry);
              addAll(counters, entry.counters);
            }
          }
          for (const level of levelEntries) addAll(counters, level.counters);
          if (s.over8 > 0) counters.documents_over_8mb = s.over8;
          if (s.over16 > 0) counters.documents_over_16mb = s.over16;
          addAll(totals, counters);
          namespaces.push({
            ns,
            documents: s.documents,
            max_document_bytes: s.maxBytes,
            documents_over_8mb: s.over8,
            documents_over_16mb: s.over16,
            oversized_document_ids: s.oversizedIds,
            counters: Object.fromEntries(Object.entries(counters).sort()),
            paths,
            levels: levelEntries,
          });
        }
        return { namespaces, totals: Object.fromEntries(Object.entries(totals).sort()) };
      },
    };
  },
});
