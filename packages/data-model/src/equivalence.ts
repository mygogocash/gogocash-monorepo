// Equivalence relation v1 over raw BSON (ADR-0001, plan section 0.1).
//
// Both documents stay bytes from start to finish: they are walked in stored
// order with ./bson-walk and compared element by element, so no parser can
// fold Int32 into Double, re-sort keys, drop a duplicate name or replace an
// invalid UTF-8 byte before the comparison sees it. A diff names a path, a kind
// and two BSON type names. It never carries a value, and names that look like
// values are replaced by their position.
//
// Relation-affecting: any change to this file, to ./bson-walk or to the bson
// pin re-runs the full-snapshot D2 (plan section 0.1).

import {
  BSON_TYPE,
  BsonWalkError,
  validateDocument,
  walkDocument,
  type BsonElement,
} from "./bson-walk.ts";

export const RELATION_V1 = "v1" as const;

export interface EquivalenceOptionsV1 {
  /**
   * R3: paths where Int32, Int64 and Double compare by exact value rather
   * than by type. Grammar: `name(.name)*`, with `[]` after a name for "every
   * element of this array", e.g. `balance[].amount`. Default: none.
   */
  readonly numericNormalizedPaths?: readonly string[];
  /** Paths where a Double -0 equals +0 (a finance waiver). Default: none. */
  readonly negativeZeroWaivedPaths?: readonly string[];
  /** R4: ignore key order in the root document only. Default: false. */
  readonly topLevelKeyOrderWaived?: boolean;
}

export type DiffKindV1 =
  | "missing"
  | "type"
  | "value"
  | "binary-subtype"
  | "regex-flags"
  | "numeric-value"
  | "negative-zero"
  | "key-order"
  | "array-length"
  | "array-index"
  | "malformed";

export type BsonTypeNameV1 =
  | Exclude<keyof typeof BSON_TYPE, "binData">
  | `binData:${number}`
  | "missing"
  | "malformed";

export interface DiffV1 {
  readonly path: string;
  readonly kind: DiffKindV1;
  readonly aType: BsonTypeNameV1;
  readonly bType: BsonTypeNameV1;
}

export interface EquivalenceResultV1 {
  readonly relation: typeof RELATION_V1;
  readonly equal: boolean;
  readonly diffs: readonly DiffV1[];
}

type TypeName = Exclude<BsonTypeNameV1, "missing" | "malformed">;

const TYPE_NAMES: ReadonlyMap<number, keyof typeof BSON_TYPE> = new Map(
  (Object.keys(BSON_TYPE) as (keyof typeof BSON_TYPE)[]).map((name) => [
    BSON_TYPE[name],
    name,
  ]),
);

const OPTION_PATH =
  /^[A-Za-z_$][A-Za-z0-9_$-]*(\[\])*(\.[A-Za-z_$][A-Za-z0-9_$-]*(\[\])*)*$/;
const OPTION_SEGMENT = /^[A-Za-z_$][A-Za-z0-9_$-]*$/;
// A name reported as itself looks like schema (see schemaLike). Anything else
// may be a value and renders as <key:i>.
const SCHEMA_NAME = /^[A-Za-z_$][A-Za-z0-9_$-]{0,63}$/;
const HEX_RUN = /[0-9A-Fa-f]{12,}/;

interface Side {
  readonly bytes: Uint8Array;
  readonly view: DataView;
}

interface Context {
  readonly a: Side;
  readonly b: Side;
  readonly numericNormalized: ReadonlySet<string>;
  readonly negativeZeroWaived: ReadonlySet<string>;
  readonly topLevelKeyOrderWaived: boolean;
  readonly diffs: DiffV1[];
}

/**
 * Where a value sits. `path` is what a diff reports. `pattern` is what the
 * option lists match: names joined by '.', array positions as '[]'. It is null
 * below any name the option grammar cannot spell, so such a subtree is never
 * normalized or waived.
 */
interface Location {
  readonly path: string;
  readonly pattern: string | null;
}

/**
 * An element with its name as a byte-preserving string, which occurrence of
 * that name it is, and its position in its own document.
 */
interface Field {
  readonly el: BsonElement;
  readonly name: string;
  readonly occurrence: number;
  readonly ordinal: number;
  readonly key: string;
}

const ROOT: Location = { path: "", pattern: "" };

/**
 * Compare two raw BSON documents under relation v1. Throws a TypeError for
 * anything but raw bytes or for a malformed option; malformed documents are
 * reported as a `malformed` diff, never as equal.
 */
export function equivalentV1(
  a: Uint8Array,
  b: Uint8Array,
  options: EquivalenceOptionsV1 = {},
): EquivalenceResultV1 {
  if (!(a instanceof Uint8Array) || !(b instanceof Uint8Array)) {
    throw new TypeError(
      "equivalentV1 compares raw BSON bytes (Uint8Array), never parsed documents",
    );
  }
  const numericNormalized = optionPaths(
    options.numericNormalizedPaths,
    "numericNormalizedPaths",
  );
  const negativeZeroWaived = optionPaths(
    options.negativeZeroWaivedPaths,
    "negativeZeroWaivedPaths",
  );
  const topLevelKeyOrderWaived = options.topLevelKeyOrderWaived ?? false;
  if (typeof topLevelKeyOrderWaived !== "boolean") {
    throw new TypeError("topLevelKeyOrderWaived must be a boolean");
  }

  const aWellFormed = wellFormed(a);
  const bWellFormed = wellFormed(b);
  if (!aWellFormed || !bWellFormed) {
    return result([
      {
        path: ROOT.path,
        kind: "malformed",
        aType: aWellFormed ? "object" : "malformed",
        bType: bWellFormed ? "object" : "malformed",
      },
    ]);
  }

  const context: Context = {
    a: side(a),
    b: side(b),
    numericNormalized,
    negativeZeroWaived,
    topLevelKeyOrderWaived,
    diffs: [],
  };
  compareDocuments(context, 0, 0, ROOT, 0);
  return result(context.diffs);
}

function result(diffs: readonly DiffV1[]): EquivalenceResultV1 {
  return { relation: RELATION_V1, equal: diffs.length === 0, diffs };
}

function optionPaths(
  value: readonly string[] | undefined,
  label: string,
): ReadonlySet<string> {
  if (value === undefined) return new Set();
  if (!Array.isArray(value))
    throw new TypeError(`${label} must be an array of paths`);
  value.forEach((path, index) => {
    if (typeof path !== "string" || !OPTION_PATH.test(path)) {
      throw new TypeError(`${label}[${index}] is not a valid path`);
    }
  });
  return new Set(value);
}

function wellFormed(bytes: Uint8Array): boolean {
  try {
    validateDocument(bytes);
    return true;
  } catch (error) {
    if (error instanceof BsonWalkError) return false;
    throw error;
  }
}

function side(bytes: Uint8Array): Side {
  return {
    bytes,
    view: new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength),
  };
}

function typeName(s: Side, el: BsonElement): TypeName {
  if (el.type === BSON_TYPE.binData)
    return `binData:${s.bytes[el.valueStart + 4]!}`;
  return TYPE_NAMES.get(el.type) as Exclude<TypeName, `binData:${number}`>;
}

function report(
  context: Context,
  at: Location,
  kind: DiffKindV1,
  aType: BsonTypeNameV1,
  bType: BsonTypeNameV1,
): void {
  context.diffs.push({ path: at.path, kind, aType, bType });
}

function matches(set: ReadonlySet<string>, at: Location): boolean {
  return at.pattern !== null && set.has(at.pattern);
}

function bytesEqual(
  a: Uint8Array,
  aStart: number,
  aEnd: number,
  b: Uint8Array,
  bStart: number,
  bEnd: number,
): boolean {
  if (aEnd - aStart !== bEnd - bStart) return false;
  for (let i = 0; i < aEnd - aStart; i += 1) {
    if (a[aStart + i] !== b[bStart + i]) return false;
  }
  return true;
}

/** One char per byte: keeps every byte distinct and never decodes UTF-8. */
function byteString(bytes: Uint8Array, start: number, end: number): string {
  let out = "";
  for (let i = start; i < end; i += 1) out += String.fromCharCode(bytes[i]!);
  return out;
}

function fields(bytes: Uint8Array, elements: readonly BsonElement[]): Field[] {
  const seen = new Map<string, number>();
  return elements.map((el, ordinal) => {
    const name = byteString(bytes, el.nameStart, el.nameEnd);
    const occurrence = (seen.get(name) ?? 0) + 1;
    seen.set(name, occurrence);
    // Occurrence first: digits then '/', so the key cannot be ambiguous.
    return { el, name, occurrence, ordinal, key: `${occurrence}/${name}` };
  });
}

/**
 * Whether a name reads like schema rather than a value (ADR-0001): an ASCII
 * identifier of at most 64 characters with fewer than four digits (phone
 * numbers, dates), no run of 12 or more hex characters once '-' and '_' are
 * dropped (ObjectIds, UUIDs, LINE user ids, with or without a prefix) and no
 * word that looks random (Firebase uids, nanoids, API ids). A heuristic: it
 * errs towards <key:i>, never towards printing.
 */
function schemaLike(name: string): boolean {
  return (
    SCHEMA_NAME.test(name) &&
    (name.match(/[0-9]/g)?.length ?? 0) < 4 &&
    !HEX_RUN.test(name.replace(/[-_]/g, "")) &&
    !name.split(/[-_$]+/).some(randomWord)
  );
}

/**
 * A word of 8 or more characters looks random when it switches between lower
 * case, upper case and digits often (camelCase switches about twice a word;
 * a random token about every other character), or when under a fifth of its
 * letters are vowels. The word holds only [A-Za-z0-9] (see schemaLike).
 */
function randomWord(word: string): boolean {
  if (word.length < 8) return false;
  const charClass = (i: number): number => {
    const code = word.charCodeAt(i);
    return code >= 0x61 ? 0 : code >= 0x41 ? 1 : 2;
  };
  let switches = 0;
  for (let i = 1; i < word.length; i += 1) {
    if (charClass(i) !== charClass(i - 1)) switches += 1;
  }
  const letters = word.replace(/[0-9]/g, "");
  const vowels = letters.replace(/[^aeiouyAEIOUY]/g, "").length;
  return (
    switches / (word.length - 1) >= (word.length >= 20 ? 0.35 : 0.45) ||
    vowels < letters.length / 5
  );
}

/**
 * A value-like name renders as its position in the document that holds it:
 * side a for a field both sides hold, otherwise the side that has it.
 */
function fieldLocation(parent: Location, field: Field): Location {
  const segment = !schemaLike(field.name)
    ? `<key:${field.ordinal}>`
    : field.occurrence > 1
      ? `${field.name}~${field.occurrence}`
      : field.name;
  const spellable = parent.pattern !== null && OPTION_SEGMENT.test(field.name);
  return {
    path: parent.path === "" ? segment : `${parent.path}.${segment}`,
    pattern: !spellable
      ? null
      : parent.pattern === ""
        ? field.name
        : `${parent.pattern}.${field.name}`,
  };
}

function indexLocation(parent: Location, index: number): Location {
  return {
    path: `${parent.path}[${index}]`,
    pattern: parent.pattern === null ? null : `${parent.pattern}[]`,
  };
}

function compareDocuments(
  context: Context,
  aStart: number,
  bStart: number,
  at: Location,
  depth: number,
): void {
  const { a, b } = context;
  const aFields = fields(a.bytes, walkDocument(a.bytes, aStart, depth));
  const bFields = fields(b.bytes, walkDocument(b.bytes, bStart, depth));
  const bByKey = new Map(bFields.map((field) => [field.key, field]));
  const aKeys = new Set(aFields.map((field) => field.key));

  // R4: the fields both sides hold must appear in the same relative order.
  // Duplicates pair up by occurrence, so a waiver cannot swap two of them.
  if (!(depth === 0 && context.topLevelKeyOrderWaived)) {
    const aOrder = aFields
      .filter((field) => bByKey.has(field.key))
      .map((field) => field.key);
    const bOrder = bFields
      .filter((field) => aKeys.has(field.key))
      .map((field) => field.key);
    if (aOrder.some((key, index) => key !== bOrder[index])) {
      report(context, at, "key-order", "object", "object");
    }
  }

  for (const field of aFields) {
    const other = bByKey.get(field.key);
    const child = fieldLocation(at, field);
    if (other === undefined)
      report(context, child, "missing", typeName(a, field.el), "missing");
    else compareValues(context, field.el, other.el, child, depth);
  }
  for (const field of bFields) {
    if (aKeys.has(field.key)) continue;
    report(
      context,
      fieldLocation(at, field),
      "missing",
      "missing",
      typeName(b, field.el),
    );
  }
}

function compareArrays(
  context: Context,
  aStart: number,
  bStart: number,
  at: Location,
  depth: number,
): void {
  const { a, b } = context;
  const aItems = walkDocument(a.bytes, aStart, depth);
  const bItems = walkDocument(b.bytes, bStart, depth);
  if (aItems.length !== bItems.length)
    report(context, at, "array-length", "array", "array");
  const common = Math.min(aItems.length, bItems.length);
  for (let index = 0; index < common; index += 1) {
    const x = aItems[index]!;
    const y = bItems[index]!;
    const child = indexLocation(at, index);
    // Array keys are stored bytes too ('0', '1', ...): any other key differs.
    if (
      !bytesEqual(
        a.bytes,
        x.nameStart,
        x.nameEnd,
        b.bytes,
        y.nameStart,
        y.nameEnd,
      )
    ) {
      report(context, child, "array-index", typeName(a, x), typeName(b, y));
    }
    compareValues(context, x, y, child, depth);
  }
}

function isNumeric(type: number): boolean {
  return (
    type === BSON_TYPE.double ||
    type === BSON_TYPE.int ||
    type === BSON_TYPE.long
  );
}

function compareValues(
  context: Context,
  x: BsonElement,
  y: BsonElement,
  at: Location,
  depth: number,
): void {
  const { a, b } = context;
  if (x.type !== y.type) {
    if (
      isNumeric(x.type) &&
      isNumeric(y.type) &&
      matches(context.numericNormalized, at)
    ) {
      compareNumbers(context, x, y, at);
    } else {
      report(context, at, "type", typeName(a, x), typeName(b, y));
    }
    return;
  }

  switch (x.type) {
    case BSON_TYPE.object:
      compareDocuments(context, x.valueStart, y.valueStart, at, depth + 1);
      return;
    case BSON_TYPE.array:
      compareArrays(context, x.valueStart, y.valueStart, at, depth + 1);
      return;
    case BSON_TYPE.double:
      compareDoubles(context, x, y, at);
      return;
    case BSON_TYPE.binData: {
      // Subtype byte first: the type names already differ, so say so.
      if (a.bytes[x.valueStart + 4] !== b.bytes[y.valueStart + 4]) {
        report(context, at, "binary-subtype", typeName(a, x), typeName(b, y));
      } else if (!sameValueBytes(context, x, y)) {
        report(context, at, "value", typeName(a, x), typeName(b, y));
      }
      return;
    }
    case BSON_TYPE.regex: {
      const aFlags = a.bytes.indexOf(0x00, x.valueStart) + 1;
      const bFlags = b.bytes.indexOf(0x00, y.valueStart) + 1;
      if (
        !bytesEqual(
          a.bytes,
          x.valueStart,
          aFlags,
          b.bytes,
          y.valueStart,
          bFlags,
        )
      ) {
        report(context, at, "value", "regex", "regex");
      } else if (
        !bytesEqual(a.bytes, aFlags, x.valueEnd, b.bytes, bFlags, y.valueEnd)
      ) {
        report(context, at, "regex-flags", "regex", "regex");
      }
      return;
    }
    default:
      // Every other type is byte-exact (R2, R5, R6): strings, symbols, code,
      // code-with-scope, ObjectId, Date, Timestamp, Decimal128, bool,
      // dbPointer, and Int32 or Int64 against the same subtype.
      if (!sameValueBytes(context, x, y)) {
        report(context, at, "value", typeName(a, x), typeName(b, y));
      }
  }
}

function sameValueBytes(
  context: Context,
  x: BsonElement,
  y: BsonElement,
): boolean {
  return bytesEqual(
    context.a.bytes,
    x.valueStart,
    x.valueEnd,
    context.b.bytes,
    y.valueStart,
    y.valueEnd,
  );
}

/** Double against Double, on any path: bit-exact, except NaN and a waived -0. */
function compareDoubles(
  context: Context,
  x: BsonElement,
  y: BsonElement,
  at: Location,
): void {
  if (sameValueBytes(context, x, y)) return;
  const p = context.a.view.getFloat64(x.valueStart, true);
  const q = context.b.view.getFloat64(y.valueStart, true);
  // R3: NaN = NaN, whatever the payload bits (ADR-0001).
  if (Number.isNaN(p) && Number.isNaN(q)) return;
  // Different bits that compare equal as numbers can only be -0 against +0.
  if (p === q) {
    if (!matches(context.negativeZeroWaived, at)) {
      report(context, at, "negative-zero", "double", "double");
    }
    return;
  }
  report(context, at, "value", "double", "double");
}

type NumericValue = { readonly integer: bigint } | { readonly double: number };

function numericValue(s: Side, el: BsonElement): NumericValue {
  if (el.type === BSON_TYPE.int)
    return { integer: BigInt(s.view.getInt32(el.valueStart, true)) };
  if (el.type === BSON_TYPE.long)
    return { integer: s.view.getBigInt64(el.valueStart, true) };
  return { double: s.view.getFloat64(el.valueStart, true) };
}

/** R3 on a normalized path: Int32, Int64 and Double by exact real value. */
function compareNumbers(
  context: Context,
  x: BsonElement,
  y: BsonElement,
  at: Location,
): void {
  const p = numericValue(context.a, x);
  const q = numericValue(context.b, y);
  const aType = typeName(context.a, x);
  const bType = typeName(context.b, y);
  if ("integer" in p && "integer" in q) {
    if (p.integer !== q.integer)
      report(context, at, "numeric-value", aType, bType);
    return;
  }
  // The types differ, so exactly one side is a Double.
  const d = "double" in p ? p.double : (q as { double: number }).double;
  const n = "integer" in p ? p.integer : (q as { integer: bigint }).integer;
  if (!Number.isInteger(d)) {
    // NaN, an infinity or a fraction never equals an integer.
    report(context, at, "numeric-value", aType, bType);
  } else if (d === 0 && n === 0n) {
    if (Object.is(d, -0) && !matches(context.negativeZeroWaived, at)) {
      report(context, at, "negative-zero", aType, bType);
    }
  } else if (BigInt(d) !== n) {
    report(context, at, "numeric-value", aType, bType);
  }
}
