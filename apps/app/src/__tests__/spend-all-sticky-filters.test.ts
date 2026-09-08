import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/*
 * #2526 — on /spend/all the month dropdown, All / Money in / Money out, and
 * the three totals used to live in the scrolling children. Changing month
 * after reading a busy list meant a round trip to the top.
 *
 * Only this page opts into the shell's stickyHeader. Every other page on
 * ProfileSubPageFrame keeps the existing scroll.
 */
const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");

function read(relativePath: string) {
  return fs.readFileSync(path.join(mobileRoot, relativePath), "utf8");
}

const SPEND_ALL = "src/screens/CustomerSpendAllScreen.tsx";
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
  "src/screens/CustomerSpendScreen.tsx",
  "src/screens/CustomerSpendImportScreen.tsx",
  "src/screens/CustomerCompareKitScreen.tsx",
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
    expect(source).toContain('["in", "Money in"]');
    expect(source).toContain('["out", "Money out"]');
    expect(source).toContain('tc("Left over")');
  });

  it("leaves every other frame page on the default scrolling header", () => {
    for (const file of OTHER_FRAME_PAGES) {
      expect(read(file), file).not.toContain("stickyHeader=");
    }
    // The frame itself declares the prop; it must not opt every page in.
    expect(read(FRAME)).not.toMatch(/stickyHeader=\{stickyHeader\s*\?\?\s*/);
  });
});
