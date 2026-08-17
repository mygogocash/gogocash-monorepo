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
  "Cashback is only tracked when you start from GoGoCash. Reordering inside the shop's own app earns nothing.";

describe("reorder trap notice copy", () => {
  it("resolves to Thai, not back to the English source", () => {
    const thai = translateCopy(REORDER_TRAP_EN, "th");

    expect(thai).not.toBe(REORDER_TRAP_EN);
    expect(thai).toBe(
      "เงินคืนจะถูกบันทึกเมื่อคุณเริ่มจาก GoGoCash เท่านั้น การสั่งซื้อซ้ำในแอปของร้านค้าจะไม่ได้รับเงินคืน",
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
});
