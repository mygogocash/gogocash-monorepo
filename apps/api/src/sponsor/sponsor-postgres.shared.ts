import { Types } from 'mongoose';

const OBJECT_ID_HEX = /^[0-9a-fA-F]{24}$/;
export const UTC_FORMAT = 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"';
const ISO_UTC_MS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

/** Validates and normalizes a 24-hex ObjectId string to lowercase. */
export function normalizeSponsorId(id: string, field = '_id'): string {
  if (typeof id !== 'string' || !OBJECT_ID_HEX.test(id)) {
    throw new Error(
      `Cast to ObjectId failed for value "${String(id)}" at path "${field}"`,
    );
  }
  return id.toLowerCase();
}

/** Generates a new 24-hex ObjectId string. */
export function newSponsorId(): string {
  return new Types.ObjectId().toHexString();
}

/** Parses a `to_char(... AT TIME ZONE 'UTC', ...)` string into a Date. */
export function toUtcDate(value: string): Date {
  return new Date(value);
}

/** Parses a nullable `exact_decimal` text value into a number. */
export function parseExactNumber(value: string | number | null): number | null {
  if (value === null || value === undefined) return null;
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isNaN(n) ? null : n;
}

/**
 * Restores plain JSONB records, reviving ISO-8601 UTC millisecond timestamps
 * to `Date` instances so mixed payloads match MongoDB's hydrated/plain objects.
 */
function reviveJsonValue(value: unknown): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') {
    return ISO_UTC_MS.test(value) ? new Date(value) : value;
  }
  if (value instanceof Date) return new Date(value.getTime());
  if (Array.isArray(value)) return value.map((item) => reviveJsonValue(item));
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = reviveJsonValue(v);
    }
    return out;
  }
  return value;
}

export function plainJsonRecord(
  value: unknown,
): Record<string, unknown> | null {
  if (value === null || value === undefined) return null;
  const parsed: unknown = typeof value === 'string' ? JSON.parse(value) : value;
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return null;
  }
  return reviveJsonValue(parsed) as Record<string, unknown>;
}
