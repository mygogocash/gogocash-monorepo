// Translates a Mongo partialFilterExpression into a Postgres index predicate
// (plan §4 index rules). Only the operators the code base uses are
// supported; anything else throws, so the caller lists the index for review
// instead of emitting a guess. A predicate must never match fewer documents
// than Mongo's filter would select for a unique, so anything not exact throws.

import type { BsonTypeName } from "../contract.ts";

/** Reason codes an unsupported filter is deferred under. */
export type FilterReason =
  | "partial-filter"
  | "nested-filter"
  | "undeclared-field"
  | "type-on-mixed"
  | "filter-on-mixed"
  | "filter-type-mismatch";

export class UnsupportedFilterError extends Error {
  readonly operator: string;
  readonly code: FilterReason;
  constructor(
    operator: string,
    code: FilterReason = "partial-filter",
    detail?: string,
  ) {
    super(detail ?? `unsupported partial filter operator ${operator}`);
    this.name = "UnsupportedFilterError";
    this.operator = operator;
    this.code = code;
  }
}

/**
 * scalar: one typed column. tagged: a value column plus a __t column.
 * structured: Mixed or object, stored as <f>_ejson, <f> jsonb and <f>_state.
 * array: the same storage as structured, for an array path.
 */
export type ColumnKind = "scalar" | "tagged" | "structured" | "array";

export interface FilterColumn {
  /** The quoted value column. */
  readonly column: string;
  /** The field's name as _null_present records it. */
  readonly presenceName: string;
  /** The quoted __t column when the path holds more than one BSON type. */
  readonly typeTag: string | null;
  /** Defaults to "tagged" when typeTag is set, else "scalar". */
  readonly kind?: ColumnKind;
  /** The quoted <f>_state column of a structured or array column. */
  readonly state?: string;
  /** The value types the column holds; when absent, literals are unchecked. */
  readonly bsonTypes?: readonly BsonTypeName[];
}

/** BSON $type aliases to the type numbers a __t column stores. */
const TYPE_CODES: Readonly<Record<string, readonly number[]>> = {
  double: [1],
  string: [2],
  object: [3],
  array: [4],
  binData: [5],
  objectId: [7],
  bool: [8],
  date: [9],
  null: [10],
  int: [16],
  timestamp: [17],
  long: [18],
  decimal: [19],
  number: [1, 16, 18, 19],
};

/** The type numbers a $type alias names, or undefined for an unknown alias. */
function codesOf(alias: unknown): readonly number[] | undefined {
  return typeof alias === "string" &&
    Object.prototype.hasOwnProperty.call(TYPE_CODES, alias)
    ? TYPE_CODES[alias]
    : undefined;
}

const NUMERIC_TYPES: ReadonlySet<string> = new Set([
  "double",
  "int",
  "long",
  "decimal",
]);

function kindOf(field: FilterColumn): ColumnKind {
  return field.kind ?? (field.typeTag === null ? "scalar" : "tagged");
}

function isStructured(field: FilterColumn): boolean {
  const kind = kindOf(field);
  return kind === "structured" || kind === "array";
}

function literal(value: unknown): string {
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value === "string") return `'${value.replaceAll("'", "''")}'`;
  if (typeof value === "boolean") return value ? "true" : "false";
  throw new UnsupportedFilterError("non-scalar literal");
}

/**
 * The emitter stores a tagged path's value in a numeric column when every
 * type it holds is numeric, and in a text column otherwise (a money string's
 * <f>_text included), so only a number fits the one and only a string the
 * other, whatever a $type narrows the Mongo types to.
 */
function fitsTaggedStorage(field: FilterColumn, value: unknown): boolean {
  if (kindOf(field) !== "tagged" || field.bsonTypes === undefined) return true;
  const numeric =
    field.bsonTypes.length > 0 &&
    field.bsonTypes.every((type) => NUMERIC_TYPES.has(type));
  return typeof value === (numeric ? "number" : "string");
}

/**
 * Mongo compares a literal only with values of its own type class, while a
 * typed Postgres column either rejects the literal or compares across types,
 * so a literal must match every type the column holds (`types`, which a
 * sibling $type may narrow) and the column's own storage.
 */
function checkedLiteral(
  field: FilterColumn,
  value: unknown,
  types: readonly BsonTypeName[] | undefined = field.bsonTypes,
): string {
  const sql = literal(value);
  if (types === undefined) return sql;
  const fits =
    typeof value === "string"
      ? types.every((type) => type === "string")
      : typeof value === "number"
        ? types.every((type) => NUMERIC_TYPES.has(type))
        : types.every((type) => type === "bool");
  if (!fits || types.length === 0 || !fitsTaggedStorage(field, value)) {
    throw new UnsupportedFilterError(
      typeof value,
      "filter-type-mismatch",
      "a literal of a type the column does not hold",
    );
  }
  return sql;
}

function quoteLiteral(text: string): string {
  return `'${text.replaceAll("'", "''")}'`;
}

/**
 * Present: a value, or an explicit null recorded in _null_present. A
 * structured column records presence in <f>_state, where only 'missing'
 * means absent, so $exists counts an explicit null as Mongo does.
 */
export function presenceTest(field: FilterColumn): string {
  if (isStructured(field) && field.state !== undefined) {
    return `${field.state} IN ('null', 'empty', 'value')`;
  }
  return `(${field.column} IS NOT NULL OR ${quoteLiteral(field.presenceName)} = ANY(_null_present))`;
}

function absenceTest(field: FilterColumn): string {
  if (isStructured(field) && field.state !== undefined) {
    return `${field.state} = 'missing'`;
  }
  return `NOT ${presenceTest(field)}`;
}

function typeTest(field: FilterColumn, spec: unknown): string {
  if (isStructured(field)) {
    throw new UnsupportedFilterError(
      "$type",
      "type-on-mixed",
      "$type on a mixed path",
    );
  }
  const aliases = Array.isArray(spec) ? spec : [spec];
  const codes = aliases.flatMap((alias) => {
    const found = codesOf(alias);
    if (found === undefined) throw new UnsupportedFilterError("$type");
    return [...found];
  });
  if (field.typeTag !== null) {
    return `${field.typeTag} IN (${[...new Set(codes)].join(", ")})`;
  }
  // An explicit null is not a value of the column, so IS NOT NULL is wrong.
  if (aliases.includes("null")) throw new UnsupportedFilterError("$type null");
  // A single-typed path holds one BSON type, so "has a value" is the test,
  // but only when the alias names that type.
  const types = field.bsonTypes;
  if (
    types !== undefined &&
    !types.every((type) =>
      (TYPE_CODES[type] ?? []).some((code) => codes.includes(code)),
    )
  ) {
    throw new UnsupportedFilterError(
      "$type",
      "partial-filter",
      "$type names a type the column does not hold",
    );
  }
  return `${field.column} IS NOT NULL`;
}

const COMPARE: Readonly<Record<string, string>> = {
  $eq: "=",
  $gt: ">",
  $gte: ">=",
  $lt: "<",
  $lte: "<=",
};

function compared(field: FilterColumn, operator: string): void {
  if (isStructured(field)) {
    throw new UnsupportedFilterError(
      operator,
      "filter-on-mixed",
      "a comparison on a mixed path",
    );
  }
}

/**
 * A $type beside a comparison narrows the types its literal must fit: Mongo
 * compares only within the literal's type class, and the __t test emitted for
 * the $type keeps every other type out of the Postgres predicate. Only a
 * tagged column narrows; a single-type column already names its one type.
 * The column's storage is not narrowed: checkedLiteral still checks it.
 */
function narrowedByType(
  field: FilterColumn,
  spec: unknown,
): readonly BsonTypeName[] | undefined {
  if (spec === undefined || field.typeTag === null) return field.bsonTypes;
  if (field.bsonTypes === undefined) return undefined;
  const aliases = Array.isArray(spec) ? spec : [spec];
  const codes = aliases.flatMap((alias) => [...(codesOf(alias) ?? [])]);
  return field.bsonTypes.filter((type) =>
    (TYPE_CODES[type] ?? []).some((code) => codes.includes(code)),
  );
}

function fieldTest(field: FilterColumn, condition: unknown): string[] {
  if (
    condition === null ||
    typeof condition !== "object" ||
    Array.isArray(condition)
  ) {
    compared(field, "equality");
    return [`${field.column} = ${checkedLiteral(field, condition)}`];
  }
  const record = condition as Record<string, unknown>;
  const typed = narrowedByType(field, record.$type);
  return Object.entries(record).map(([operator, value]) => {
    if (operator === "$exists") {
      return value === true ? presenceTest(field) : absenceTest(field);
    }
    if (operator === "$type") return typeTest(field, value);
    if (operator in COMPARE) {
      compared(field, operator);
      return `${field.column} ${COMPARE[operator]} ${checkedLiteral(field, value, typed)}`;
    }
    if (operator === "$in" && Array.isArray(value) && value.length > 0) {
      compared(field, operator);
      return `${field.column} IN (${value.map((item) => checkedLiteral(field, item, typed)).join(", ")})`;
    }
    throw new UnsupportedFilterError(operator);
  });
}

const FIRST_ELEMENT = /^([^.]+)\.0$/;

/**
 * `{'<f>.0': {$exists: true}}` selects documents whose array f has at least
 * one element. That is `<f>_state = 'value'` only when f can hold nothing but
 * an array: on an object, '0' is a key, and on a string the path is missing.
 * Every other '.0' form, like every other dotted path, throws nested-filter.
 */
function firstElementTest(
  field: string,
  root: string,
  condition: unknown,
  columnFor: (field: string) => FilterColumn,
): string {
  const nested = () =>
    new UnsupportedFilterError(field, "nested-filter", "nested filter path");
  const existsTrue =
    condition !== null &&
    typeof condition === "object" &&
    !Array.isArray(condition) &&
    Object.keys(condition).length === 1 &&
    (condition as Record<string, unknown>).$exists === true;
  if (!existsTrue) throw nested();
  let column: FilterColumn;
  try {
    column = columnFor(root);
  } catch (error) {
    if (error instanceof UnsupportedFilterError) throw nested();
    throw error;
  }
  const arrayOnly =
    kindOf(column) === "array" &&
    column.state !== undefined &&
    column.bsonTypes?.length === 1 &&
    column.bsonTypes[0] === "array";
  if (!arrayOnly) throw nested();
  return `${column.state} = 'value'`;
}

export function translatePartialFilter(
  filter: Record<string, unknown>,
  columnFor: (field: string) => FilterColumn,
): string {
  const parts = Object.entries(filter).flatMap(([field, condition]) => {
    if (field === "$and" && Array.isArray(condition)) {
      return condition.map(
        (sub) =>
          `(${translatePartialFilter(sub as Record<string, unknown>, columnFor)})`,
      );
    }
    if (field.startsWith("$")) throw new UnsupportedFilterError(field);
    const element = FIRST_ELEMENT.exec(field);
    if (element !== null) {
      return [firstElementTest(field, element[1]!, condition, columnFor)];
    }
    return fieldTest(columnFor(field), condition);
  });
  if (parts.length === 0) throw new UnsupportedFilterError("empty filter");
  return parts.join(" AND ");
}
