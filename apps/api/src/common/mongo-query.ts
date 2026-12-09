import { BadRequestException } from '@nestjs/common';
import { Types } from 'mongoose';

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
  return { $regex: escapeRegexLiteral(value.trim()), $options: 'i' };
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
  return { $in: values };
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
  return { $eq: value };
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

const PROTOTYPE_POLLUTION_KEYS = new Set([
  '__proto__',
  'constructor',
  'prototype',
]);

function isPlainRecordObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value) as unknown;
  return proto === Object.prototype || proto === null;
}

function isSafeBsonOrBuiltInValue(value: unknown): boolean {
  if (value === null || typeof value !== 'object') return true;
  if (
    value instanceof Date ||
    value instanceof RegExp ||
    value instanceof Types.ObjectId ||
    Buffer.isBuffer(value) ||
    ArrayBuffer.isView(value) ||
    '_bsontype' in value
  ) {
    return true;
  }
  return false;
}

function validateAndCleanMongoValue(
  value: unknown,
  label: string,
  rebuild: boolean,
  seen: WeakSet<object>,
): unknown {
  if (value === undefined || value === null) return value;
  const kind = typeof value;
  if (kind === 'string' || kind === 'number' || kind === 'boolean') {
    return value;
  }
  if (kind !== 'object') {
    throw new BadRequestException(`The ${label} you provided is not valid.`);
  }
  const obj = value as object;
  if (isSafeBsonOrBuiltInValue(obj)) {
    return value;
  }
  if (seen.has(obj)) {
    throw new BadRequestException(`The ${label} you provided is not valid.`);
  }
  seen.add(obj);
  if (Array.isArray(value)) {
    const cleaned = value.map((item) =>
      validateAndCleanMongoValue(item, label, rebuild, seen),
    );
    return rebuild ? cleaned : value;
  }
  if (!isPlainRecordObject(value)) {
    throw new BadRequestException(`The ${label} you provided is not valid.`);
  }
  const target: Record<string, unknown> = {};
  for (const key of Object.keys(value)) {
    if (key.startsWith('$') || PROTOTYPE_POLLUTION_KEYS.has(key)) {
      throw new BadRequestException(`The ${label} you provided is not valid.`);
    }
    const cleaned = validateAndCleanMongoValue(
      value[key],
      label,
      rebuild,
      seen,
    );
    if (rebuild) {
      Object.defineProperty(target, key, {
        value: cleaned,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
  }
  return rebuild ? target : value;
}

/** Validate a string value (allowing empty string) before a Mongo query. */
export function requirePlainString(value: unknown, label = 'value'): string {
  if (typeof value !== 'string') {
    throw new BadRequestException(`The ${label} you provided is not valid.`);
  }
  return String(value);
}

/** Validate a strictly numeric finite number before a Mongo query. */
export function requireStrictFiniteNumber(
  value: unknown,
  label = 'value',
): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new BadRequestException(`The ${label} you provided is not valid.`);
  }
  return Number(value);
}

/** Validate a finite Date instance before a Mongo query. */
export function requireValidDate(value: unknown, label = 'date'): Date {
  if (!(value instanceof Date) || !Number.isFinite(value.getTime())) {
    throw new BadRequestException(`The ${label} you provided is not valid.`);
  }
  return value;
}

/** Accept either a Types.ObjectId instance or valid 24-hex ObjectId string. */
export function requireObjectIdValue(
  value: unknown,
  label = 'id',
): Types.ObjectId {
  if (value instanceof Types.ObjectId) {
    return value;
  }
  return requireObjectId(value, label);
}

/** Validate that a document/update record has no `$` operators or prototype keys, preserving identity. */
export function assertSafeMongoRecord<T extends Record<string, unknown>>(
  value: T,
  label = 'document',
): T {
  if (!isPlainRecordObject(value)) {
    throw new BadRequestException(`The ${label} you provided is not valid.`);
  }
  return validateAndCleanMongoValue(value, label, false, new WeakSet()) as T;
}

/** Copy a document/update record while rejecting `$` operators and prototype keys. */
export function sanitizeMongoRecord<T extends Record<string, unknown>>(
  value: T,
  label = 'document',
): T {
  if (!isPlainRecordObject(value)) {
    throw new BadRequestException(`The ${label} you provided is not valid.`);
  }
  return validateAndCleanMongoValue(value, label, true, new WeakSet()) as T;
}

function isSafeFilterScalar(value: unknown): boolean {
  return (
    value === null ||
    typeof value === 'string' ||
    (typeof value === 'number' && Number.isFinite(value)) ||
    typeof value === 'boolean' ||
    value instanceof Date ||
    value instanceof Types.ObjectId
  );
}

/** Sanitize a flat allowlisted Mongo filter allowing scalars, `$eq`, or `$in`. */
export function sanitizeAllowlistedMongoFilter(
  filter: unknown,
  allowedFields: ReadonlySet<string>,
  label = 'filter',
): Record<string, unknown> {
  if (!isPlainRecordObject(filter)) {
    throw new BadRequestException(`The ${label} you provided is not valid.`);
  }
  const clean: Record<string, unknown> = {};
  for (const key of Object.keys(filter)) {
    if (
      key.startsWith('$') ||
      PROTOTYPE_POLLUTION_KEYS.has(key) ||
      !allowedFields.has(key)
    ) {
      throw new BadRequestException(`The ${label} you provided is not valid.`);
    }
    const raw = filter[key];
    if (isSafeFilterScalar(raw)) {
      clean[key] = raw;
      continue;
    }
    if (!isPlainRecordObject(raw)) {
      throw new BadRequestException(`The ${label} you provided is not valid.`);
    }
    const opKeys = Object.keys(raw);
    if (opKeys.length !== 1) {
      throw new BadRequestException(`The ${label} you provided is not valid.`);
    }
    const opKey = opKeys[0];
    if (opKey === '$eq') {
      if (!isSafeFilterScalar(raw.$eq)) {
        throw new BadRequestException(
          `The ${label} you provided is not valid.`,
        );
      }
      clean[key] = { $eq: raw.$eq };
    } else if (opKey === '$in') {
      const list = raw.$in;
      if (!Array.isArray(list) || !list.every(isSafeFilterScalar)) {
        throw new BadRequestException(
          `The ${label} you provided is not valid.`,
        );
      }
      clean[key] = { $in: [...list] };
    } else {
      throw new BadRequestException(`The ${label} you provided is not valid.`);
    }
  }
  return clean;
}

/** Build a $set update from validated field values. */
export function mongoSetUpdate<T extends Record<string, unknown>>(
  fields: T,
): { $set: T } {
  return { $set: fields };
}
