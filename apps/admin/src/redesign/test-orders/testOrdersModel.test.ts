import { describe, expect, it } from "vitest";

import type { TrackingTestOrder } from "@/lib/api/trackingTestOrdersApi";

import {
  checkDraft,
  countScope,
  emptyDraft,
  loggedWords,
  partnerRecordChange,
  resultTone,
  shopSubWords,
  type TestOrderDraft,
  unreadSentence,
} from "./testOrdersModel";

const ROW: TrackingTestOrder = {
  id: "t1",
  testedAt: "2026-12-03T05:00:00.000Z",
  platform: "android",
  appVersion: "1.0.12 (49)",
  device: null,
  shopName: "Lazada TH",
  offerId: null,
  orderNumber: null,
  result: "waiting",
  conversionId: "90512233",
  note: null,
  recordedBy: "ploy.k",
  resultUpdatedAt: null,
  resultUpdatedBy: null,
};

function draft(over: Partial<TestOrderDraft>): TestOrderDraft {
  return {
    ...emptyDraft(new Date(2026, 11, 3, 9, 5)),
    appVersion: "1.0.12 (49)",
    shopName: "Lazada TH",
    ...over,
  };
}

describe("testOrdersModel", () => {
  it("emptyDraft reads today and now on the admin's own clock", () => {
    const d = emptyDraft(new Date(2026, 0, 2, 7, 4));
    expect(d.date).toBe("2026-01-02");
    expect(d.time).toBe("07:04");
  });

  it("checkDraft sends the instant typed, trimmed fields and a whole offer id", () => {
    const check = checkDraft(
      draft({ shopName: "  Lazada TH ", offerId: " 1452 " }),
    );
    expect(check.ok).toBe(true);
    if (!check.ok) return;
    expect(check.input.testedAt).toBe(
      new Date(2026, 11, 3, 9, 5).toISOString(),
    );
    expect(check.input.shopName).toBe("Lazada TH");
    expect(check.input.offerId).toBe(1452);
  });

  it.each([
    [{ date: "" }, "date"],
    [{ time: "" }, "time"],
    [{ appVersion: "" }, "appVersion"],
    [{ appVersion: "-1.0" }, "appVersion"],
    [{ shopName: "   " }, "shopName"],
    [{ shopName: "x".repeat(121) }, "shopName"],
    [{ offerId: "0" }, "offerId"],
    [{ offerId: "1.5" }, "offerId"],
    [{ device: "x".repeat(81) }, "device"],
    [{ orderNumber: "x".repeat(65) }, "orderNumber"],
    [{ note: "x".repeat(501) }, "note"],
  ] as const)("checkDraft refuses %o on %s", (over, field) => {
    const check = checkDraft(draft(over));
    expect(check.ok).toBe(false);
    if (check.ok) return;
    expect(check.field).toBe(field);
  });

  it("partnerRecordChange: keep, set, clear or refuse", () => {
    expect(partnerRecordChange(ROW, " 90512233 ")).toEqual({ kind: "keep" });
    expect(partnerRecordChange(ROW, "")).toEqual({ kind: "clear" });
    expect(partnerRecordChange(ROW, "42")).toEqual({ kind: "set", id: "42" });
    expect(partnerRecordChange(ROW, "1".repeat(17))).toEqual({
      kind: "invalid",
    });
    expect(partnerRecordChange({ ...ROW, conversionId: null }, "")).toEqual({
      kind: "keep",
    });
  });

  it("resultTone: amber waiting, green tracked, red not tracked", () => {
    expect(resultTone("waiting")).toBe("warning");
    expect(resultTone("tracked")).toBe("positive");
    expect(resultTone("not_tracked")).toBe("danger");
  });

  it("shopSubWords joins the offer and the note, or gives null", () => {
    expect(shopSubWords(ROW)).toBeNull();
    expect(shopSubWords({ ...ROW, offerId: 7, note: "Release" })).toBe(
      "Offer 7 · Release",
    );
  });

  it("says when the counts are only the newest the API sent", () => {
    expect(countScope(1)).toBe("In all 1 logged test order.");
    expect(countScope(100)).toBe("In the 100 most recent test orders.");
    expect(loggedWords(26)).toBe("26 logged");
    expect(loggedWords(100)).toBe("100 most recent");
  });

  it("never counts a row it could not read as logged", () => {
    expect(countScope(2, 3)).toBe(
      "In 2 of the 3 logged test orders. 1 could not be read.",
    );
    expect(countScope(98, 100)).toBe(
      "In 98 of the 100 most recent test orders. 2 could not be read.",
    );
    expect(loggedWords(2, 3)).toBe("2 of 3 logged");
    expect(loggedWords(98, 100)).toBe("98 of 100 most recent");
  });

  it("says plainly how many rows could not be read", () => {
    expect(unreadSentence(3, 3)).toBeNull();
    expect(unreadSentence(100, 100)).toBeNull();
    expect(unreadSentence(2, 3)).toBe(
      "Showing 2 of the 3 logged test orders. 1 could not be read.",
    );
    expect(unreadSentence(98, 100)).toBe(
      "Showing 98 of the 100 most recent test orders. 2 could not be read.",
    );
    expect(unreadSentence(0, 100)).toBe(
      "None of the 100 most recent test orders could be read.",
    );
    expect(unreadSentence(0, 3)).toBe(
      "None of the 3 logged test orders could be read.",
    );
    expect(unreadSentence(0, 1)).toBe(
      "The 1 logged test order could not be read.",
    );
  });
});
