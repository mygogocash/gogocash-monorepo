import { describe, expect, it } from "vitest";

import { EN_VALUE_TO_KEY, MESSAGES } from "@mobile/i18n/messages";

/*
 * `tc()` resolves Thai by looking the ENGLISH string up in the catalog, so a missing entry
 * is silent: the Thai member simply reads English, and nothing fails anywhere. Every
 * string the filter toolbar and the claim list put on screen is checked here by hand.
 *
 * "All time" is the oldest of these — it has been the Date Range default on My Wallet all
 * along, in English, to every Thai member. It came to light when the toolbar was extracted
 * for the claim list on 2026-08-14.
 */
const REQUIRED_THAI: readonly (readonly [string, string])[] = [
  // The Date Range option that has never had a translation.
  ["All time", "ทุกช่วงเวลา"],
  // The claim list's page controls.
  ["Claim pages", "หน้ารายการเคลม"],
  ["Page {page} of {pageCount} · {total} claims", "หน้า {page} จาก {pageCount} · {total} รายการ"],
  // The filtered-to-nothing state. Distinct from "no claims yet", which would be a lie to
  // a member who has fifty-two claims and mistyped a search.
  ["No claims match", "ไม่พบรายการที่ตรงกัน"],
  [
    "Try a different word, status or date range.",
    "ลองเปลี่ยนคำค้นหา สถานะ หรือช่วงวันที่",
  ],
  // The claim list's own heading — English to Thai members before 2026-08-14.
  ["Your missing conversions", "รายการเคลมของคุณ"],
  [
    "Track the support status of claims submitted from your account.",
    "ติดตามสถานะการตรวจสอบเคลมที่ส่งจากบัญชีของคุณ",
  ],
];

/*
 * Favorite Brands gained the same search bar on 2026-08-14. Its filtered-empty state is
 * new; the two beneath it are not — "No saved brands yet" and its invitation have been
 * English to Thai members since the section was built, and only came to light because the
 * search sits directly above them.
 */
const REQUIRED_THAI_FAVORITES: readonly (readonly [string, string])[] = [
  ["No brands match", "ไม่พบแบรนด์ที่ตรงกัน"],
  ["Try a different brand name.", "ลองค้นหาด้วยชื่อแบรนด์อื่น"],
  ["No saved brands yet", "ยังไม่มีแบรนด์ที่บันทึกไว้"],
  [
    "Tap the heart on a brand to save it here for quick access.",
    "แตะรูปหัวใจบนแบรนด์เพื่อบันทึกไว้ที่นี่ สำหรับเข้าถึงได้รวดเร็ว",
  ],
];

describe("favorite-brands search > every string reaches Thai", () => {
  it.each(REQUIRED_THAI_FAVORITES)("%s", (english, thai) => {
    const key = EN_VALUE_TO_KEY.get(english);

    expect(key, `"${english}" is not in the catalog at all`).toBeDefined();
    expect(MESSAGES.th[key!]).toBe(thai);
  });
});

describe("claim-list filters > every string reaches Thai", () => {
  it.each(REQUIRED_THAI)("%s", (english, thai) => {
    const key = EN_VALUE_TO_KEY.get(english);

    expect(key, `"${english}" is not in the catalog at all`).toBeDefined();
    expect(MESSAGES.th[key!]).toBe(thai);
  });

  it("the page summary keeps its placeholders in Thai", () => {
    // A translation that dropped {total} would render a summary with no count in it —
    // the one number the toolbar exists to show.
    const key = EN_VALUE_TO_KEY.get(
      "Page {page} of {pageCount} · {total} claims",
    );
    const thai = MESSAGES.th[key!];

    for (const placeholder of ["{page}", "{pageCount}", "{total}"]) {
      expect(thai).toContain(placeholder);
    }
  });
});
