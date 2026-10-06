// The edge-disposition table (#3029, plan §3 scan 3 and the D0 exit).
//
// Plan §3: every nonzero BSON edge counter needs a disposition: block,
// type-tag or fidelity column. This table gives one to every counter kind
// lib/edge-census.mjs can report, derived from what D1 (packages/db
// ddl/emit.ts, identifiers.ts) and D2 (packages/data-model transform/codec.ts
// and fidelity.ts) already do with such a value. scripts/migration/d0-exit.mjs
// reads it; a counter kind with no entry fails closed there.
//
// Dispositions:
//   fidelity   the codec carries the value losslessly: in its typed column
//              when the column reproduces it byte for byte (each typed cell
//              is decoded back and compared), otherwise in a fidelity cell
//   type-tag   the path's `<f>__t` tag column carries the BSON type beside
//              the value, so a type split survives
//   block      D0 must act before the exit: a rename or a constraint design
//              the codec does not provide
//   unknown    not derived yet; listed by d0-exit and blocks the exit until
//              someone decides it here
//
// Columns are where the D2 codec puts such a value (packages/data-model
// transform/model.ts names them; packages/db ddl/emit.ts emits them):
//   <f>            the path's typed column, when it reproduces the value
//   <f>__t         the type tag of a multi-typed path
//   <f>_neg_zero   the Double -0 flag beside a numeric or text column
//   <f>__subtype   the binary subtype beside a bytea column
//   _extra_ejson   canonical EJSON v2 text of an element no column carries
//   _extra_bson    the verbatim-bytes envelope, for what text cannot carry
// The D2 cross-check in test/d0-exit.test.mjs runs one document per
// non-blocking kind through toPg and checks it lands in a listed column and
// round-trips byte for byte.
//
// `pending` names a founder decision (plan §16) that may change the column,
// without blocking the D0 exit: decision 12 chooses `<f>_neg_zero` or a
// finance waiver per money field, before D4.

export const DISPOSITIONS = Object.freeze(["fidelity", "type-tag", "block", "unknown"]);

export const CODEC_COLUMNS = Object.freeze([
  "<f>",
  "<f>__t",
  "<f>_neg_zero",
  "<f>__subtype",
  "_extra_ejson",
  "_extra_bson",
]);

export const PENDING_DECISIONS = Object.freeze(["decision-12"]);

const entry = (disposition, columns, basis, pending = null) =>
  Object.freeze({ disposition, columns: Object.freeze(columns), pending, basis });

const BYTES_NAME =
  "fidelity.ts: a name that is duplicate, integer-like, $-prefixed, dotted or invalid UTF-8 goes to bytes";
const EXTRA_NAME = "codec.ts: an undeclared name is an extra, kept as canonical EJSON text";
const SELF_VERIFY =
  "codec.ts: each typed cell is decoded back and compared; any difference moves the element to fidelity";
const RENAME = "block until a rename is designed: the stored name collides with a column D1 generates";

/** One entry per counter kind of lib/edge-census.mjs. */
export const EDGE_DISPOSITIONS = Object.freeze({
  // Names. Declared names come from code; the edge cases are stored names.
  key_dotted: entry("fidelity", ["_extra_bson"], BYTES_NAME),
  key_dollar_prefixed: entry("fidelity", ["_extra_bson"], BYTES_NAME),
  key_ejson_wrapper: entry("fidelity", ["_extra_bson"], `${BYTES_NAME}; every wrapper name is $-prefixed`),
  key_integer_like: entry("fidelity", ["_extra_bson"], `${BYTES_NAME}; JS objects reorder integer-like keys`),
  key_empty: entry("fidelity", ["_extra_ejson"], EXTRA_NAME),
  key_non_ascii: entry("fidelity", ["_extra_ejson"], EXTRA_NAME),
  key_invalid_utf8: entry("fidelity", ["_extra_bson"], BYTES_NAME),
  key_too_long: entry(
    "fidelity",
    ["_extra_ejson"],
    `${EXTRA_NAME}; a declared name over 63 bytes gets a hashed column name (identifiers.ts pgName)`,
  ),
  key_duplicate: entry("fidelity", ["_extra_bson"], BYTES_NAME),
  key_case_collision: entry(
    "fidelity",
    ["_extra_ejson"],
    `${EXTRA_NAME}; declared names that differ only in case get __2 suffixes (identifiers.ts nameAllocator)`,
  ),
  key_reserved_collision: entry("block", [], RENAME),
  // Levels: names across documents under one parent path, as one column set.
  level_case_collisions: entry("block", [], RENAME),
  level_suffix_collisions: entry("block", [], RENAME),
  level_truncation_collisions: entry("block", [], RENAME),
  level_names_unchecked: entry(
    "unknown",
    [],
    "the level held too many names to check for collisions: decide per path whether it is a map (a fidelity cell) or columns",
  ),
  // Arrays and strings.
  array_index_mismatch: entry(
    "fidelity",
    ["_extra_bson"],
    "fidelity.ts: array item names other than 0..n-1 in order go to bytes",
  ),
  string_nul: entry(
    "fidelity",
    ["_extra_bson"],
    "fidelity.ts: jsonb and PG text refuse U+0000, so the element goes to bytes",
  ),
  string_invalid_utf8: entry(
    "fidelity",
    ["_extra_bson"],
    "fidelity.ts: invalid UTF-8 has no text form, so the element goes to bytes",
  ),
  // Numbers.
  double_negative_zero: entry(
    "fidelity",
    ["<f>_neg_zero", "<f>", "_extra_ejson"],
    "emit.ts and codec.ts: a numeric or text column stores -0 as '0' plus <f>_neg_zero; float8 keeps -0; an extra keeps it as EJSON",
    "decision-12",
  ),
  double_nan: entry(
    "fidelity",
    ["<f>", "_extra_ejson", "_extra_bson"],
    `${SELF_VERIFY}; a NaN payload other than the canonical one goes to bytes`,
  ),
  double_positive_infinity: entry("fidelity", ["<f>", "_extra_ejson"], SELF_VERIFY),
  double_negative_infinity: entry("fidelity", ["<f>", "_extra_ejson"], SELF_VERIFY),
  int64_beyond_safe_integer: entry(
    "fidelity",
    ["<f>", "_extra_ejson"],
    `${SELF_VERIFY}; bigint and $numberLong hold every int64, and no value passes through a JS number`,
  ),
  decimal128: entry(
    "fidelity",
    ["<f>", "_extra_ejson", "_extra_bson"],
    `${SELF_VERIFY}; a non-canonical encoding goes to bytes`,
  ),
  decimal128_nan: entry("fidelity", ["<f>", "_extra_ejson"], `${SELF_VERIFY}; PG numeric holds NaN`),
  decimal128_infinity: entry("fidelity", ["<f>", "_extra_ejson"], `${SELF_VERIFY}; PG numeric holds Infinity`),
  decimal128_negative_zero: entry(
    "fidelity",
    ["_extra_ejson", "_extra_bson"],
    "emit.ts: PG numeric has no -0, so the codec keeps a Decimal128 -0 out of the column",
  ),
  numeric_type_split: entry(
    "type-tag",
    ["<f>__t", "_extra_ejson"],
    "codec.ts: a multi-typed path's <f>__t keeps Int32, Int64, Double and Decimal128 apart; a value of another type than a single-typed column's moves to fidelity",
  ),
  // Dates.
  date_outside_js_range: entry(
    "fidelity",
    ["<f>", "_extra_bson"],
    "time.ts: a date inside the timestamptz range is read through a Long, so it keeps its exact value; EJSON text cannot, so an extra goes to bytes",
  ),
  date_outside_pg_range: entry(
    "fidelity",
    ["_extra_bson", "<f>__t"],
    "codec.ts: timestamptz cannot hold it, so a date column moves it to bytes; a tagged path keeps it as <f>__t plus its text",
  ),
  // Binary, regex and the uncommon types.
  binary_non_generic_subtype: entry(
    "fidelity",
    ["<f>__subtype", "_extra_ejson"],
    "emit.ts: a bytea column carries <f>__subtype; an extra keeps the subtype in EJSON",
  ),
  binary_uuid_bad_length: entry(
    "fidelity",
    ["<f>__subtype", "_extra_bson"],
    "codec.ts: a bytea column keeps any length with its subtype; fidelity.ts sends a malformed UUID extra to bytes",
  ),
  regex_unknown_flag: entry(
    "fidelity",
    ["_extra_bson"],
    "fidelity.ts: unknown regex flags do not survive EJSON text, so the element goes to bytes",
  ),
  regex_flags_unordered: entry(
    "fidelity",
    ["_extra_bson"],
    "fidelity.ts: unsorted regex flags do not survive EJSON text, so the element goes to bytes",
  ),
  uncommon_types: entry(
    "fidelity",
    ["<f>", "_extra_ejson", "_extra_bson"],
    `${SELF_VERIFY}; undefined and DBPointer have no exact EJSON form, so they go to bytes`,
  ),
  // tx_hash: plan §4 lets lower(tx_hash) stand in for the case-insensitive
  // collation only after the census asserts ASCII hex.
  tx_hash_non_ascii: entry(
    "block",
    [],
    "plan §4: lower() equals ICU strength 2 only for ASCII, so the ci unique on tx_hash needs a decision",
  ),
  tx_hash_not_ascii_hex: entry(
    "block",
    [],
    "plan §4: the census asserts ASCII hex before lower(tx_hash) stands in for the collation",
  ),
  // Document size.
  documents_over_8mb: entry(
    "unknown",
    [],
    "plan §3 alert line: review each oversized document before D1 sizes its rows",
  ),
  documents_over_16mb: entry(
    "block",
    [],
    "above MongoDB's own 16 MiB limit: the document cannot be restored or replayed as stored",
  ),
});

/** The table's entry for a counter kind, or null when it has none. */
export function dispositionOf(kind, table = EDGE_DISPOSITIONS) {
  return Object.prototype.hasOwnProperty.call(table, kind) ? table[kind] : null;
}
