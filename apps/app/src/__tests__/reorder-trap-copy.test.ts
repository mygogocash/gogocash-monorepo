import { describe, expect, it } from "vitest";

import { translateCopy } from "@mobile/i18n/messages";

/**
 * #1873 — the reorder trap notice on the Missing Orders screen.
 *
 * Translation is keyed by the ENGLISH text itself: `tc(english)` resolves Thai
 * by looking the English string up in the catalogue. So rewording this line
 * without adding the new English to `mobile-overlay.{en,th}.json` in the same
 * change is a silent translation deletion — `tc()` falls back to English, no
 * key error, no failing test, and a Thai member simply reads English on a
 * screen that exists to explain why they were not paid.
 *
 * This pins the resolution so that reword can never land unnoticed.
 */
const REORDER_TRAP_EN =
  "One visit from GoGoCash tracks one order. Before your next order, start from GoGoCash again, or it may not earn cashback.";

const GOLINK_PER_VISIT_EN =
  "This link tracks cashback for this visit only. Start from GoGoCash again every time you shop.";

describe("reorder trap notice copy", () => {
  it("resolves to Thai, not back to the English source", () => {
    const thai = translateCopy(REORDER_TRAP_EN, "th");

    expect(thai).not.toBe(REORDER_TRAP_EN);
    expect(thai).toBe(
      "เข้าร้านผ่าน GoGoCash 1 ครั้ง บันทึกเงินคืนได้ 1 คำสั่งซื้อ ก่อนสั่งซื้อครั้งถัดไป กรุณาเริ่มจาก GoGoCash อีกครั้ง ไม่เช่นนั้นอาจไม่ได้รับเงินคืน",
    );
  });

  it("resolves to Vietnamese, not back to the English source", () => {
    const vietnamese = translateCopy(REORDER_TRAP_EN, "vi");

    expect(vietnamese).not.toBe(REORDER_TRAP_EN);
    expect(vietnamese).toBe(
      "Mỗi lần vào cửa hàng từ GoGoCash chỉ ghi nhận một đơn hàng. Trước đơn hàng tiếp theo, hãy bắt đầu lại từ GoGoCash, nếu không đơn hàng có thể không được hoàn tiền.",
    );
  });

  it("keeps the English catalogue entry byte-identical to the rendered string", () => {
    // A drifted English entry resolves to nothing and reintroduces the silent
    // fallback this test exists to prevent.
    expect(translateCopy(REORDER_TRAP_EN, "en")).toBe(REORDER_TRAP_EN);
  });

  it("names GoGoCash in the Thai copy so the instruction stays actionable", () => {
    // The whole point is telling the member WHERE to start. A translation that
    // drops the brand name loses the only actionable part of the sentence.
    expect(translateCopy(REORDER_TRAP_EN, "th")).toContain("GoGoCash");
  });

  // The GoLink screen states the same rule at the other end of the journey —
  // as the member leaves for the shop, rather than after they were not paid.
  it("resolves the GoLink per-visit warning to Thai", () => {
    const thai = translateCopy(GOLINK_PER_VISIT_EN, "th");

    expect(thai).not.toBe(GOLINK_PER_VISIT_EN);
    expect(thai).toContain("GoGoCash");
  });

  it("keeps the GoLink English entry byte-identical to the rendered string", () => {
    expect(translateCopy(GOLINK_PER_VISIT_EN, "en")).toBe(GOLINK_PER_VISIT_EN);
  });
});
