import { describe, expect, it } from "vitest";

import { translateCopy } from "@mobile/i18n/messages";
import { webGoLinkFeature } from "@mobile/design/webDesignParity";

/*
 * Translation in the customer app is keyed by the ENGLISH STRING, not a stable
 * id (`EN_VALUE_TO_KEY` in i18n/messages.ts). So a new English string with no
 * catalog entry does not fail — `tc()` silently falls back to English and a
 * Thai or Vietnamese member reads English with nothing going red.
 *
 * These pin the strings added on 2026-09-03 for the GoGoLink paste box and the
 * Home search no-result state. If someone rewords the English without moving
 * th and vi in the same edit, this is what catches it.
 */
const NEW_COPY = [
  webGoLinkFeature.clipboardBlockedError,
  webGoLinkFeature.brandNameError,
  "Tap to paste your copied link",
  "No shops match “{query}” yet.",
  "We could not load search results. Check your connection and try again.",
  "Popular shops instead",
] as const;

describe("GoLink + search copy > translations exist for every new English string", () => {
  for (const english of NEW_COPY) {
    it(`translates to Thai: ${english.slice(0, 44)}`, () => {
      const th = translateCopy(english, "th");
      expect(th).not.toBe(english);
      expect(th.trim().length).toBeGreaterThan(0);
    });

    it(`translates to Vietnamese: ${english.slice(0, 44)}`, () => {
      const vi = translateCopy(english, "vi");
      expect(vi).not.toBe(english);
      expect(vi.trim().length).toBeGreaterThan(0);
    });
  }

  it("keeps the {query} placeholder in every locale so the typed word survives", () => {
    const english = "No shops match “{query}” yet.";
    for (const locale of ["th", "vi"] as const) {
      expect(translateCopy(english, locale)).toContain("{query}");
    }
  });
});
