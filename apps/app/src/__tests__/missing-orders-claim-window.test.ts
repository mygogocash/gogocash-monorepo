import { describe, expect, it } from "vitest";

import { translateCopy } from "@mobile/i18n/messages";

import {
  MISSING_ORDER_CLAIM_MAX_AGE_DAYS,
  MISSING_ORDER_PARTNER_DEADLINE_DAYS,
  earliestClaimablePurchaseDate,
  isClaimablePurchaseDate,
} from "@mobile/lib/missingOrdersClaimWindow";

/*
 * #1433 — the Missing Orders purchase-date picker opened on 1 Jan BE 2543,
 * roughly 26 years ago, and nothing stopped a claim being filed for it.
 *
 * The Buddhist-era calendar was NOT the cause: 1 Jan 2000 CE *is* 1 Jan 2543
 * BE, so the Thai locale was rendering a Gregorian default correctly. The
 * default came from the shared BirthDateField (`DEFAULT_DOB = 2000-01-01`),
 * which Missing Orders reuses verbatim — a sensible starting point for a date
 * of birth and a terrible one for a purchase made in the last few weeks.
 *
 * The window lives here so the picker's floor and the claim's validity are the
 * same number rather than two that can drift.
 */
describe("missing orders claim window (#1433)", () => {
  const NOW = new Date("2026-08-03T12:00:00.000Z");

  // #3115 (owner decision 2 Oct 2026): filing closes on day 85, five days
  // before Involve's own 90-day limit, so the team can still send the claim.
  // Pinned against apps/api/src/offer/missing-order-claim-window.ts.
  it("#3115 > given the claim window > then filing closes on day 85, before the partner's 90-day limit", () => {
    expect(MISSING_ORDER_CLAIM_MAX_AGE_DAYS).toBe(85);
    expect(MISSING_ORDER_PARTNER_DEADLINE_DAYS).toBe(90);
  });

  it("#3115 > given a purchase 86 days ago > then it is refused", () => {
    const day86 = new Date(NOW.getTime() - 86 * 24 * 60 * 60 * 1000);
    expect(isClaimablePurchaseDate(day86, NOW)).toBe(false);
  });

  it("#1433 > given today > then the earliest claimable purchase is the window ago", () => {
    const earliest = earliestClaimablePurchaseDate(NOW);
    const days = Math.round(
      (NOW.getTime() - earliest.getTime()) / (24 * 60 * 60 * 1000),
    );

    expect(days).toBe(MISSING_ORDER_CLAIM_MAX_AGE_DAYS);
  });

  it("#1433 > given a recent purchase > then it is claimable", () => {
    const yesterday = new Date(NOW.getTime() - 24 * 60 * 60 * 1000);
    expect(isClaimablePurchaseDate(yesterday, NOW)).toBe(true);
    expect(isClaimablePurchaseDate(NOW, NOW)).toBe(true);
  });

  it("#1433 > given the 1 Jan 2543 BE default > then it is refused", () => {
    // 2543 BE === 2000 CE — the exact date the picker used to open on.
    expect(isClaimablePurchaseDate(new Date(2000, 0, 1), NOW)).toBe(false);
  });

  it("#1433 > given a purchase just outside the window > then it is refused", () => {
    const tooOld = new Date(
      NOW.getTime() - (MISSING_ORDER_CLAIM_MAX_AGE_DAYS + 1) * 24 * 60 * 60 * 1000,
    );
    expect(isClaimablePurchaseDate(tooOld, NOW)).toBe(false);
  });

  /*
   * A future purchase date is not a missing order, it is a typo or a probe.
   * The picker already caps at today via `maxToday`; the predicate has to agree
   * or the server would accept what the UI refuses to offer.
   */
  it("#1433 > given a future purchase date > then it is refused", () => {
    const tomorrow = new Date(NOW.getTime() + 24 * 60 * 60 * 1000);
    expect(isClaimablePurchaseDate(tomorrow, NOW)).toBe(false);
  });

  it("#1433 > given an unparseable date > then it is refused rather than defaulting open", () => {
    expect(isClaimablePurchaseDate(new Date("nonsense"), NOW)).toBe(false);
  });
});

describe("missing orders claim copy (#3115)", () => {
  it.each([
    ["Submit within 85 days of purchase.", "ส่งคำขอภายใน 85 วันหลังการซื้อ", "Gửi trong vòng 85 ngày kể từ khi mua."],
    ["Claims must be submitted within 85 days of purchase.", "ต้องส่งเคลมภายใน 85 วันนับจากวันซื้อ", "Yêu cầu phải được gửi trong vòng 85 ngày kể từ ngày mua."],
    ["Send within 85 days of purchase", "ส่งคำขอภายใน 85 วันหลังการซื้อ", "Gửi trong vòng 85 ngày kể từ khi mua"],
    ["Report 3 days after purchase, within 85 days", "แจ้งได้หลังซื้อ 3 วัน และภายใน 85 วัน", "Báo sau 3 ngày kể từ khi mua, trong vòng 85 ngày"],
    ["Submitted", "ส่งแล้ว", "Đã gửi"],
    ["Reviewing", "กำลังตรวจสอบ", "Đang xem xét"],
    ["Confirmed", "ยืนยันแล้ว", "Đã xác nhận"],
    ["Rejected", "ปฏิเสธ", "Bị từ chối"],
    ["Confirmed or rejected", "ยืนยัน หรือ ปฏิเสธ", "Được xác nhận hoặc bị từ chối"],
  ])("%s > reads in Thai and Vietnamese", (english, thai, vietnamese) => {
    expect(translateCopy(english, "th")).toBe(thai);
    expect(translateCopy(english, "vi")).toBe(vietnamese);
  });
});
