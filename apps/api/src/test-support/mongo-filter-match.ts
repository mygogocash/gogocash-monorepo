import { Types } from 'mongoose';

/**
 * A small reading of a Mongo filter over one plain document, for specs that
 * check a filter against a JavaScript rule or answer a fake model's reads. It
 * knows only the operators those specs use and throws on any other, so a
 * filter that grows an operator fails loudly instead of matching by accident.
 *
 * The semantics are the MongoDB manual's:
 * - `{ f: null }` matches a document where `f` is missing or null;
 * - `$ne` and `$nin` match a missing field, unless null is the value or in
 *   the list;
 * - `$type: 'string'` and `$regex` match strings only, `$type: 'number'`
 *   matches a JavaScript number only (NaN and the infinities too, as BSON
 *   doubles do), and `$type: 'date'` matches a `Date` only;
 * - `$gt`, `$gte`, `$lt` and `$lte` compare two dates or two numbers, and
 *   never match a missing field or a value of another type;
 * - an array field matches an equality or `$in` when one of its elements does.
 */
export function mongoFilterMatches(
  doc: Record<string, unknown>,
  filter: Record<string, unknown>,
): boolean {
  return Object.entries(filter).every(([key, condition]) => {
    if (key === '$or') {
      return (condition as Record<string, unknown>[]).some((branch) =>
        mongoFilterMatches(doc, branch),
      );
    }
    if (key === '$and') {
      return (condition as Record<string, unknown>[]).every((branch) =>
        mongoFilterMatches(doc, branch),
      );
    }
    if (key === '$nor') {
      return !(condition as Record<string, unknown>[]).some((branch) =>
        mongoFilterMatches(doc, branch),
      );
    }
    if (key.startsWith('$')) {
      throw new Error(`mongoFilterMatches does not read ${key}`);
    }
    return fieldMatches(valueAtPath(doc, key), condition);
  });
}

/** A field by its Mongo path (`a.b`). */
function valueAtPath(doc: Record<string, unknown>, path: string) {
  return path
    .split('.')
    .reduce<unknown>(
      (value, key) =>
        value !== null && typeof value === 'object'
          ? (value as Record<string, unknown>)[key]
          : undefined,
      doc,
    );
}

function isOperatorObject(condition: unknown): boolean {
  return (
    condition !== null &&
    typeof condition === 'object' &&
    !(condition instanceof RegExp) &&
    !(condition instanceof Date) &&
    !(condition instanceof Types.ObjectId) &&
    !Array.isArray(condition) &&
    Object.keys(condition).length > 0 &&
    Object.keys(condition).every((key) => key.startsWith('$'))
  );
}

/** One value against one operand, as an equality reads it. */
function equalsOne(value: unknown, operand: unknown): boolean {
  if (operand === null) return value === null || value === undefined;
  if (operand instanceof RegExp) {
    return typeof value === 'string' && operand.test(value);
  }
  if (operand instanceof Types.ObjectId) {
    return value instanceof Types.ObjectId && value.equals(operand);
  }
  if (operand instanceof Date) {
    return value instanceof Date && value.getTime() === operand.getTime();
  }
  return value === operand;
}

/** An equality: an array field matches when one of its elements does. */
function equals(value: unknown, operand: unknown): boolean {
  if (Array.isArray(value) && !Array.isArray(operand)) {
    return value.some((each) => equalsOne(each, operand));
  }
  return equalsOne(value, operand);
}

/**
 * A range operator over two dates, two numbers, or two strings (UTF-16 /
 * ASCII code-unit order, matching MongoDB's binary comparison on ASCII keys).
 * Any other pair, a missing field included, does not match: Mongo compares
 * within one type.
 */
function inRange(
  value: unknown,
  operator: '$gt' | '$gte' | '$lt' | '$lte',
  operand: unknown,
): boolean {
  const bothDates = value instanceof Date && operand instanceof Date;
  const bothNumbers = typeof value === 'number' && typeof operand === 'number';
  const bothStrings = typeof value === 'string' && typeof operand === 'string';
  if (!bothDates && !bothNumbers && !bothStrings) return false;
  const left = bothDates
    ? (value as Date).getTime()
    : (value as number | string);
  const right = bothDates
    ? (operand as Date).getTime()
    : (operand as number | string);
  switch (operator) {
    case '$gt':
      return left > right;
    case '$gte':
      return left >= right;
    case '$lt':
      return left < right;
    case '$lte':
      return left <= right;
  }
}

function fieldMatches(value: unknown, condition: unknown): boolean {
  if (!isOperatorObject(condition)) return equals(value, condition);
  const operators = condition as Record<string, unknown>;
  return Object.entries(operators).every(([operator, operand]) => {
    switch (operator) {
      case '$ne':
        return !equals(value, operand);
      case '$in':
        return (operand as unknown[]).some((option) => equals(value, option));
      case '$nin':
        return !(operand as unknown[]).some((option) => equals(value, option));
      case '$exists':
        return (value !== undefined) === Boolean(operand);
      case '$type':
        if (operand === 'string') return typeof value === 'string';
        if (operand === 'number') return typeof value === 'number';
        if (operand === 'date') return value instanceof Date;
        throw new Error(`mongoFilterMatches does not read $type ${operand}`);
      case '$regex': {
        const pattern =
          operand instanceof RegExp
            ? operand
            : new RegExp(String(operand), String(operators.$options ?? ''));
        return typeof value === 'string' && pattern.test(value);
      }
      case '$options':
        return true;
      case '$not':
        return !fieldMatches(value, operand);
      case '$gt':
      case '$gte':
      case '$lt':
      case '$lte':
        return inRange(value, operator, operand);
      default:
        throw new Error(`mongoFilterMatches does not read ${operator}`);
    }
  });
}
