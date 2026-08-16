import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { translateCopy } from "@mobile/i18n/messages";
import { LEGAL_GROUP_LABEL } from "@mobile/legal/legalNavigation";

const mobileRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const read = (relativePath: string) => readFileSync(resolve(mobileRoot, relativePath), "utf8");

/**
 * Owner call 2026-08-15: every page inside the legal group carries the GROUP's name
 * in its top bar — "GoGoCash Terms and Conditions" — not its own.
 *
 * The bar then says which SECTION the member is in, and the page says which page it
 * is, in its own heading below. On Terms and the Privacy Notice that also removes a
 * duplicate: the bar and the document's first heading used to read the same words.
 *
 * The page's own name still lives in `webTermsOfServicePage.title` and friends, which
 * keep labelling the article for assistive technology — only the BAR changed.
 */
const LEGAL_SECTION_SCREENS = [
  "src/screens/CustomerTermsOfServiceScreen.tsx",
  "src/screens/CustomerPrivacyNoticeScreen.tsx",
  "src/screens/CustomerLegalIndexScreen.tsx",
  "src/screens/CustomerPrivacyCenterScreen.tsx",
  // Already the group's own page; listed so the set stays whole.
  "src/screens/CustomerLegalTermsScreen.tsx",
] as const;

describe("legal section header", () => {
  it.each(LEGAL_SECTION_SCREENS)(
    "%s > given a page in the legal group > then its bar carries the group name",
    (file) => {
      const source = read(file);

      expect(source).toContain("LEGAL_GROUP_LABEL");
      expect(source).toMatch(/title=\{tc\(LEGAL_GROUP_LABEL\)\}/);
    },
  );

  it("group label > given a Thai member > then the shared header is translated", () => {
    // It was absent from every catalog, so all five pages showed a Thai member the
    // English words. tc() falls back silently — nothing errors, it just stays English.
    expect(LEGAL_GROUP_LABEL).toBe("GoGoCash Terms and Conditions");
    expect(translateCopy(LEGAL_GROUP_LABEL, "th")).not.toBe(LEGAL_GROUP_LABEL);
  });

  it("legal index > given the bar no longer names it > then the page still says what it is", () => {
    // The index has no document heading of its own, so with the group name in the bar
    // its title has to be restored inside the sheet — otherwise the page is nameless.
    const source = read("src/screens/CustomerLegalIndexScreen.tsx");

    expect(source).toMatch(/styles\.title/);
    expect(source).toMatch(/tc\(LEGAL_INDEX_TITLE\)/);
  });
});
