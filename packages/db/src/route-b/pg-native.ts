// PG-native write helpers for the Route B spike (plan §4.2): real ObjectIds,
// millisecond times, Mongoose timestamps, and presence (missing ≠ null).
// The 12-byte layout matches bson ObjectId (4-byte second prefix + 8 random)
// so we do not take a @gogocash/data-model runtime dep on this spike.

import { randomBytes } from "node:crypto";

const MAX_SECONDS = 0xffffffff;

/** A 24-hex ObjectId whose timestamp prefix is `nowMs` floored to the second. */
export function newDocumentId(nowMs: number = Date.now()): string {
  const seconds = Math.floor(nowMs / 1000);
  if (!Number.isFinite(seconds) || seconds < 0 || seconds > MAX_SECONDS) {
    throw new RangeError(
      "newDocumentId: the time must fall in the unsigned 32-bit second range",
    );
  }
  const buf = Buffer.alloc(12);
  buf.writeUInt32BE(seconds, 0);
  randomBytes(8).copy(buf, 4);
  return buf.toString("hex");
}

/** JS Date already stores milliseconds; floor so sub-ms never enters a cell. */
function truncateToMillisDate(value: Date): Date {
  return new Date(Math.trunc(value.getTime()));
}

export function nowMillis(now: Date = new Date()): Date {
  return truncateToMillisDate(now);
}

/**
 * `_null_present` lists declared columns whose source value was an explicit
 * null. An unlisted NULL means missing. The BEFORE trigger drops a name once
 * the column becomes non-NULL.
 */
export function nullPresent(
  fields: Readonly<Record<string, unknown>>,
): string[] {
  const listed: string[] = [];
  for (const [name, value] of Object.entries(fields)) {
    if (value === null) listed.push(name);
  }
  return listed;
}
