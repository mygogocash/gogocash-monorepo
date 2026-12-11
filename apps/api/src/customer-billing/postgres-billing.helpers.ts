import { Types } from 'mongoose';

const OBJECT_ID_HEX = /^[0-9a-fA-F]{24}$/;
const UTC_FMT = `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`;

function isObjectIdLike(value: unknown): value is Types.ObjectId {
  return (
    value instanceof Types.ObjectId ||
    (typeof value === 'object' &&
      value !== null &&
      (value as { _bsontype?: unknown })._bsontype === 'ObjectId')
  );
}

export function isValidObjectIdHex(value: unknown): value is string {
  return typeof value === 'string' && OBJECT_ID_HEX.test(value);
}

export function normalizeObjectIdHex(value: unknown): string {
  if (isObjectIdLike(value)) return value.toHexString();
  if (isValidObjectIdHex(value)) return value.toLowerCase();
  throw new Error(`Invalid ObjectId hex: ${String(value)}`);
}

export function utcCol(col: string, alias: string = col): string {
  return `to_char(${col} AT TIME ZONE 'UTC', ${UTC_FMT}) AS ${alias}`;
}

export function decodeInstant(value: string | null): Date | undefined {
  if (value === null || value === undefined) return undefined;
  return new Date(value);
}

export function asIsoOrNull(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) {
      throw new Error('Invalid Date value');
    }
    return value.toISOString();
  }
  if (typeof value === 'string') {
    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) {
      throw new Error(`Invalid Date string: ${value}`);
    }
    return parsed.toISOString();
  }
  throw new Error('Timestamp must be a Date or ISO string');
}

export function encodeExactDecimal(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value === 'string') {
    if (value === 'NaN' || value === 'Infinity' || value === '-Infinity') {
      throw new Error(`Invalid exact_decimal value: ${value}`);
    }
    return value;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new Error(`Invalid exact_decimal number: ${String(value)}`);
    }
    return String(value);
  }
  throw new Error('exact_decimal must be a number or numeric string');
}
