import {
  SUPPORT_CHAT_CURSOR_MAX,
  SUPPORT_CHAT_PAGE_DEFAULT,
  SUPPORT_CHAT_PAGE_MAX,
} from '@gogocash/contracts';
import { BadRequestException } from '@nestjs/common';
import mongoose, { Types } from 'mongoose';

/**
 * Opaque keyset cursors for support lists (plan §5.3 "Cursor"):
 * `base64url(<epoch ms> + ":" + <ObjectId hex>)`, ordered by `(time, _id)`.
 * Anything that does not decode to exactly that shape is a 400, so a cursor
 * can never smuggle a query operator or another thread's id range.
 */

const CURSOR_CHARSET = /^[A-Za-z0-9_-]+$/;
const CURSOR_SHAPE = /^(\d{1,15}):([0-9a-f]{24})$/;
const LIMIT_SHAPE = /^\d{1,3}$/;

export type SupportCursor = { at: Date; id: Types.ObjectId };

function invalidSupportCursor(): BadRequestException {
  return new BadRequestException({
    statusCode: 400,
    code: 'INVALID_CURSOR',
    message: 'The page cursor is invalid.',
  });
}

export function encodeSupportCursor(
  at: Date,
  id: Types.ObjectId | string,
): string {
  return Buffer.from(`${at.getTime()}:${String(id)}`, 'utf8').toString(
    'base64url',
  );
}

export function decodeSupportCursor(raw: string): SupportCursor {
  if (
    typeof raw !== 'string' ||
    raw.length === 0 ||
    raw.length > SUPPORT_CHAT_CURSOR_MAX ||
    !CURSOR_CHARSET.test(raw)
  ) {
    throw invalidSupportCursor();
  }
  const match = CURSOR_SHAPE.exec(
    Buffer.from(raw, 'base64url').toString('utf8'),
  );
  if (!match) throw invalidSupportCursor();
  const ms = Number(match[1]);
  if (!Number.isSafeInteger(ms) || Number.isNaN(new Date(ms).getTime())) {
    throw invalidSupportCursor();
  }
  return { at: new Date(ms), id: new Types.ObjectId(match[2]) };
}

/**
 * Page size for `paged=1` reads: default 30, integer 1..50. Out of range is a
 * 400, never a silent clamp.
 */
export function parseSupportPageLimit(raw: string | undefined): number {
  if (raw === undefined || raw === '') return SUPPORT_CHAT_PAGE_DEFAULT;
  const value = LIMIT_SHAPE.test(raw) ? Number(raw) : NaN;
  if (!Number.isInteger(value) || value < 1 || value > SUPPORT_CHAT_PAGE_MAX) {
    throw new BadRequestException({
      statusCode: 400,
      code: 'INVALID_LIMIT',
      message: `limit must be an integer from 1 to ${SUPPORT_CHAT_PAGE_MAX}.`,
    });
  }
  return value;
}

/** Keyset predicate for a descending `(field, _id)` scan strictly older than the cursor. */
export function olderThanCursor(
  field: string,
  cursor: SupportCursor,
): Record<string, unknown> {
  return {
    $or: [
      { [field]: mongoose.trusted({ $lt: cursor.at }) },
      { [field]: cursor.at, _id: mongoose.trusted({ $lt: cursor.id }) },
    ],
  };
}
