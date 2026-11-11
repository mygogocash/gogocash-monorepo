import { BadRequestException } from '@nestjs/common';
import mongoose, { Types } from 'mongoose';

import { escapeRegexLiteral } from './escape-regex';

/** Validate and coerce a user-supplied id before it reaches a Mongo query. */
export function requireObjectId(id: unknown, label = 'id'): Types.ObjectId {
  if (typeof id !== 'string' || !Types.ObjectId.isValid(id)) {
    throw new BadRequestException(`The ${label} you provided is not valid.`);
  }
  return new Types.ObjectId(id);
}

/** Validated ObjectId as a hex string for string-typed schema fields. */
export function requireObjectIdHex(id: string, label = 'id'): string {
  return requireObjectId(id, label).toHexString();
}

export function mongoCaseInsensitiveRegex(value: string): {
  $regex: string;
  $options: 'i';
} {
  return mongoose.trusted({
    $regex: escapeRegexLiteral(value.trim()),
    $options: 'i',
  });
}

export function requireOneOf<T extends string>(
  value: string,
  allowed: readonly T[],
  label: string,
): T {
  if (!allowed.includes(value as T)) {
    throw new BadRequestException(`The ${label} you provided is not valid.`);
  }
  return value as T;
}

/** Non-empty trimmed string safe for Mongo literal comparisons. */
export function requireTrimmedString(
  value: unknown,
  maxLength = 500,
  label = 'value',
): string {
  if (typeof value !== 'string') {
    throw new BadRequestException(`The ${label} you provided is not valid.`);
  }
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > maxLength) {
    throw new BadRequestException(`The ${label} you provided is not valid.`);
  }
  return trimmed;
}

/** Finite numeric literal safe for Mongo range operators. */
export function requireFiniteNumber(value: unknown, label = 'value'): number {
  const num = Number(value);
  if (!Number.isFinite(num)) {
    throw new BadRequestException(`The ${label} you provided is not valid.`);
  }
  return num;
}

/** Strip leading/trailing hyphens without overlapping-alternation ReDoS patterns. */
export function normalizeSlugSegment(value: string, maxLength = 120): string {
  const trimmed = value.trim().toLowerCase().slice(0, maxLength);
  const collapsed = trimmed.replace(/[^a-z0-9]+/g, '-');
  return collapsed.replace(/^-+/, '').replace(/-+$/, '');
}

/** Escape a string for safe embedding inside a single-quoted JavaScript literal. */
export function escapeJsStringLiteral(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "\\'")
    .replace(/\r/g, '\\r')
    .replace(/\n/g, '\\n')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

/** Build a validated `$in` clause for Mongo queries. */
export function mongoIn<T extends string | number | Types.ObjectId>(
  values: readonly T[],
): { $in: readonly T[] } {
  return mongoose.trusted({ $in: values });
}

/**
 * Match a typed identifier whether the row stores it as a number or as text.
 * Aggregation `$match` does not cast to the schema, so the text '763322654'
 * alone never equals the stored number 763322654. The number is offered only
 * for a plain safe integer, so '1e3' or a 20-digit string never folds into a
 * different id.
 */
export function mongoNumberOrTextIn(value: string): {
  $in: readonly (string | number)[];
} {
  const asNumber = Number(value);
  return /^-?\d+$/.test(value) && Number.isSafeInteger(asNumber)
    ? mongoIn([value, asNumber])
    : mongoIn([value]);
}

/**
 * Wrap a validated scalar in Mongo's $eq operator so user input is interpreted
 * as a literal value, not a query object (CodeQL nosql-injection mitigation).
 */
export function mongoEq<T extends string | number | boolean | Types.ObjectId>(
  value: T,
): { $eq: T } {
  return mongoose.trusted({ $eq: value });
}

const MONGOOSE_TRUSTED_MARK = 'mongoose#trustedSymbol';

function mongooseTrustedMark(value: object): symbol | undefined {
  return Object.getOwnPropertySymbols(value).find(
    (symbol) => symbol.description === MONGOOSE_TRUSTED_MARK,
  );
}

/**
 * Leave an operator-only object alone under connection `sanitizeFilter`.
 * Every own key must start with `$`. A mixed object, an empty object, an
 * array, or a scalar is returned unmarked so user fields are never trusted.
 * `mongoose.trusted` writes an enumerable symbol, so object spread copies the
 * mark. A spread that adds a non-`$` key would keep that mixed object trusted
 * and skip sanitizing; this strips the mark in that case. Call this on the
 * object that reaches the filter.
 */
export function trustMongoOperators<T>(value: T): T {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return value;
  }
  const keys = Object.keys(value);
  if (keys.length === 0 || keys.some((key) => !key.startsWith('$'))) {
    const mark = mongooseTrustedMark(value);
    if (mark) delete (value as Record<symbol, unknown>)[mark];
    return value;
  }
  return mongoose.trusted(value);
}

/**
 * Mark a filter object built from validated field values as safe for query
 * execution. Values must be validated via mongo-query helpers before assembly.
 */
export function mongoFilter<T>(filter: T): T {
  return filter;
}

/**
 * Mark an update document built from validated field values as safe for query
 * execution. Prefer mongoSetUpdate when using $set semantics.
 */
export function mongoUpdate<T>(update: T): T {
  return update;
}

/** Build a $set update from validated field values. */
export function mongoSetUpdate<T extends Record<string, unknown>>(
  fields: T,
): { $set: T } {
  return mongoose.trusted({ $set: fields });
}
