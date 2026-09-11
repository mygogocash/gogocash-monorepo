import { describe, expect, it } from "vitest";

import { translateCopy } from "@mobile/i18n/messages";

/*
 * Translation is keyed by the English text itself, so a reworded string has no
 * catalog key, `tc()` falls back to English, and NOTHING FAILS — a Thai member
 * just silently reads English. These assertions are the only thing that turns
 * that silence into a red test.
 *
 * Covers the strings added with the section strip and with the honest-states
 * fix (`1be840dd`), whose copy shipped untranslated.
 */
const SPEND_SECTION_COPY = [
  "Overview",
  "Records",
  "Add",
  "We could not load this month",
  "Your records are safe. This is a connection problem, not an empty month.",
  "Cashback this month",
  "Purchases that could have earned cashback",
  "Add a transaction",
] as const;

describe("GoGoSpend section copy is translated, not just written", () => {
  it.each(SPEND_SECTION_COPY)("translates %j into Thai", (english) => {
    const thai = translateCopy(english, "th");
    expect(thai).not.toBe(english);
    expect(thai.trim()).not.toBe("");
  });

  it.each(SPEND_SECTION_COPY)("translates %j into Vietnamese", (english) => {
    const vietnamese = translateCopy(english, "vi");
    expect(vietnamese).not.toBe(english);
    expect(vietnamese.trim()).not.toBe("");
  });

  it("leaves English alone", () => {
    for (const english of SPEND_SECTION_COPY) {
      expect(translateCopy(english, "en")).toBe(english);
    }
  });
});
