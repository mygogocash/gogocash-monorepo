// Translates a Mongo partialFilterExpression into a Postgres index predicate
// (plan §4 index rules). Only the operators the code base uses are
// supported; anything else throws, so the caller lists the index for review
// instead of emitting a guess.

export class UnsupportedFilterError extends Error {
  readonly operator: string;
  constructor(operator: string) {
    super(`unsupported partial filter operator ${operator}`);
    this.name = "UnsupportedFilterError";
    this.operator = operator;
  }
}

export interface FilterColumn {
  /** The quoted value column. */
  readonly column: string;
  /** The field's name as _null_present records it. */
  readonly presenceName: string;
  /** The quoted __t column when the path holds more than one BSON type. */
  readonly typeTag: string | null;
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

function literal(value: unknown): string {
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value === "string") return `'${value.replaceAll("'", "''")}'`;
  if (typeof value === "boolean") return value ? "true" : "false";
  throw new UnsupportedFilterError("non-scalar literal");
}

function quoteLiteral(text: string): string {
  return `'${text.replaceAll("'", "''")}'`;
}

/** Present: a value, or an explicit null recorded in _null_present. */
export function presenceTest(field: FilterColumn): string {
  return `(${field.column} IS NOT NULL OR ${quoteLiteral(field.presenceName)} = ANY(_null_present))`;
}

function typeTest(field: FilterColumn, spec: unknown): string {
  const aliases = Array.isArray(spec) ? spec : [spec];
  const codes = aliases.flatMap((alias) => {
    const found = typeof alias === "string" ? TYPE_CODES[alias] : undefined;
    if (found === undefined) throw new UnsupportedFilterError("$type");
    return [...found];
  });
  // A single-typed path holds one BSON type, so "has a value" is the test.
  if (field.typeTag === null) return `${field.column} IS NOT NULL`;
  return `${field.typeTag} IN (${[...new Set(codes)].join(", ")})`;
}

const COMPARE: Readonly<Record<string, string>> = {
  $eq: "=",
  $gt: ">",
  $gte: ">=",
  $lt: "<",
  $lte: "<=",
};

function fieldTest(field: FilterColumn, condition: unknown): string[] {
  if (
    condition === null ||
    typeof condition !== "object" ||
    Array.isArray(condition)
  ) {
    return [`${field.column} = ${literal(condition)}`];
  }
  return Object.entries(condition as Record<string, unknown>).map(
    ([operator, value]) => {
      if (operator === "$exists") {
        return value === true
          ? presenceTest(field)
          : `NOT ${presenceTest(field)}`;
      }
      if (operator === "$type") return typeTest(field, value);
      if (operator in COMPARE)
        return `${field.column} ${COMPARE[operator]} ${literal(value)}`;
      if (operator === "$in" && Array.isArray(value) && value.length > 0) {
        return `${field.column} IN (${value.map(literal).join(", ")})`;
      }
      throw new UnsupportedFilterError(operator);
    },
  );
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
    return fieldTest(columnFor(field), condition);
  });
  if (parts.length === 0) throw new UnsupportedFilterError("empty filter");
  return parts.join(" AND ");
}
