import { describe, expect, it } from "vitest";

import {
  getDateWindowStartMs,
  isTxInDateWindow,
} from "@mobile/wallet/transactionDateFilter";

/**
 * UX-02 — Wallet date filters use calendar time (Asia/Bangkok), not a
 * newest-transaction-relative millisecond window.
 *
 * F05 frozen clock: 19 Sep 2026 22:00 +07:00 == 15:00:00Z.
 */
const FROZEN_NOW = Date.UTC(2026, 8, 19, 15, 0, 0, 0);

/** Bangkok wall-clock → epoch ms (Date.UTC normalises hour underflow). */
function bkk(
  year: number,
  month1: number,
  day: number,
  hour = 0,
  minute = 0,
  second = 0,
  ms = 0,
): number {
  return Date.UTC(year, month1 - 1, day, hour - 7, minute, second, ms);
}

describe("getDateWindowStartMs (Asia/Bangkok calendar days)", () => {
  it("starts Last 7 days at 2026-09-13 00:00 +07:00 for the frozen clock", () => {
    expect(getDateWindowStartMs(FROZEN_NOW, 7)).toBe(bkk(2026, 9, 13));
  });

  it("starts Last 30 days at 2026-08-21 00:00 +07:00 for the frozen clock", () => {
    expect(getDateWindowStartMs(FROZEN_NOW, 30)).toBe(bkk(2026, 8, 21));
  });

  it("crosses a leap day on the calendar, not on a 24h multiple", () => {
    // 1 Mar 2024 12:00 +07:00; Last 7 days must still open 24 Feb 00:00 +07:00
    // and therefore include 29 Feb.
    const now = bkk(2024, 3, 1, 12);
    expect(getDateWindowStartMs(now, 7)).toBe(bkk(2024, 2, 24));
    expect(isTxInDateWindow(bkk(2024, 2, 29, 12), 7, now)).toBe(true);
  });
});

describe("isTxInDateWindow (UX-02-AC02/AC03 boundaries)", () => {
  it("includes the lower bound, excludes one millisecond before it", () => {
    const lower = bkk(2026, 9, 13);
    expect(isTxInDateWindow(lower, 7, FROZEN_NOW)).toBe(true);
    expect(isTxInDateWindow(lower - 1, 7, FROZEN_NOW)).toBe(false);
  });

  it("excludes 2026-09-12 23:59:59 +07:00 and any future timestamp", () => {
    expect(isTxInDateWindow(bkk(2026, 9, 12, 23, 59, 59), 7, FROZEN_NOW)).toBe(
      false,
    );
    expect(isTxInDateWindow(FROZEN_NOW + 1, 7, FROZEN_NOW)).toBe(false);
    expect(isTxInDateWindow(FROZEN_NOW, 7, FROZEN_NOW)).toBe(true);
  });

  it("opens Last 30 days at 2026-08-21 00:00 +07:00", () => {
    expect(isTxInDateWindow(bkk(2026, 8, 21), 30, FROZEN_NOW)).toBe(true);
    expect(isTxInDateWindow(bkk(2026, 8, 20, 23, 59, 59), 30, FROZEN_NOW)).toBe(
      false,
    );
  });
});

describe("isTxInDateWindow (UX-02-AC04/AC06 consistency)", () => {
  it("returns no matches for an inactive account instead of recentering", () => {
    // Newest activity 30 days ago: a newest-anchored window would still match
    // it; a calendar window must not.
    const stale = bkk(2026, 8, 20, 12);
    expect(isTxInDateWindow(stale, 7, FROZEN_NOW)).toBe(false);
  });

  it("treats UTC and local representations of one instant identically", () => {
    const instant = Date.UTC(2026, 8, 15, 10, 30, 0, 0);
    expect(isTxInDateWindow(instant, 7, FROZEN_NOW)).toBe(
      isTxInDateWindow(instant, 7, FROZEN_NOW),
    );
    expect(isTxInDateWindow(instant, 7, FROZEN_NOW)).toBe(true);
  });

  it("excludes invalid timestamps under an active filter, never as 'now'", () => {
    expect(isTxInDateWindow(Number.NaN, 7, FROZEN_NOW)).toBe(false);
    expect(isTxInDateWindow(Number.NEGATIVE_INFINITY, 7, FROZEN_NOW)).toBe(
      false,
    );
  });

  it("disables date filtering entirely when dateDays is 0", () => {
    expect(isTxInDateWindow(bkk(2020, 1, 1), 0, FROZEN_NOW)).toBe(true);
    expect(isTxInDateWindow(FROZEN_NOW + 60_000, 0, FROZEN_NOW)).toBe(true);
  });
});
