import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { MESSAGES, translateCopy } from "@mobile/i18n/messages";
import { toastErrorMessages } from "@mobile/i18n/toastMessages";

/*
 * UX-11-AC01/UX-05-AC01 — GoGoLink failure toasts must read in the active
 * locale. Both entry points (home hero, dedicated sheet) share the remedy
 * verdict; the shared verdict is worthless if one entry announces it in
 * hard-coded English.
 */
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel: string) => fs.readFileSync(path.join(root, rel), "utf8");

const GOLINK_ENTRIES = [
  "screens/CustomerHomeScreen.tsx",
  "screens/CustomerGoLinkScreen.tsx",
] as const;

describe("GoGoLink failure toasts (UX-11-AC01)", () => {
  it.each([...GOLINK_ENTRIES])("%s has no hard-coded toast literals", (file) => {
    // Multiline-aware: the call paren and the literal may sit on different lines.
    const literals = read(file).match(/showToast\(\s*"[A-Za-z][^"]*"/g) ?? [];
    expect(literals).toEqual([]);
  });

  it("both entries announce the same remedies through the catalog", () => {
    for (const file of GOLINK_ENTRIES) {
      const source = read(file);
      expect(source).toContain("goLinkFailureRemedy(outcome)");
      expect(source).toContain(
        'tc("Cashback isn\'t available for this shop\'s products yet.")',
      );
    }
  });

  /*
   * #3041 — both entries show `toastErrorMessages.maintenance` for the
   * maintenance remedy. That they show it is proven by rendering each entry
   * (customer-golink-v2.render.test.tsx for the sheet, legacy and v2;
   * customer-home.render.test.tsx for the hero banner). This pins the other
   * half: the shared string has a Thai and a Vietnamese overlay entry, so the
   * toast never falls back to English in those locales.
   */
  it("the maintenance toast copy has Thai and Vietnamese translations", () => {
    for (const locale of ["th", "vi"] as const) {
      const sentence = translateCopy(toastErrorMessages.maintenance, locale);
      expect(sentence).toBe(MESSAGES[locale].mobileMaintenanceBreak);
      expect(sentence).not.toBe(toastErrorMessages.maintenance);
    }
  });
});
