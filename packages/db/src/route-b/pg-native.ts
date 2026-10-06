// PG-native write helpers for the Route B spike (plan §4.2): real ObjectIds,
// millisecond times, Mongoose timestamps, and presence (missing ≠ null).

import { newObjectId } from "@gogocash/data-model";

/** A 24-hex ObjectId whose timestamp prefix is `nowMs` floored to the second. */
export function newDocumentId(nowMs: number = Date.now()): string {
  return newObjectId(nowMs).toHexString();
}

/** JS Date already stores milliseconds; floor so sub-ms never enters a cell. */
export function truncateToMillisDate(value: Date): Date {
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
