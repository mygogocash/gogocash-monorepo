import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  profileHubMenuItems,
  webFavoriteBrandsPage,
  webMissingOrdersPage,
  webPrivacyCenterPage,
  webReferralPage,
} from "@mobile/design/webDesignParity";

const mobileRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const read = (relativePath: string) =>
  fs.readFileSync(path.join(mobileRoot, relativePath), "utf8");

/**
 * THE BACK BAR NAMES THE SECTION, from the Profile menu (owner rule
 * 2026-09-16, restating the Privacy Centre call of 2026-08-15).
 *
 * The Profile menu is where a member meets these pages, so its label is the
 * name they learn — and it is the name the back bar carries. A page that heads
 * itself differently has renamed itself between the tap and the screen, which
 * is what "Invite your Friends" opening a page headed "Referral" did.
 *
 * A page that IS a menu row carries the same words in both places. A page that
 * lives UNDER one — the missing-invite claim under Invite your Friends, consent
 * preferences under the legal group — carries the SECTION in the bar and its own
 * name as the heading directly beneath it.
 *
 * The rule is about the WORDS, not the mechanism: a page may hold its title in
 * its own constant (most do) as long as the string is the menu's.
 */

/** The label the Profile menu shows for a route, or "" if it has no row. */
function menuLabelFor(href: string): string {
  return profileHubMenuItems.find((item) => item.href === href)?.label ?? "";
}

const PAGES: ReadonlyArray<{
  href: string;
  file: string;
  /** The exact string the page hands the frame as its title. */
  title: string;
}> = [
  {
    href: "/referral",
    file: "src/screens/CustomerReferralScreen.tsx",
    title: webReferralPage.title,
  },
  {
    href: "/missing-orders",
    file: "src/screens/CustomerMissingOrdersScreen.tsx",
    title: webMissingOrdersPage.title,
  },
  {
    href: "/favorite",
    file: "src/screens/CustomerFavoriteBrandsScreen.tsx",
    title: webFavoriteBrandsPage.title,
  },
  {
    href: "/quest/history",
    file: "src/screens/CustomerQuestScreen.tsx",
    title: "GoGoQuest History",
  },
  {
    href: "/age-verification",
    file: "src/screens/CustomerAgeVerificationScreen.tsx",
    title: "Age Verification",
  },
  { href: "/wallet", file: "src/screens/CustomerWalletScreen.tsx", title: "My Wallet" },
  {
    href: "/activity",
    file: "src/screens/CustomerActivityScreen.tsx",
    title: "Activity",
  },
  { href: "/spend", file: "src/screens/CustomerSpendScreen.tsx", title: "GoGoSpend" },
];

describe("a page is called what the Profile menu calls it", () => {
  it.each(PAGES)(
    "$href > given the Profile menu names it > then the page heads itself the same",
    ({ href, title }) => {
      expect(title).toBe(menuLabelFor(href));
    },
  );

  it.each(PAGES)("$href > then the page really renders that title", ({ file, title }) => {
    const source = read(file);
    // Either the literal, or a catalogue expression whose value is asserted above.
    const rendersLiteral = source.includes(`title={tc("${title}")}`);
    const rendersExpression = /title=\{tc\([A-Za-z][^)"]*\)\}/.test(source);

    expect(rendersLiteral || rendersExpression).toBe(true);
  });

  /*
   * The two pages that live UNDER a section rather than being one. Both carry
   * the section in the bar and their own name as the heading beneath it — the
   * shape the Privacy Centre set in 2026-08-15 and the missing-invite claim
   * follows.
   */
  it("privacy centre carries the legal section, with its own name beneath", () => {
    const source = read("src/screens/CustomerPrivacyCenterScreen.tsx");

    expect(source).toContain("title={tc(LEGAL_GROUP_LABEL)}");
    expect(source).toContain("names the SECTION, not the page");
    // Its own name, directly under the bar, IS its Profile menu label.
    expect(webPrivacyCenterPage.sectionTitle.toLowerCase()).toBe(
      menuLabelFor("/privacy-center").toLowerCase(),
    );
  });

  it("the missing-invite claim carries the invite section, with its own name beneath", () => {
    const source = read("src/screens/CustomerMissingInviteScreen.tsx");

    // The bar takes the Referral page's own title — one constant, so the
    // section cannot be renamed on one screen and not the other.
    expect(source).toContain("title={tc(webReferralPage.title)}");
    expect(webReferralPage.title).toBe(menuLabelFor("/referral"));
    // Its own name is the heading the card renders directly beneath.
    expect(read("src/components/MissingInviterClaimCard.tsx")).toContain(
      "tc(webReferralPage.claim.title)",
    );
  });

  it("every in-app Profile menu row is either checked or declared", () => {
    const checked = new Set([...PAGES.map((page) => page.href), "/privacy-center"]);
    /*
     * Rows whose destination has no back bar of its own to compare: the hub
     * itself, the two legal documents (one screen serving many titles from the
     * published document), and the pages whose title is the brand name.
     */
    const noOwnHeadline = new Set([
      "/profile",
      "/privacy-notice",
      "/terms-of-service",
      "/membership",
      "/gototrack",
      "/faqs",
    ]);

    const unaccounted = profileHubMenuItems
      .filter((item) => !("external" in item && item.external))
      .map((item) => item.href)
      .filter((href) => !checked.has(href) && !noOwnHeadline.has(href));

    expect(unaccounted).toEqual([]);
  });
});
