import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/*
 * Founder call 2026-08-14: one locked look for every section header in the app.
 *
 * The reference is "My withdrawal methods" on the Withdraw Method page, measured in the
 * browser at 22 / 600 / 31 and #102217. Every other page had invented its own: sizes ran
 * 16 to 26, weights 500 to 800, and the colour was variously `colors.ink`, `colors.accent`
 * or one of two near-black greens (#102217 and #103522). Two headers on the SAME page could
 * differ, so the app read as several products stitched together.
 *
 * WHY A SHARED HELPER RATHER THAN 31 COPIES OF THE SAME FIVE LINES: a copied constant drifts
 * the moment someone edits one page, and drift is exactly what this lock exists to end. The
 * helper is the single place the founder's next change lands.
 *
 * ROLLED OUT ONE AREA AT A TIME: this list is the screens converted so far. A screen that
 * adopts the lock later ADDS itself here, the same way `subpage-content-rhythm` grows its
 * page registry — so the list stays exhaustive for what has actually landed.
 *
 * The layout a header needs for ITS OWN row — `flex: 1`, `minWidth: 0`, `textAlign` — stays
 * at the call site as an override. Those are not part of the look; they are how a particular
 * row packs, and folding them into the lock would push one page's layout onto all of them.
 */
const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");
const read = (rel: string) => fs.readFileSync(path.join(mobileRoot, "src", rel), "utf8");

const HELPER = "theme/sectionHeader.ts";

/*
 * Every section header in the app, verified one by one against its JSX: each of these labels
 * a GROUP OF CONTENT on a page. Page titles, top-bar titles, card and row titles, form
 * titles, empty-state titles, and the headings inside overlays, banners and gates are all
 * deliberately absent — they are different jobs and locking them to a section header's size
 * would flatten the page's hierarchy.
 */
const LOCKED: ReadonlyArray<readonly [string, string]> = [
  ["components/AppearanceSection.tsx", "sectionTitle"],
  ["components/LanguageRegionSection.tsx", "sectionTitle"],
  ["components/NavigationBarSection.tsx", "sectionTitle"],
  // "Personal Information" — the reference page's own heading, and the one two Missing
  // Orders headings were size-matched to by an earlier founder call. Locking it keeps that
  // match intact rather than leaving it 24 while its partners moved to 22.
  ["components/ProfileInfoPanel.tsx", "infoTitle"],
  ["components/ProfileInfoPanel.tsx", "regionHeading"],
  ["components/ProfileInfoPanel.tsx", "socialHeading"],
  ["components/shop/ShopCouponDeals.tsx", "sectionTitle"],
  ["gototrack/GoGoTrackPermissionGrantSection.tsx", "sectionTitle"],
  ["screens/CustomerAccountSettingsScreen.tsx", "sectionTitle"],
  ["screens/CustomerAccountSetupScreen.tsx", "sectionTitle"],
  ["screens/CustomerCategoryDetailScreen.tsx", "categoryHeading"],
  ["screens/CustomerCreditScoreScreen.tsx", "benefitsTitle"],
  ["screens/CustomerCreditScoreScreen.tsx", "breakdownTitle"],
  ["screens/CustomerFavoriteBrandsScreen.tsx", "sectionTitle"],
  ["screens/CustomerGoGoTrackScreen.tsx", "sectionTitle"],
  ["screens/CustomerGoLinkScreen.tsx", "sectionTitle"],
  ["screens/CustomerMembershipScreen.tsx", "sectionTitle"],
  ["screens/CustomerMissingOrdersScreen.tsx", "claimHistoryTitle"],
  ["screens/CustomerMissingOrdersScreen.tsx", "faqTitle"],
  ["screens/CustomerMissingOrdersScreen.tsx", "sectionTitle"],
  ["screens/CustomerMoneyActionScreen.tsx", "withdrawHeading"],
  ["screens/CustomerPrivacyCenterScreen.tsx", "optionalTitle"],
  ["screens/CustomerPrivacyCenterScreen.tsx", "sectionTitle"],
  ["screens/CustomerProfilePhoneScreen.tsx", "sectionTitle"],
  ["screens/CustomerQuestScreen.tsx", "historySectionTitle"],
  /* Referral joined on 2026-08-14. Its three headings were 32/700, 24/700 and 22/700 — the
     Invitation one was the largest heading anywhere in the app. */
  ["screens/CustomerShopDetailScreen.tsx", "sectionTitle"],
  ["screens/CustomerWithdrawMethodScreen.tsx", "heading"],
  ["screens/ExploreOtherShopsSection.tsx", "sectionTitle"],
  ["screens/discovery/customerDiscoveryStyles.ts", "sectionTitle"],
  ["screens/search/createSearchScreenStyles.ts", "resultsHeading"],
  ["screens/search/createSearchScreenStyles.ts", "sectionTitle"],
];

/*
 * Eyebrows: small uppercase or muted labels that sit ABOVE a group rather than titling it.
 * They are excluded on purpose — at 22/600 they would stop reading as eyebrows and start
 * competing with the real header underneath.
 */
const EYEBROWS: ReadonlyArray<readonly [string, string]> = [
  ["components/CustomerLocaleRegionControl.tsx", "desktopLocaleSectionTitle"],
  ["screens/CustomerLegalTermsScreen.tsx", "groupHeading"],
  ["screens/search/createSearchScreenStyles.ts", "resultsSubheading"],
];

/*
 * Read one style's declaration out of a stylesheet.
 *
 * The single-line form is tried FIRST and deliberately: a locked header is now one line, and
 * the multi-line pattern would happily run past it to the next `},` at the same indent,
 * swallowing whichever unlocked styles sat in between and reporting their fontSize as this
 * one's. That false failure is what this ordering prevents.
 */
function styleBody(source: string, name: string): string | null {
  const oneLine = source.match(new RegExp(`\\n\\s*${name}: [^\\n]*,\\n`));
  if (oneLine) return oneLine[0];

  // Closes with `},` for a plain style object and `}),` for a helper call with overrides.
  const block = source.match(new RegExp(`\\n(\\s*)${name}: [\\s\\S]*?\\n\\1\\}\\)?,\\n`));

  return block ? block[0] : null;
}

describe("the locked section header", () => {
  it("exists as one shared helper", () => {
    expect(
      fs.existsSync(path.join(mobileRoot, "src", HELPER)),
      `${HELPER} is the single source of the locked look`,
    ).toBe(true);
  });

  it("carries the reference values, and nothing about layout", () => {
    // Comments stripped first — the helper's own docs NAME the layout properties it excludes,
    // and a prose mention of `flex: 1` would read as a declaration to a plain text scan.
    const helper = read(HELPER)
      .replace(/\/\/.*$/gm, "")
      .replace(/\/\*[\s\S]*?\*\//g, "");

    // Measured in the browser on "My withdrawal methods", the header the founder locked.
    expect(helper).toContain("fontSize: 22");
    expect(helper).toContain('fontWeight: "600"');
    expect(helper).toContain("lineHeight: 31");
    expect(helper).toContain("fontFamily: typography.family");
    expect(helper).toContain('pickThemed(colors, "#102217", colors.accent)');
    // Layout belongs to the row a header sits in, not to the lock.
    expect(helper).not.toContain("flex:");
    expect(helper).not.toContain("textAlign:");
    expect(helper).not.toContain("marginBottom:");
  });

  it("takes overrides, so a header can still pack into its own row", () => {
    expect(read(HELPER)).toContain("overrides");
  });
});

describe("every section header in the app uses it", () => {
  it.each(LOCKED)("%s > %s", (file, name) => {
    const body = styleBody(read(file), name);

    expect(body, `${name} is not declared in ${file}`).toBeTruthy();
    expect(body).toContain("sectionHeaderStyle(colors");
  });

  it.each(LOCKED)("%s > %s declares no size, weight or colour of its own", (file, name) => {
    // The whole point of the lock: a call site that restates fontSize is free to drift from
    // it. Overrides are allowed, but only for layout.
    const body = styleBody(read(file), name)!;

    for (const property of ["fontSize:", "fontWeight:", "color:", "lineHeight:"]) {
      expect(body, `${name} in ${file} still sets ${property}`).not.toContain(property);
    }
  });
});

describe("the catalog screens lock at the call site", () => {
  /*
   * Their stylesheet is STATIC — one `StyleSheet.create` at module scope, where no theme
   * exists — so every colour is applied inline on the element instead. `sectionHeaderStyle`
   * needs `colors`, so it is applied where `colors` is in scope: in SectionTitle.
   */
  const source = read("screens/CustomerCatalogScreens.tsx");

  it("SectionTitle wears the locked style", () => {
    expect(source).toContain("<Text style={sectionHeaderStyle(colors)}>{title}</Text>");
  });

  it("no leftover inline colour to override it", () => {
    // `[sectionHeaderStyle(colors), { color: ... }]` would silently win over the lock.
    expect(source).not.toContain("styles.sectionTitle");
    expect(source).not.toMatch(/sectionHeaderStyle\(colors\),\s*\{/);
  });
});

describe("the home rail headers are held OUT, pending a founder call", () => {
  /*
   * "Top Brands" and the promo rails are not page section headers — they are rail headers on
   * the home feed, and they are a MATCHED PAIR with an earlier founder decision behind them
   * (see home-design-parity): 18/24 for web parity so a long title wraps rather than
   * truncating, `flexShrink: 1` so it yields to the emoji beside it, and dark-mode
   * `colors.primary` chosen SPECIFICALLY over `colors.accent` so the rails match the Sign in
   * CTA. The emoji sitting in the same row is sized 18/24 to match.
   *
   * Locking `sectionTitle` alone therefore broke four things at once: it split the pair from
   * `sectionTitleSmall`, dropped the flexShrink, desynced the emoji, and reversed the
   * dark-mode colour decision. Held out until the founder rules on it.
   */
  const home = read("screens/home/customerHomeStyles.ts");

  it("keeps the pair together", () => {
    for (const name of ["sectionTitle", "sectionTitleSmall"]) {
      const body = styleBody(home, name)!;

      expect(body).toContain("fontSize: 18");
      expect(body).toContain("lineHeight: 24");
      expect(body).toContain("flexShrink: 1");
      expect(body).toContain('pickThemed(colors, "#103522", colors.primary)');
    }
  });
});

describe("eyebrows stay out of the lock", () => {
  it.each(EYEBROWS)("%s > %s", (file, name) => {
    const body = styleBody(read(file), name);

    expect(body, `${name} is not declared in ${file}`).toBeTruthy();
    expect(body).not.toContain("sectionHeaderStyle(");
  });
});
