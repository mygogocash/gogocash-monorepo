// The (type_class, canonical_value) unique key (#3026, plan §4 index rules):
// one text per key field, `<class>:<canonical>`, for a unique over a Mixed or
// multi-typed path and for a multi-typed _id. Postgres compares a typed column
// within its own type, while Mongo compares a key by BSON class and value, so
// such a unique is an expression index on these functions instead of on the
// columns. No column is added: the key is read from the cells the D2 codec
// already writes, so nothing changes for the codec, the loader or the reverse
// mirror.
//
// The semantics are the #3029 census evaluator's (scripts/migration/lib/
// uniqueness.mjs keyOf), so the census and Postgres agree on which documents
// collide:
// - Int32, Int64, Double and Decimal128 are one class, "number", keyed by the
//   shortest round-trip decimal as `<m>e<e>` (5 = 5.0 = 5n, -0 = 0, NaN =
//   NaN). A Double in canonical EJSON is spelled exactly (2^60 is
//   "1152921504606846976.0"), so it is re-read through float8, whose output
//   with extra_float_digits 1 is the shortest round-trip text, before it is
//   keyed.
// - A string or symbol keys by its exact text, or ASCII-lowercased under a
//   strength-2 collation (`folded`), as lower() does under "C" and the census
//   does for strength 1 or 2 (the emitter defers strength 1).
// - null and undefined key as null, and so does a missing field (a sparse or
//   partial index leaves it out first, through its own predicate).
// - Every other type keys by its own class and exact value, so an ObjectId
//   never equals its hex string: its hex, a date's milliseconds, a boolean's
//   text, or the canonical EJSON text, which is one-to-one with the bytes.
// - An empty array is its own key, as in the census.
// - A nested key (`a.b`) under a subdocument or Mixed field is read from the
//   field's <f>_ejson as the census resolves a dotted path: a subdocument is
//   entered by name, and a scalar, null or missing step keys as null.
//
// What the cells cannot answer fails closed with its own SQLSTATE, never a
// guess: a value held in bytes or in the row's extras (a __t tag with a NULL
// value, or a Mixed <f>_state of 'value' with a NULL <f>_ejson), a non-empty
// array or an array on a nested key's path (Mongo keys each element), cells
// that disagree on presence, and a type the key does not know. The messages
// carry the code and never a value.
//
// Every function is IMMUTABLE, pins search_path to pg_catalog like every
// generated function, and is created with CREATE OR REPLACE in the schema of
// the tables it keys, once per schema, before the key indexes that call it.

import { quoteIdent } from "./identifiers.ts";

const MONGO_KEY_FUNCTION = "mongo_key";

/** Reason codes and the SQLSTATE each one raises. */
export const MONGO_KEY_ERRORS = {
  /** The value sits in a fidelity column or the row's extras, not in a keyable cell. */
  "mongo-key-bytes": "MK001",
  /** A non-empty array, or an array on a nested key's path: Mongo keys each element, which one btree key cannot. */
  "mongo-key-multikey": "MK002",
  /** Cells that disagree on presence (a value without a tag, EJSON beside a missing state). */
  "mongo-key-presence": "MK003",
  /** A type tag or EJSON shape the key does not know. */
  "mongo-key-type": "MK004",
} as const;
type KeyError = keyof typeof MONGO_KEY_ERRORS;

/**
 * The overloads, by the cells they read:
 * - text: a __t tag and its text value (a text-tagged column, a tagged money
 *   string's <f>_text, the (id__t, id) key); every other overload calls it;
 * - numeric: a __t tag and its numeric value (a numeric-tagged column);
 * - ejson: a Mixed field's <f>_ejson and its <f>_state;
 * - path: a subdocument or Mixed field's <f>_ejson and <f>_state, and the
 *   dotted path below it (a nested key); it calls the ejson overload.
 */
export type KeyOverload = "text" | "numeric" | "ejson" | "path";
/** The overloads in creation order: each one only calls overloads before it. */
export const KEY_OVERLOADS: readonly KeyOverload[] = [
  "text",
  "numeric",
  "ejson",
  "path",
];

const raise = (code: KeyError, detail: string) =>
  `RAISE EXCEPTION USING ERRCODE = '${MONGO_KEY_ERRORS[code]}', MESSAGE = '[${code}] ${detail}';`;

/** A dollar-quote tag that cannot occur in the body it wraps. */
function dollarQuote(body: string): string {
  let tag = "$fn$";
  while (body.includes(tag)) tag = `${tag.slice(0, -1)}_$`;
  return `${tag}\n${body}\n${tag}`;
}

const PINNED = "SET search_path = pg_catalog, pg_temp";

/** BSON type numbers keyed by their own class and exact value, as the census names them. */
const OTHER_CLASSES: readonly (readonly [number, string])[] = [
  [3, "object"],
  [4, "array"],
  [5, "binData"],
  [7, "objectId"],
  [8, "bool"],
  [9, "date"],
  [11, "regex"],
  [12, "dbPointer"],
  [13, "javascript"],
  [15, "javascriptWithScope"],
  [17, "timestamp"],
  [127, "maxKey"],
  [255, "minKey"],
];

/** The key function of one schema, qualified: what an index expression calls. */
const keyFunction = (schema: string) =>
  `${quoteIdent(schema)}.${quoteIdent(MONGO_KEY_FUNCTION)}`;

function textOverload(schema: string): string {
  const body = [
    "DECLARE",
    "  n numeric;",
    "  digits text;",
    "  zeros integer;",
    "  class text;",
    "BEGIN",
    "  -- Missing (no tag), an explicit null (10) or undefined (6): Mongo keys all as null.",
    "  IF tag IS NULL OR tag IN (6, 10) THEN",
    "    IF tag IS NULL AND value IS NOT NULL THEN",
    `      ${raise("mongo-key-presence", "a value without a type tag cannot be keyed")}`,
    "    END IF;",
    "    RETURN 'null:';",
    "  END IF;",
    "  IF value IS NULL THEN",
    `    ${raise("mongo-key-bytes", "the value is held in a fidelity column, so it cannot be keyed")}`,
    "  END IF;",
    "  IF tag IN (1, 16, 18, 19) THEN",
    "    IF value = 'NaN' THEN RETURN 'number:nan'; END IF;",
    "    IF value = 'Infinity' THEN RETURN 'number:inf'; END IF;",
    "    IF value = '-Infinity' THEN RETURN 'number:-inf'; END IF;",
    "    n := trim_scale(value::numeric);",
    "    IF n = 0 THEN RETURN 'number:0e0'; END IF;",
    "    -- <m>e<e>: the significant digits without leading or trailing zeros.",
    "    digits := ltrim(replace(abs(n)::text, '.', ''), '0');",
    "    zeros := length(digits) - length(rtrim(digits, '0'));",
    "    RETURN 'number:' || CASE WHEN n < 0 THEN '-' ELSE '' END || rtrim(digits, '0') || 'e' || (zeros - scale(n))::text;",
    "  END IF;",
    "  IF tag IN (2, 14) THEN",
    "    RETURN 'string:' || CASE WHEN folded THEN lower(value COLLATE \"C\") ELSE value END;",
    "  END IF;",
    `  class := CASE tag ${OTHER_CLASSES.map(([type, name]) => `WHEN ${type} THEN '${name}'`).join(" ")} END;`,
    "  IF class IS NULL THEN",
    `    ${raise("mongo-key-type", "an unknown type tag cannot be keyed")}`,
    "  END IF;",
    "  RETURN class || ':' || value;",
    "END;",
  ].join("\n");
  return `CREATE OR REPLACE FUNCTION ${keyFunction(schema)}(tag smallint, value text, folded boolean) RETURNS text LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE ${PINNED} AS ${dollarQuote(body)};`;
}

function numericOverload(schema: string): string {
  const body = [
    "BEGIN",
    `  RETURN ${keyFunction(schema)}(tag, value::text, folded);`,
    "END;",
  ].join("\n");
  return `CREATE OR REPLACE FUNCTION ${keyFunction(schema)}(tag smallint, value numeric, folded boolean) RETURNS text LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE ${PINNED} AS ${dollarQuote(body)};`;
}

/** Canonical EJSON wrappers keyed by their exact text, by the type number they spell. */
const TEXT_WRAPPERS: readonly (readonly [string, number])[] = [
  ["$binary", 5],
  ["$regularExpression", 11],
  ["$dbPointer", 12],
  ["$timestamp", 17],
  ["$maxKey", 127],
  ["$minKey", 255],
];

function ejsonOverload(schema: string): string {
  const key = (tag: number, value: string) =>
    `${keyFunction(schema)}(${tag}::smallint, ${value}, folded)`;
  const body = [
    "DECLARE",
    "  v jsonb;",
    "  d text;",
    "BEGIN",
    "  IF ejson IS NULL THEN",
    "    IF state IS NULL OR state IN ('missing', 'null') THEN RETURN 'null:'; END IF;",
    `    ${raise("mongo-key-bytes", "the value is held in a fidelity column, so it cannot be keyed")}`,
    "  END IF;",
    "  IF state IS NULL OR state NOT IN ('empty', 'value') THEN",
    `    ${raise("mongo-key-presence", "a value beside a missing or null state cannot be keyed")}`,
    "  END IF;",
    "  v := ejson::jsonb;",
    "  CASE jsonb_typeof(v)",
    `    WHEN 'string' THEN RETURN ${key(2, "v #>> '{}'")};`,
    `    WHEN 'boolean' THEN RETURN ${key(8, "v #>> '{}'")};`,
    "    WHEN 'null' THEN RETURN 'null:';",
    "    WHEN 'array' THEN",
    "      IF jsonb_array_length(v) = 0 THEN RETURN 'empty_array:'; END IF;",
    `      ${raise("mongo-key-multikey", "a non-empty array is keyed per element in Mongo, so it cannot be keyed")}`,
    "    WHEN 'object' THEN NULL;",
    "    ELSE",
    `      ${raise("mongo-key-type", "a value that is not canonical EJSON cannot be keyed")}`,
    "  END CASE;",
    "  -- Canonical EJSON gives a $-prefixed name only to a type wrapper: any other",
    "  -- such name sends the value to bytes.",
    `  IF v ? '$oid' THEN RETURN ${key(7, "v ->> '$oid'")}; END IF;`,
    `  IF v ? '$numberInt' THEN RETURN ${key(16, "v ->> '$numberInt'")}; END IF;`,
    `  IF v ? '$numberLong' THEN RETURN ${key(18, "v ->> '$numberLong'")}; END IF;`,
    `  IF v ? '$numberDecimal' THEN RETURN ${key(19, "v ->> '$numberDecimal'")}; END IF;`,
    "  IF v ? '$numberDouble' THEN",
    "    d := v ->> '$numberDouble';",
    "    -- The exact spelling of a Double, re-read as its shortest round-trip text.",
    "    IF d NOT IN ('NaN', 'Infinity', '-Infinity') THEN d := (d::float8)::text; END IF;",
    `    RETURN ${key(1, "d")};`,
    "  END IF;",
    `  IF v ? '$symbol' THEN RETURN ${key(14, "v ->> '$symbol'")}; END IF;`,
    `  IF v ? '$date' THEN RETURN ${key(9, "v #>> '{$date,$numberLong}'")}; END IF;`,
    "  IF v ? '$undefined' THEN RETURN 'null:'; END IF;",
    "  IF v ? '$code' THEN",
    `    IF v ? '$scope' THEN RETURN ${key(15, "ejson::text")}; END IF;`,
    `    RETURN ${key(13, "ejson::text")};`,
    "  END IF;",
    ...TEXT_WRAPPERS.map(
      ([name, tag]) =>
        `  IF v ? '${name}' THEN RETURN ${key(tag, "ejson::text")}; END IF;`,
    ),
    "  -- A plain subdocument: its exact text, one-to-one with its bytes.",
    `  RETURN ${key(3, "ejson::text")};`,
    "END;",
  ].join("\n");
  return `CREATE OR REPLACE FUNCTION ${keyFunction(schema)}(ejson json, state text, folded boolean) RETURNS text LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE ${PINNED} SET extra_float_digits = 1 AS ${dollarQuote(body)};`;
}

/**
 * A nested key: the census's dotted path (uniqueness.mjs resolvePath) walked
 * through <f>_ejson, then keyed by the ejson overload. Canonical EJSON gives a
 * $-prefixed name only to a type wrapper and an index path has no $-prefixed
 * part, so a wrapper on the way is a scalar there too.
 */
function pathOverload(schema: string): string {
  const body = [
    "DECLARE",
    "  v json;",
    "  part text;",
    "BEGIN",
    "  IF ejson IS NULL THEN",
    "    IF state IS NULL OR state IN ('missing', 'null') THEN RETURN 'null:'; END IF;",
    `    ${raise("mongo-key-bytes", "the value is held in a fidelity column, so it cannot be keyed")}`,
    "  END IF;",
    "  IF state IS NULL OR state NOT IN ('empty', 'value') THEN",
    `    ${raise("mongo-key-presence", "a value beside a missing or null state cannot be keyed")}`,
    "  END IF;",
    "  v := ejson;",
    "  FOREACH part IN ARRAY string_to_array(nested, '.') LOOP",
    "    CASE json_typeof(v)",
    "      WHEN 'object' THEN v := v -> part;",
    "      WHEN 'array' THEN",
    `        ${raise("mongo-key-multikey", "an array on the path of a nested key is keyed per element in Mongo, so it cannot be keyed")}`,
    "      ELSE",
    "        -- A scalar or null on the way: Mongo finds no such field.",
    "        RETURN 'null:';",
    "    END CASE;",
    "    IF v IS NULL THEN RETURN 'null:'; END IF;",
    "  END LOOP;",
    `  RETURN ${keyFunction(schema)}(v, 'value', folded);`,
    "END;",
  ].join("\n");
  return `CREATE OR REPLACE FUNCTION ${keyFunction(schema)}(ejson json, state text, nested text, folded boolean) RETURNS text LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE ${PINNED} AS ${dollarQuote(body)};`;
}

const OVERLOADS: Readonly<Record<KeyOverload, (schema: string) => string>> = {
  text: textOverload,
  numeric: numericOverload,
  ejson: ejsonOverload,
  path: pathOverload,
};

/**
 * The CREATE OR REPLACE FUNCTION statements for `needed` in `schema`, each
 * after the overloads it calls (text always, ejson for path); all four by
 * default.
 */
export function keyFunctions(
  schema: string,
  needed: Iterable<KeyOverload> = KEY_OVERLOADS,
): string[] {
  const wanted = new Set(needed);
  if (wanted.size === 0) return [];
  if (wanted.has("path")) wanted.add("ejson");
  return KEY_OVERLOADS.filter(
    (overload) => overload === "text" || wanted.has(overload),
  ).map((overload) => OVERLOADS[overload](schema));
}

/**
 * One key field: the overload and its two argument columns, quoted as needed,
 * and for the path overload the dotted path below the field.
 */
export interface KeyArguments {
  readonly overload: KeyOverload;
  readonly args: readonly [string, string];
  readonly path?: string;
}

/** The index expression of one key field. */
export function keyExpression(
  schema: string,
  key: KeyArguments,
  folded: boolean,
): string {
  const path =
    key.path === undefined ? "" : `, '${key.path.replaceAll("'", "''")}'`;
  return `${keyFunction(schema)}(${key.args[0]}, ${key.args[1]}${path}, ${folded})`;
}
