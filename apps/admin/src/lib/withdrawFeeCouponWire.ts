/**
 * What both withdraw fee coupon pages send (#5157): the classic
 * `components/coupon/WithdrawFeeCouponTable` and the redesign
 * `redesign/fee-coupons`.
 *
 * Date boxes are Bangkok days. A coupon typed as 01/11 to 30/11 runs from
 * 00:00 on 1 Nov to the last millisecond of 30 Nov, Bangkok time. The API
 * stores the instants as sent, and its fee engine refuses a coupon only when
 * `now > end_at` (`apps/api/src/withdraw/resolve-withdraw-fee.ts`), so the
 * whole last day counts. Asia/Bangkok is a fixed UTC+07:00; nothing here reads
 * the host time zone.
 *
 * An edit sends only the keys whose value changed, so a stale form cannot undo
 * another admin's change, and a coupon saved on UTC days keeps its window
 * until someone changes a date box.
 */
import { BANGKOK_UTC_OFFSET_MS, bangkokDayKey } from "@gogocash/contracts";

const DAY_MS = 86_400_000;
const DAY_BOX = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Epoch ms of 00:00 Bangkok on a `YYYY-MM-DD` box, or NaN. */
function bangkokDayStartMs(day: string): number {
  const match = DAY_BOX.exec(day);
  if (!match) return Number.NaN;
  const start =
    Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])) -
    BANGKOK_UTC_OFFSET_MS;
  // Date.UTC rolls 2026-02-30 into March; refuse it instead.
  return bangkokDayKey(start) === day ? start : Number.NaN;
}

/**
 * The instant a Bangkok day starts: `2026-11-01` gives
 * `2026-10-31T17:00:00.000Z`. An empty or invalid box throws a RangeError,
 * as the `toISOString` call this replaces did.
 */
export function feeCouponStartAt(day: string): string {
  return new Date(bangkokDayStartMs(day)).toISOString();
}

/**
 * The last millisecond of a Bangkok day: `2026-11-30` gives
 * `2026-11-30T16:59:59.999Z`. An empty or invalid box throws a RangeError.
 */
export function feeCouponEndAt(day: string): string {
  return new Date(bangkokDayStartMs(day) + DAY_MS - 1).toISOString();
}

/** The Bangkok day an instant falls on, for a date box ("" if not a date). */
export function feeCouponDayOf(instant: Date | number | string): string {
  const ms = typeof instant === "string" ? Date.parse(instant) : instant;
  return bangkokDayKey(ms) ?? "";
}

/**
 * The keys of `next` whose value differs from `before`: an edit's PATCH body.
 * Build both sides with the same form-to-body function, so an untouched box
 * compares equal. A key whose next value is undefined is left out, as JSON
 * would drop it.
 */
export function changedFeeCouponFields<
  T extends Record<string, string | number | boolean | undefined>,
>(next: T, before: T): Partial<T> {
  const body: Partial<T> = {};
  for (const key of Object.keys(next) as (keyof T)[]) {
    if (next[key] !== undefined && next[key] !== before[key]) {
      body[key] = next[key];
    }
  }
  return body;
}
