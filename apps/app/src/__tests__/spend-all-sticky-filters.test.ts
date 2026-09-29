import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { readSourceWithSplitModules } from "../test-support/splitScreenSources";

/*
 * #2526 — on /spend/all the month dropdown, All / Income / Expense, and
 * the three totals used to live in the scrolling children. Changing month
 * after reading a busy list meant a round trip to the top.
 *
 * The allowlist below is the guard: `stickyHeader` pins content above the
 * scroller, and a page that takes it without a reason costs every member the
 * height of whatever it pinned. Three GoGoSpend pages now hold one, each for a
 * stated reason; every other frame page keeps the existing scroll.
 */
const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");

function read(relativePath: string) {
  return fs.readFileSync(path.join(mobileRoot, relativePath), "utf8");
}

const SPEND_ALL = "src/screens/CustomerSpendAllScreen.tsx";

/*
 * The other two GoGoSpend screens pin the section strip, and must: it is the
 * only way between Overview, Records and Add, so a strip that scrolled away
 * would strand a member halfway down a long list with no way across. They are
 * listed here rather than in OTHER_FRAME_PAGES so the guard still fails if a
 * fourth page helps itself to the slot without a reason.
 */
const SPEND_SECTION_PAGES = [
  "src/screens/CustomerSpendScreen.tsx",
  "src/screens/CustomerSpendImportScreen.tsx",
] as const;
const FRAME = "src/components/ProfileSubPageFrame.tsx";

const OTHER_FRAME_PAGES = [
  "src/screens/CustomerProfileDetailScreen.tsx",
  "src/screens/CustomerProfileLinkEmailScreen.tsx",
  "src/screens/CustomerCreditScoreScreen.tsx",
  "src/screens/CustomerWithdrawMethodScreen.tsx",
  "src/screens/CustomerMissingOrdersScreen.tsx",
  "src/screens/CustomerWalletScreen.tsx",
  "src/screens/CustomerMoneyActionScreen.tsx",
  "src/screens/CustomerAccountSettingsScreen.tsx",
  "src/screens/CustomerFavoriteBrandsScreen.tsx",
  "src/screens/CustomerQuestScreen.tsx",
  "src/screens/CustomerAgeVerificationScreen.tsx",
  "src/screens/CustomerLegalTermsScreen.tsx",
  "src/screens/CustomerPrivacyCenterScreen.tsx",
  "src/screens/CustomerReferralScreen.tsx",
  "src/screens/CustomerFaqsScreen.tsx",
  "src/screens/CustomerWalletCouponsScreen.tsx",
] as const;

describe("GoGoSpend records — sticky month and direction filters (#2526)", () => {
  const source = read(SPEND_ALL);

  it("hands the filter block to the frame as stickyHeader, not as scrolling children", () => {
    expect(source).toContain("stickyHeader=");
    expect(source).toContain("styles.filterCard");

    const frameOpen = source.indexOf("<ProfileSubPageFrame");
    const frameClose = source.indexOf("</ProfileSubPageFrame>");
    expect(frameOpen).toBeGreaterThan(-1);
    expect(frameClose).toBeGreaterThan(frameOpen);

    const openingTag = source.slice(
      frameOpen,
      source.indexOf(">", frameOpen + "<ProfileSubPageFrame".length) + 1,
    );
    expect(openingTag).toContain("stickyHeader=");

    const scrollingChildren = source.slice(
      source.indexOf(">", frameOpen + "<ProfileSubPageFrame".length) + 1,
      frameClose,
    );
    expect(scrollingChildren).not.toContain("styles.filterCard");
    expect(scrollingChildren).toContain("visibleRows");
  });

  it("keeps the signed-off filter controls: month, direction, three totals", () => {
    expect(source).toContain("spendMonthLabel");
    expect(source).toContain('["all", "All"]');
    // Renamed from "Money in" / "Money out" on the owner's call 2026-09-11 so
    // the filters and the add panel share one vocabulary.
    expect(source).toContain('["in", "Income"]');
    expect(source).toContain('["out", "Expense"]');
    expect(source).toContain('tc("Left over")');
  });

  it("pins the section strip on the other two GoGoSpend pages", () => {
    for (const file of SPEND_SECTION_PAGES) {
      const source = read(file);
      expect(source, file).toContain("stickyHeader=");
      expect(source, file).toContain("SpendSectionTabs");
    }
  });

  it("keeps the records page's filters pinned alongside the strip", () => {
    // #2526's filters must not have been displaced by the strip that joined them.
    const source = read(SPEND_ALL);
    expect(source).toContain("<SpendSectionTabs active=\"records\" />");
    expect(source).toContain("{filterSection}");
  });

  it("leaves every other frame page on the default scrolling header", () => {
    for (const file of OTHER_FRAME_PAGES) {
      // A split screen is read with its extracted modules.
      expect(readSourceWithSplitModules(mobileRoot, file), file).not.toContain("stickyHeader=");
    }
    // The frame itself declares the prop; it must not opt every page in.
    expect(read(FRAME)).not.toMatch(/stickyHeader=\{stickyHeader\s*\?\?\s*/);
  });
});
