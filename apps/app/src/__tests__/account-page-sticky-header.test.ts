import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/*
 * #2526 — GoGoSpend records. Month / direction filters live at the top of a
 * long list, and the shell owns the only page ScrollView. Pinning a child
 * above that scroller is a new opt-in on AccountPageShell, not a CSS sticky
 * inside children: react-native-web's ScrollView sets translateZ(0) and
 * becomes the containing block for position:fixed / sticky descendants.
 *
 * Default is nothing, so the other ~45 shell screens stay untouched.
 */
const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");

function readMobileFile(relativePath: string) {
  return fs.readFileSync(path.join(mobileRoot, relativePath), "utf8");
}

const SHELL_FILE = "src/components/AccountPageShell.tsx";

describe("AccountPageShell stickyHeader (#2526)", () => {
  const shell = readMobileFile(SHELL_FILE);

  it("is an opt-in slot, defaulting to nothing", () => {
    expect(shell).toMatch(/stickyHeader\?: ReactNode;/);
    // Required props stay required. A default of a real node would pin chrome
    // onto every account page.
    expect(shell).not.toMatch(/stickyHeader\s*=\s*[^?]/);
  });

  it("renders as a sibling of the page ScrollView, never inside it", () => {
    const viewport = shell.indexOf("styles.viewport");
    const scrollOpen = shell.indexOf("<ScrollView", viewport);
    const scrollClose = shell.indexOf("</ScrollView>", scrollOpen);
    const overlay = shell.lastIndexOf("{overlay}");

    expect(scrollOpen).toBeGreaterThan(-1);
    expect(scrollClose).toBeGreaterThan(scrollOpen);

    const slot = shell.indexOf("{stickyHeader}", viewport);
    expect(slot).toBeGreaterThan(-1);
    expect(slot).toBeLessThan(scrollOpen);
    expect(overlay).toBeGreaterThan(scrollClose);

    const insideScroll = shell.slice(scrollOpen, scrollClose);
    expect(insideScroll).not.toContain("{stickyHeader}");
    expect(shell).toContain('testID="account-page-sticky-header"');
  });

  it("documents the RN-web containing-block trap so the slot is not folded into children", () => {
    expect(shell).toContain("Chrome pinned above the page scroller");
    expect(shell).toMatch(
      /Chrome pinned above the page scroller[\s\S]+transform: translateZ\(0\)/,
    );
  });
});

/*
 * Moved from spend-all-sticky-filters.test.ts when the GoGoSpend tracker left
 * the member app (#6834). Its three pages were the only ones that pinned a
 * header, each for a stated reason. A page that takes the slot costs every
 * member the height of whatever it pins, so the frame pages keep the default
 * scrolling header until one is listed here with its reason.
 */
const FRAME_FILE = "src/components/ProfileSubPageFrame.tsx";
const FRAME_PAGES = [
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

describe("ProfileSubPageFrame pages keep the scrolling header", () => {
  it("leaves every frame page on the default scrolling header", () => {
    for (const file of FRAME_PAGES) {
      expect(readMobileFile(file), file).not.toContain("stickyHeader=");
    }
    // The frame itself declares the prop; it must not opt every page in.
    expect(readMobileFile(FRAME_FILE)).not.toMatch(
      /stickyHeader=\{stickyHeader\s*\?\?\s*/,
    );
  });
});
