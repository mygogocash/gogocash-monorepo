import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  getScaledCompactBrandCardMetrics,
  getShopDirectoryGridMetrics,
  mobileShellLayout,
} from "@mobile/design/webDesignParity";
import { chunkDirectoryGridRows } from "@mobile/screens/discovery/directoryVirtualizedGrid";

const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");

function readMobileFile(relativePath: string) {
  return fs.readFileSync(path.join(mobileRoot, relativePath), "utf8");
}

describe("Account hub route parity", () => {
  it("mobile refresh > given a page owned by the account shell > uses one outer refresh and active-tab reselect contract", () => {
    const shellFile = readMobileFile("src/components/AccountPageShell.tsx");
    const homeFile = readMobileFile("src/screens/CustomerHomeScreen.tsx");

    expect(shellFile).toContain("RefreshControl");
    expect(shellFile).toContain("resolveBottomNavReselectAction");
    expect(shellFile).toContain("onActiveTabPress={handleActiveTabPress}");
    expect(shellFile).toContain("alwaysBounceVertical={Boolean(onRefresh)}");
    expect(homeFile).toContain("onActiveTabPress={handleActiveTabPress}");
  });

  it("mobile bottom nav > given account hub routes > then Wallet Quest and Profile share the staging nav", () => {
    const bottomNavFile = readMobileFile("src/components/CustomerMobileBottomNav.tsx");

    expect(bottomNavFile).toContain("webMobileBottomNavItems");
    expect(bottomNavFile).toContain('from "@mobile/theme/icons"');
    expect(bottomNavFile).not.toContain("lucide-react-native");
    expect(bottomNavFile).toContain("activeRouteId");
    expect(bottomNavFile).toContain("mobileShellLayout.bottomNavMaxWidth");
    expect(bottomNavFile).toContain("shadows.bottomNavCss");

    /*
     * REVERSED, deliberately. This previously read "GoGoLink from mobile bottom
     * nav opens the sheet overlay — never `/golink` route navigation", and the
     * dock special-cased the href into a <Modal animationType="none"> whose URL
     * never changed.
     *
     * That made GoGoLink the odd tab out: two neighbours navigated, one opened a
     * sheet, and Wallet pushed a root-stack screen — five adjacent buttons
     * behaving like three different apps, which is the documented cause of the
     * tab switch reading as disorienting. `app/golink.tsx` already rendered the
     * same CustomerGoLinkScreen behind the same market gate, so the route was
     * never the missing piece; the interception was.
     */
    expect(bottomNavFile).not.toContain("onGoLinkPress");
    expect(bottomNavFile).not.toContain("setGoLinkSheetOpen");
    expect(bottomNavFile).not.toContain("<Modal");
    // The coming-soon badge still keys off the same href — that check is about
    // market gating, not about intercepting the navigation, so it stays.
    expect(bottomNavFile).toContain('item.href === "/golink" && goLinkMode');
    // The dock no longer renders CustomerGoLinkScreen at all, so it no longer
    // passes a presentation. app/golink.tsx mounts it with the default "route".
    expect(bottomNavFile).not.toContain('presentation="homeSheet"');

    // Emphasized (Wallet) is no longer a raised disc. It was 46x46 lifted -26, and
    // because the disc was taller than a bare icon its "Wallet" title sat BELOW the
    // other four titles — the owner's complaint. It is now a fully rounded mint frame
    // inside the bar holding icon and title together, so the titles line up and
    // nothing overhangs (owner-approved 2026-08-06, design D1 wide).
    //
    // The geometry assertions below still guard the ORIGINAL regression this test was
    // written for: the web FooterMobile 64x64/-32 proportions must not come back.
    expect(bottomNavFile).not.toContain("marginTop: -26,");
    expect(bottomNavFile).not.toContain("marginTop: -32,");
    expect(bottomNavFile).toContain("flex: WALLET_TAB_FLEX");
    expect(bottomNavFile).not.toContain("height: 72,");
    expect(bottomNavFile).not.toContain("width: 72,");
    expect(bottomNavFile).not.toContain("height: 34,");
    expect(bottomNavFile).not.toContain("width: 34,");
  });

  it("wallet page > given migrated account screen > then it renders support banner, cashback summary, transactions, and bottom nav", () => {
    const walletFile = readMobileFile("src/screens/CustomerWalletScreen.tsx");
    const shellFile = readMobileFile("src/components/AccountPageShell.tsx");
    const designFile = readMobileFile("src/design/webDesignParity.ts");

    expect(designFile).toContain("webAccountPageSurface");
    expect(designFile).toContain("webWalletSupportBanner");
    expect(designFile).toContain(
      "Report if your cashback wasn't tracked or added after a purchase."
    );
    expect(designFile).toContain("Our team will review it for you.");
    expect(designFile).toContain("Contact Support");
    expect(designFile).toContain("LINE Official Account");
    expect(designFile).toContain("webWalletAccessibleSummary");
    expect(designFile).toContain("Total Cashback Available: 3,180.24");
    expect(designFile).toContain("Last Updated: 28 Mar 2026 07:00");
    expect(designFile).toContain("webWalletCashbackSummary");
    // #1347 — the summary was re-sectioned around the six finance sections, so
    // the old "Cashback overview" title/subtitle are gone. Assert the new
    // contract instead: the section IDs are what wire money to labels now.
    expect(designFile).toContain('metricId: "totalEarned"');
    expect(designFile).toContain('metricId: "pending"');
    expect(designFile).toContain('metricId: "rejected"');
    expect(designFile).toContain('metricId: "myCashback"');
    expect(designFile).toContain('metricId: "totalWithdrawn"');
    // Reworded 2026-09-09: the total now also holds referral bonus cash and
    // GoGoQuest prize money, so the hint names all three sources.
    expect(designFile).toContain("purchase cashback, referral bonuses, and GoGoQuest prizes");
    expect(designFile).toContain("3,504.60");
    expect(designFile).toContain("633.60");
    expect(designFile).toContain("THB");
    expect(designFile).toContain("webWalletTransactionTabs");
    expect(designFile).toContain("All Transactions");
    expect(designFile).toContain("Earning Transactions");
    expect(designFile).toContain("Withdraw Transactions");
    expect(designFile).toContain("Total Accumulated");
    expect(designFile).toContain("Withdrawable — GoGoCash");
    expect(designFile).toContain("Withdrawable — MyCashback");
    expect(designFile).toContain("Already Withdrawn");
    expect(shellFile).toContain("CustomerMobileBottomNav");
    expect(shellFile).toContain("bottomInset={insets.bottom}");
    expect(walletFile).toContain('activeRouteId="wallet"');
    expect(walletFile).toContain("showTitle={false}");
    expect(walletFile).toContain("AccountPageShell");
    // The mobile back row is still there; it moved from a hand-rolled `WalletHeader`
    // into the shared `ProfileSubPageFrame` when the wallet adopted the locked layout,
    // so the guarantee is unchanged — the owner is not.
    expect(walletFile).toContain("ProfileSubPageFrame");
    expect(walletFile).not.toContain("WalletHeader");
    // #1343 — the bespoke WalletSupportBanner is gone. Wallet and Missing Orders
    // now render the shared ContactSupportSection, and on wallet it follows the
    // self-service content instead of heading the page.
    expect(walletFile).not.toContain("WalletSupportBanner");
    expect(walletFile).toContain("ContactSupportSection");
    expect(walletFile).toContain("WalletCashbackSummary");
    expect(walletFile).toContain("WalletMetricCard");
    expect(walletFile).toContain("webWalletAccessibleSummary");
    expect(walletFile).toContain("webWalletCashbackSummary");
    expect(walletFile).toContain("Search");
    expect(walletFile).toContain("Date Range");
    expect(walletFile).toContain("Status");
    expect(designFile).toContain("It's been a while since your last wallet visit.");
    expect(walletFile).toContain("AccountWalletHeroCard");
    // AC-5: same hero as Profile. AC-6: earn green has a dark leg.
    expect(walletFile).toContain('pickThemed(colors, "#00B14F", "#4ADE80")');
    // Support now sits AFTER the transactions list, not between the hero and it.
    expect(walletFile).toMatch(
      /<WalletTransactions[\s\S]*?<ContactSupportSection/,
    );
    expect(walletFile).not.toContain("CashbackSummaryBreakdown");
    expect(walletFile).not.toContain('["All", "Earning", "Withdraw"]');
    expect(walletFile).not.toContain("Available cashback appears here after partner validation.");
  });

  it("wallet hero compact overrides actually collapse the desktop min-heights", () => {
    // User report 2026-07-10: the profile wallet hero showed a 72px dead gap
    // under the name and 71px of empty gradient below the Withdraw button on
    // mobile. Root cause: the compact overrides used `minHeight: undefined`,
    // which RN style merging SKIPS — the desktop minHeight (86 header /
    // 260 glass) silently survived. Overrides must use 0, not undefined.
    const shellFile = readMobileFile("src/components/AccountPageShell.tsx");
    expect(shellFile).not.toContain("minHeight: undefined");
    // Owner redesign 2026-08-12 (ENG.svg): one layout at every width — the
    // compact minHeight overrides (and the bug class they carried) are gone.
    expect(shellFile).not.toContain("walletHeroHeaderCompact");
    expect(shellFile).not.toContain("walletHeroGlassPanelCompact");
  });

  it("quest page > given migrated account screen > then it renders quest tabs, task detail, and bottom nav", () => {
    const questFile = readMobileFile("src/screens/CustomerQuestScreen.tsx");
    const shellFile = readMobileFile("src/components/AccountPageShell.tsx");
    const designFile = readMobileFile("src/design/webDesignParity.ts");

    expect(designFile).toContain("webQuestTabs");
    expect(designFile).toContain("How to score!");
    expect(designFile).toContain('label: "Task"');
    expect(designFile).toContain("Leaderboard");
    expect(designFile).toContain("webQuestAssets");
    expect(designFile).toContain("quest/banner_en.png");
    expect(designFile).toContain("quest/how_to_earn_en.png");
    expect(shellFile).toContain("CustomerMobileBottomNav");
    expect(shellFile).toContain("bottomInset={insets.bottom}");
    expect(questFile).toContain('activeRouteId="quest"');
    expect(questFile).toContain("questBannerImage");
    expect(questFile).toContain("questHowToEarnImage");
    expect(questFile).toContain("questPromoImage");
    expect(questFile).toContain("webQuestTabs");
    // Explore-other-Shops is the SHARED section (2026-07-11, extracted after
    // a third clone appeared on Referral) — grid metrics, BrandCard rows, and
    // the live-catalog upgrade are pinned once, at the section.
    expect(questFile).toContain("<ExploreOtherShopsSection");
    expect(questFile).not.toContain("CompactExploreShopCard");
    const exploreSection = readMobileFile("src/screens/ExploreOtherShopsSection.tsx");
    expect(exploreSection).toContain("Explore other Shops");
    expect(exploreSection).toContain("getResponsiveHomeLayoutMetrics");
    expect(exploreSection).toContain("compactBrandCardsPerPage");
    expect(exploreSection).toContain("getShopDirectoryGridMetrics");
    expect(exploreSection).toContain("getScaledCompactBrandCardMetrics");
    expect(exploreSection).toContain("chunkDirectoryGridRows");
    expect(exploreSection).toContain("<BrandCard");
    expect(exploreSection).toContain('resourceId: "brandCatalog"');
    expect(exploreSection).toContain("resolveLiveBrandCards");
    expect(exploreSection).not.toContain("cards.slice(0, 4)");
    expect(questFile).toContain("Let’s Get the Tasks Done!");
    expect(questFile).not.toContain("Let’s Got the Tasks Done!");
    expect(questFile).not.toContain("Earn extra rewards.");
  });

  it("quest explore shops > given 414px viewport > then grid uses 2 directory columns like Categories", () => {
    const questContentWidth = 414 - mobileShellLayout.contentHorizontalPadding * 2;
    const gridMetrics = getShopDirectoryGridMetrics({
      contentWidth: questContentWidth,
      viewportWidth: 414,
    });
    const scaledCard = getScaledCompactBrandCardMetrics(gridMetrics.cardWidth);
    const sampleCards = ["A", "B", "C", "D", "E", "F"];
    const rows = chunkDirectoryGridRows(sampleCards, gridMetrics.columns);

    expect(gridMetrics).toEqual({
      cardWidth: 185,
      columns: 2,
      gap: 12,
    });
    expect(scaledCard.logoSquare).toBeGreaterThan(100);
    expect(rows).toHaveLength(3);
    expect(rows[0]).toHaveLength(2);
  });

  it("quest leaderboard > given the Leaderboard tab is selected > then it matches the staging rank panel", () => {
    const questFile = readMobileFile("src/screens/CustomerQuestScreen.tsx");
    const designFile = readMobileFile("src/design/webDesignParity.ts");

    expect(designFile).toContain("webQuestLeaderboardRows");
    expect(designFile).toContain("Sta...ter");
    expect(designFile).toContain("2,100");
    expect(designFile).toContain("Lun...int");
    expect(designFile).toContain("1,840");
    expect(designFile).toContain("Que...Kid");
    expect(designFile).toContain("1,590");
    expect(questFile).toContain("QuestLeaderboardPanel");

    // Web Quest ListRank renders a MyRank summary card above the rank list (MyRank.tsx):
    // #F1FFFC card, #00CC99 border, two columns My Rank / My Total Points, plus a View Points
    // expander revealing Your Spending + Your Special Tasks. Expo had none.
    expect(questFile).toContain("QuestMyRankCard");
    expect(questFile).toContain("webQuestMyRank");
    expect(questFile).toContain("#F1FFFC");
    expect(designFile).toContain("webQuestMyRank");
    expect(designFile).toContain("My Rank");
    expect(designFile).toContain("My Total Points");
    expect(designFile).toContain("View Points");
    expect(designFile).toContain("Your Spending");
    expect(questFile).toContain('activeTab === "leaderboard"');
    expect(questFile).toContain("questPromoImage");
    expect(questFile).toContain('{tc("History")}');
    expect(questFile).toContain('textDecorationLine: "underline"');
    expect(questFile).not.toContain('GoGoQuest ${tc("History")}');
    expect(questFile).not.toContain("USER 1");
    expect(questFile).not.toContain("1500 - index * 120");

    // 2026-08-12 owner direction: the quest strip is the owner-approved
    // segmented control again (icons + outlined active pill — the design the
    // native v0.4.0 build still ships), NOT Wallet's folder tabs. See
    // quest-tab-segmented.test.ts for the full contract.
    expect(questFile).not.toContain("CustomerSectionTabs");
    expect(questFile).toContain("webQuestTabs.map");
    expect(questFile).toContain("questTabGlyphById");
  });

  it("quest tasks > given the Tasks tab is selected > then it matches the staging task rows", () => {
    const questFile = readMobileFile("src/screens/CustomerQuestScreen.tsx");
    const designFile = readMobileFile("src/design/webDesignParity.ts");

    expect(designFile).toContain("webQuestTaskRows");
    expect(designFile).toContain("Watch Ads");
    expect(designFile).toContain("+10 Points");
    expect(designFile).toContain("Grocery Galaxy");
    expect(designFile).toContain("Pocket Pantry");
    expect(designFile).toContain("Orbit Airways");
    expect(designFile).toContain("PixelPort");
    expect(designFile).toContain("Glow Theory");
    expect(designFile).toContain("+0 Points");
    expect(questFile).toContain("QuestTaskPanel");
    // The public catalog owns definitions; authenticated progress is merged by identity.
    expect(questFile).toContain("useQuestTaskRows");
    expect(questFile).toContain("useQuestTaskCatalog");
    expect(questFile).toContain("mergeQuestTaskCatalogProgress");
    expect(questFile).toContain("rows.map");
    expect(questFile).toContain("TaskPointsPill");
    expect(questFile).not.toContain("Daily check-in");
    // No frontend-only economic task is allowed in the customer task list.
    expect(questFile).not.toContain("Shop 300 Baht+ on any shops");
    expect(questFile).not.toContain("Invite your Friends");
  });

  it("profile page > given migrated account screen > then it renders full profile nav and bottom nav", () => {
    const profileFile = readMobileFile("src/screens/CustomerProfileScreen.tsx");
    const shellFile = readMobileFile("src/components/AccountPageShell.tsx");
    const designFile = readMobileFile("src/design/webDesignParity.ts");

    expect(designFile).toContain("webProfileSectionOrder");
    expect(designFile).toContain("webProfileWalletSummary");
    expect(designFile).toContain("Mock User");
    expect(designFile).toContain("***0001");
    expect(designFile).toContain("3,180.24");
    expect(designFile).toContain("THB");
    expect(designFile).toContain("Last Updated: 28 Mar 2026 07:00");
    expect(designFile).toContain("profileInviteUrl");
    expect(designFile).toContain("My Rating Score");
    expect(designFile).toContain("GoGoPass");
    expect(designFile).toContain("Invite your Friends");
    expect(designFile).not.toContain("Credit Score");
    expect(designFile).not.toContain("Refer Your Friends");
    // Profile hub menu labels the /membership row "GoGoPass", never "Membership".
    // (Scoped to the menu-item label so it doesn't trip on the unrelated
    // webMembershipLanding landing-page fixture, which is correct to exist.)
    expect(designFile).not.toContain('label: "Membership"');
    expect(designFile).toContain("walletSummaryHeroCard");
    expect(designFile).toContain("profileNavigationPanel");
    expect(shellFile).toContain("CustomerMobileBottomNav");
    expect(shellFile).toContain("bottomInset={insets.bottom}");
    expect(shellFile).toContain("showTitle = true");
    expect(shellFile).toContain('lastUpdated = null');
    expect(profileFile).toContain('activeRouteId="profile"');
    expect(profileFile).toContain("showTitle={false}");
    expect(profileFile).toContain("AccountPageShell");
    expect(profileFile).toContain("AccountWalletHeroCard");
    expect(profileFile).toContain("webProfileWalletSummary");
    expect(profileFile).toContain("useMobileSessionSnapshot");
    expect(profileFile).toContain("getSessionWalletSummary");
    expect(profileFile).toContain("useProfileWalletAmount");
    expect(profileFile).toContain("ProfilePanelHeader");
    expect(profileFile).toContain("InviteFriendsRow");
    expect(profileFile).toContain("copyInviteLink");
    expect(profileFile).toContain("copyToClipboard");
    expect(profileFile).toContain("Invited : 2");
    expect(profileFile).toContain("Copy Link");
    expect(profileFile).toContain("profileMenuIcons");
    expect(profileFile).toContain("ChevronUpIcon");
    expect(profileFile).toContain("profileHubSubNavItems");
    expect(profileFile).toContain("useLegalProfileMenuItems");
    expect(profileFile).toContain('.filter((item) => item.label !== "Profile")');
    expect(profileFile).toContain(".map((item) =>");
    expect(profileFile).toContain("Log Out");
    expect(profileFile).not.toContain("icon: string");
    expect(profileFile).not.toContain('return "G"');
    expect(profileFile).not.toContain("profileMenuItems.slice(0, 10)");
  });

  it("profile invite row > given web hover > then row hover is container-level without nested hoverLift", () => {
    const profileFile = readMobileFile("src/screens/CustomerProfileScreen.tsx");
    const inviteFriendsRow =
      profileFile.match(/function InviteFriendsRow[\s\S]*?\n\}\n\nfunction copyInviteLink/)?.[0] ??
      "";

    expect(inviteFriendsRow.match(/hoverLift=\{false\}/g)?.length).toBe(2);
    expect(inviteFriendsRow).toContain("onHoverIn");
    expect(inviteFriendsRow).toContain("onHoverOut");
    expect(inviteFriendsRow).toContain("inviteRowHovered");
    expect(profileFile).toMatch(
      /inviteCardLinkArea:[\s\S]*backgroundColor: "transparent"/,
    );
    expect(profileFile).toMatch(
      /inviteRowHovered:[\s\S]*backgroundColor: pickThemed\(colors, "#C8DFFB"/,
    );
  });

  it("profile referral nav > given selected Next referral row > then Expo renders the same highlighted card and copy affordance", () => {
    const profileFile = readMobileFile("src/screens/CustomerProfileScreen.tsx");

    expect(profileFile).toContain("inviteCardLinkArea");
    expect(profileFile).toContain("inviteTitle");
    expect(profileFile).toContain("Invite your Friends");
    expect(profileFile).toContain("Invited : 2");
    expect(profileFile).toContain("Copy Link");
    expect(profileFile).toContain("useRouter");
    expect(profileFile).toContain("router.push(href as never)");
    expect(profileFile).toContain("pickThemed(colors, \"#DCEBFF\", colors.primarySoft)");
    expect(profileFile).toContain("minHeight: 52");
    expect(profileFile).toContain("borderRadius: 18");
    expect(profileFile).toContain("height: 32");
    expect(profileFile).toContain("copyButtonIcon");
    expect(profileFile).toContain("fontWeight: typography.labelWeight");
  });

  it("profile accordion > given web SubProfile trigger > then Profile header toggles only profile sub menu", () => {
    const profileFile = readMobileFile("src/screens/CustomerProfileScreen.tsx");

    expect(profileFile).toContain("useState");
    expect(profileFile).toContain("profileSubNavOpen");
    expect(profileFile).toContain("setProfileSubNavOpen((open) => !open)");
    expect(profileFile).toContain('accessibilityRole="button"');
    expect(profileFile).toContain("accessibilityState={{ expanded: profileSubNavOpen }}");
    expect(profileFile).toContain("profileSubNavOpen ? (");
    expect(profileFile).toContain("<ChevronUpIcon");
    expect(profileFile).toContain("<ChevronDownIcon");
    expect(profileFile).toContain("{profileSubNavOpen ? (");
    expect(profileFile).toContain("<View style={styles.profileSubNavGroup}>");
    expect(profileFile).toContain('.filter((item) => item.label !== "Profile")');
  });

  it("profile page > given staging mobile profile card > then wallet hero profile panel and nav avatar match the reference", () => {
    const profileFile = readMobileFile("src/screens/CustomerProfileScreen.tsx");
    const shellFile = readMobileFile("src/components/AccountPageShell.tsx");
    const bottomNavFile = readMobileFile("src/components/CustomerMobileBottomNav.tsx");
    const designFile = readMobileFile("src/design/webDesignParity.ts");

    expect(designFile).toContain("webProfileWalletHeroSurface");
    expect(designFile).toContain('sourceAsset: "profile/back_wallet.svg"');
    expect(designFile).toContain('headerColor: "#00AA80"');
    expect(designFile).toContain('assetBaseColor: "#5D87FF"');
    expect(designFile).toContain('outerColor: "#E4E4E4"');
    expect(designFile).toContain('glassBorderColor: "rgba(255, 255, 255, 0.4)"');
    expect(designFile).toContain("glassBackgroundImage");
    expect(shellFile).toContain("profileSurfaceMobile");
    expect(shellFile).toContain("backgroundColor: surfaces.profileSurfaceMobile");
    /*
     * No shadow on this surface at all, founder call 2026-09-13: it matches the
     * frame's content sheet, which is raised by its 34pt radius and carries
     * none. This assertion has moved twice — first the hand-typed literal
     * `"0 4px 10px rgba(0, 0, 0, 0.1)"`, then the `raised` token that literal
     * turned out to spell out, now nothing — so it is written against the
     * surface's declarations rather than a spelling.
     */
    expect(shellFile).toContain("profileSurfaceMobile: {");
    expect(shellFile).toContain("profileContentMobileInner");
    expect(shellFile).toContain("backgroundColor: surfaces.profileContentInner");
    const surfacesFile = readMobileFile("src/theme/themeSurfaces.ts");
    expect(surfacesFile).toContain('profileSurfaceMobile: isDark ? "rgba(26,31,29,0.9)" : "rgba(255,255,255,0.9)"');
    expect(surfacesFile).toContain('profileContentInner: isDark ? "rgba(26,31,29,0.8)" : "rgba(255,255,255,0.8)"');
    expect(shellFile).toContain("padding: 16");
    expect(shellFile).toContain("walletHeroTopBand");
    // Owner redesign 2026-08-12 (ENG.svg reference): frosted notch panel drawn
    // from the reference's exact masked path; id in reference mint, copy-only.
    expect(shellFile).toContain("walletHeroPanel");
    expect(shellFile).toContain("WALLET_HERO_NOTCH_PATH");
    expect(shellFile).not.toContain("walletHeroGlassGradientStyle");
    expect(shellFile).toContain("COMPACT_WALLET_HERO_MAX_WIDTH");
    expect(shellFile).toContain("DESKTOP_WALLET_AVATAR_SIZE");
    expect(shellFile).not.toContain("walletHeroIdChip");
    expect(shellFile).toMatch(/walletHeroId:[\s\S]*?color: "#83F2D6"/);
    expect(shellFile).toContain("showReveal={false}");
    expect(shellFile).toMatch(/walletHeroId:[\s\S]*?fontSize: 15/);
    const maskedRow = readMobileFile("src/components/MaskedUserIdRow.tsx");
    expect(maskedRow).toContain("showReveal");
    expect(shellFile).toContain("profileContentMobile");
    expect(shellFile).toContain("profileContentDesktop");
    expect(shellFile).toContain("webProfileWalletHeroSurface.headerColor");
    // Dark night pocket uses colors.card, not the ENG.svg grey bezel.
    expect(shellFile).not.toContain("webProfileWalletHeroSurface.outerColor");
    expect(shellFile).toContain('pickThemed(colors, "#123B30", colors.ink)');
    expect(shellFile).toContain('pickThemed(colors, "#2F4A41", colors.muted)');
    expect(shellFile).not.toMatch(/walletKicker:\s*\{[^}]*color:\s*colors\.ink/);
    expect(shellFile).not.toContain('backgroundColor: "rgba(194, 232, 246, 0.88)"');
    expect(shellFile).not.toContain('backgroundColor: "rgba(112, 157, 255, 0.28)"');
    // Owner redesign 2026-08-12 (ENG.svg): panel shoulders overlap the green
    // band, 52/64pt avatars, 34pt amount, 40pt centered Withdraw pill.
    expect(shellFile).toContain("marginTop: -28");
    expect(shellFile).toContain("DESKTOP_WALLET_AVATAR_SIZE = 64");
    expect(shellFile).toMatch(/walletAmount:[\s\S]*?fontSize: 34/);
    expect(shellFile).toMatch(/walletWithdrawButton:[\s\S]*?minHeight: 40/);
    expect(shellFile).toMatch(/walletWithdrawButton:[\s\S]*?alignSelf: "center"/);
    expect(profileFile).toContain("profileHubStack");
    expect(profileFile).toContain("profilePanelShell");
    expect(profileFile).toContain('backgroundColor: "transparent"');
    expect(profileFile).toContain("borderWidth: 0");
    expect(profileFile).toContain("profilePanelHeaderIconRing");
    expect(profileFile).toContain("profileSubNavGroup");
    expect(profileFile).toContain("profileNavGroup");
    expect(profileFile).toContain("minHeight: 52");
    expect(profileFile).toContain("minHeight: 44");
    expect(profileFile).toContain("fontSize: 17");
    expect(profileFile).toContain("fontSize: 15");
    expect(profileFile).toContain("paddingHorizontal: 16");
    expect(profileFile).toMatch(/<InviteIcon[\s\S]{0,120}size=\{24\}/);
    // Redesign 2026-07-11 (founder): the 52pt cap truncated "Invite your
    // Frie…" — the card breathes now and the title may wrap to two lines.
    expect(profileFile).toMatch(
      /inviteRow:[\s\S]*backgroundColor: pickThemed\(colors, "#DCEBFF", colors\.primarySoft\)[\s\S]*minHeight: 64/
    );
    expect(profileFile).not.toMatch(/inviteRow: \{[^}]*maxHeight/);
    expect(profileFile).toMatch(/<Text numberOfLines=\{2\} style=\{styles\.inviteTitle\}/);
    expect(profileFile).toMatch(/copyButton:[\s\S]*height: 32,/);
    expect(profileFile).toContain("height: 14");
    expect(bottomNavFile).toContain("ProfileAvatarImage");
    expect(bottomNavFile).toContain("bottomNavProfileAvatar");
    expect(bottomNavFile).toContain('name === "profile" && active');
  });

  it("profile info page > given staging mobile subpage > then Expo renders the shared rich panel (cashback summary + personal information)", () => {
    // Wave 3 (panel extraction): the cashback-summary + personal-info sections — and
    // their strings — moved OUT of CustomerProfileDetailScreen into the shared
    // src/components/ProfileInfoPanel.tsx so /profile (desktop) and /profile/info can't
    // drift. The detail screen now just mounts <ProfileInfoPanel> inside its shell +
    // top bar, so the moved-string assertions read the panel module, not the screen.
    const detailFile = readMobileFile("src/screens/CustomerProfileDetailScreen.tsx");
    const panelFile = readMobileFile("src/components/ProfileInfoPanel.tsx");
    const designFile = readMobileFile("src/design/webDesignParity.ts");

    expect(designFile).toContain("webProfileInfoCashbackCard");
    expect(designFile).toContain("See your withdrawable total and how it splits by source.");
    expect(designFile).toContain("AVAILABLE TO WITHDRAW");
    expect(designFile).toContain("MyCashback balance");
    expect(designFile).toContain("675.00");
    expect(designFile).toContain("GoGoCash balance");
    expect(designFile).toContain("2,505.24");

    // Detail screen: the sub-page shell + back top bar it used to hand-roll now come
    // from the shared ProfileSubPageFrame; the rich body stays the shared panel.
    expect(detailFile).toContain("ProfileSubPageFrame");
    expect(detailFile).toContain("ProfileInfoPanel");
    // The Profile tab highlight now comes from ProfileSubPageFrame, which sets
    // activeRouteId once for all four sub-pages (asserted in profile-subpage-frame).
    // The back link lives in ProfileSubPageFrame now (asserted in
    // profile-subpage-frame). Kept here it would pass off unrelated "/profile"
    // strings elsewhere in the file as proof the back bar exists.
    expect(detailFile).not.toContain("<Text style={styles.infoTitle}>Personal Info</Text>");
    expect(detailFile).not.toContain("Back to profile");

    // Shared panel: now owns the cashback-summary + personal-information sections and
    // their parity strings (moved here from the detail screen).
    expect(panelFile).toContain("ProfileCashbackSummaryCard");
    expect(panelFile).toContain("profileCashbackHeaderCompact");
    expect(panelFile).toContain("profileCashbackWithdrawButtonCompact");
    expect(panelFile).toContain("ProfilePersonalInformationPanel");
    expect(panelFile).toContain("webProfileInfoCashbackCard");
    expect(panelFile).toContain("Personal Information");
    expect(panelFile).toContain("AVAILABLE TO WITHDRAW");
    // The new hero replaces the generic AccountWalletHeroCard on this surface; the
    // panel composes ProfileHeroCard. Its display name comes from the shared
    // identity resolver (fixture fallback lives inside it, fixtures-mode only —
    // live sessions must never render "Mock User"; field bug 2026-07-10).
    expect(panelFile).toContain("ProfileHeroCard");
    const heroFile = readMobileFile("src/components/ProfileHeroCard.tsx");
    expect(heroFile).toContain("resolveProfileDisplayName");
  });

  it("profile desktop panel > given web responsive /profile > then CustomerProfileScreen renders ProfileInfoPanel on desktop and the hub otherwise", () => {
    // Wave 3 wiring: /profile is now responsive like the web — the rich ProfileInfoPanel
    // on desktop (width >= mobileShellLayout.desktopBreakpoint), the existing account hub
    // on mobile.
    const profileFile = readMobileFile("src/screens/CustomerProfileScreen.tsx");

    expect(profileFile).toContain("useWindowDimensions");
    expect(profileFile).toContain("mobileShellLayout.desktopBreakpoint");
    expect(profileFile).toContain("const isDesktop = width >= mobileShellLayout.desktopBreakpoint");
    expect(profileFile).toContain("ProfileInfoPanel");
    expect(profileFile).toContain('from "@mobile/components/ProfileInfoPanel"');
    // Desktop branch renders the shared panel; the falsy branch keeps the hub stack.
    expect(profileFile).toContain("isDesktop ? (");
    expect(profileFile).toContain("<ProfileInfoPanel");
    expect(profileFile).toContain("profileHubStack");
    expect(profileFile).toContain("AccountWalletHeroCard");
  });

  it("credit score page > given staging GoGoPass score screen > then Expo renders the real rating score flow", () => {
    const routeFile = readMobileFile("app/credit-score.tsx");
    const scoreFile = readMobileFile("src/screens/CustomerCreditScoreScreen.tsx");
    const designFile = readMobileFile("src/design/webDesignParity.ts");

    expect(designFile).toContain("webCreditScorePage");
    expect(designFile).toContain("Your Rating Score");
    expect(designFile).toContain("41 more points to Silver");
    expect(designFile).toContain("Bronze → Silver → Gold → Platinum");
    expect(designFile).toContain("160 / 1000 pts");
    expect(designFile).toContain("Earn more points");
    expect(designFile).toContain("Email verified");
    expect(designFile).toContain("Phone verified");
    expect(designFile).toContain("Monthly spend ≥ ฿3,000");
    expect(designFile).toContain("What you get");
    expect(designFile).toContain("Exclusive offers");
    expect(designFile).toContain("comingBenefits: []");
    expect(designFile).not.toMatch(/label:\s*"Micro-credit/);
    expect(routeFile).toContain("CustomerCreditScoreScreen");
    expect(scoreFile).toContain("ProfileSubPageFrame");
    expect(scoreFile).toContain("CreditScoreHero");
    expect(scoreFile).toContain("CreditScoreProgressCard");
    expect(scoreFile).toContain("CreditScoreBreakdown");
    expect(scoreFile).toContain("CreditScoreBenefits");
    // CreditScoreStreakCard is intentionally ABSENT. It mapped a literal
    // [1, 2, 3] and hard-coded month 2 as "In progress" for every member, with
    // nothing behind it — UserRatingResponse has no streak field and "streak"
    // does not appear anywhere in apps/api/src. Removed, not restyled.
    expect(scoreFile).not.toContain("CreditScoreStreakCard");
    // The Profile tab highlight now comes from ProfileSubPageFrame, which sets
    // activeRouteId once for all four sub-pages (asserted in profile-subpage-frame).
    // The back link lives in ProfileSubPageFrame now (asserted in
    // profile-subpage-frame). Kept here it would pass off unrelated "/profile"
    // strings elsewhere in the file as proof the back bar exists.
    expect(scoreFile).toContain("creditScoreSurfaceSpacing");
    expect(scoreFile).not.toMatch(
      /creditScoreSurfaceSpacing:\s*\{[^}]*marginHorizontal:\s*-/,
    );
    expect(scoreFile).toContain("marginTop: 18");
    expect(scoreFile).not.toContain("CustomerUtilityScreen");
    expect(scoreFile).not.toContain("Credit Score");
  });

  it("withdraw method page > given staging payout-method screen > then Expo renders the real withdraw method list", () => {
    const routeFile = readMobileFile("app/method/index.tsx");
    const methodFile = readMobileFile("src/screens/CustomerWithdrawMethodScreen.tsx");
    const designFile = readMobileFile("src/design/webDesignParity.ts");

    expect(designFile).toContain("webWithdrawMethodPage");
    expect(designFile).toContain("Withdraw Method");
    expect(designFile).toContain("My withdrawal methods");
    expect(designFile).toContain("Add Methods");
    expect(designFile).toContain("[Default]");
    expect(designFile).toContain("Demo Shopper");
    expect(designFile).toContain("Kasikorn Bank");
    expect(designFile).toContain("****7890");
    expect(designFile).toContain("Bangkok Bank");
    expect(designFile).toContain("****3210");
    expect(routeFile).toContain("CustomerWithdrawMethodScreen");
    expect(methodFile).toContain("ProfileSubPageFrame");
    expect(methodFile).toContain("WithdrawMethodHeader");
    expect(methodFile).toContain("WithdrawMethodBankCard");
    // The default marker moved into PayoutMethodCard when the saved method became a premium
    // card (founder call 2026-08-14). Asserted where it now lives, so this keeps proving the
    // marker exists rather than proving a name that no longer draws anything.
    expect(readMobileFile("src/components/PayoutMethodCard.tsx")).toContain("defaultBadge");
    // The Profile tab highlight now comes from ProfileSubPageFrame, which sets
    // activeRouteId once for all four sub-pages (asserted in profile-subpage-frame).
    // The back link lives in ProfileSubPageFrame now (asserted in
    // profile-subpage-frame). Kept here it would pass off unrelated "/profile"
    // strings elsewhere in the file as proof the back bar exists.
    expect(methodFile).toContain('href="/method/create"');
    expect(methodFile).toContain("withdrawMethodSurfaceSpacing");
    expect(methodFile).toContain("methodGrid");
    /*
     * The saved-method surface moved into PayoutMethodCard and was redrawn as a premium card
     * (founder call 2026-08-14), so its height, border and lift are asserted there and at
     * their NEW values. The old numbers described a pale bordered panel that no longer
     * exists; kept here they would only prove the file still contains some string.
     */
    const cardFile = readMobileFile("src/components/PayoutMethodCard.tsx");
    expect(cardFile).toContain("CARD_MIN_HEIGHT = 196");
    expect(cardFile).toContain("shadowOnDark");
    expect(cardFile).toContain("shadowOnLight");
    expect(methodFile).not.toContain("Payout Methods");
    expect(methodFile).not.toContain("Add Payout Method");
    expect(methodFile).not.toContain("0891234567");
  });

  it("account settings page > given staging language route > then Expo renders subscription notifications and community cards", () => {
    const routeFile = readMobileFile("app/language.tsx");
    const settingsFile = readMobileFile("src/screens/CustomerAccountSettingsScreen.tsx");
    const designFile = readMobileFile("src/design/webDesignParity.ts");

    expect(designFile).toContain("webAccountSettingsPage");
    expect(designFile).toContain("Account Settings");
    expect(designFile).toContain("Your Subscription");
    expect(designFile).toContain("View and manage your GoGoCash subscription billing on Stripe.");
    expect(designFile).toContain("Open Stripe Subscription");
    expect(designFile).toContain("Subscription billing is not enabled yet.");
    expect(designFile).toContain("Receive Notifications about Updates");
    expect(designFile).toContain("Notifications via Line");
    expect(designFile).toContain("Notifications via Email");
    expect(designFile).toContain("Coming soon");
    expect(designFile).toContain("Join our Community");
    expect(designFile).toContain("Facebook");
    expect(designFile).toContain("Instagram");
    expect(designFile).toContain("Line");
    expect(designFile).toContain("YouTube");
    expect(routeFile).toContain("CustomerAccountSettingsScreen");
    expect(settingsFile).toContain("ProfileSubPageFrame");
    expect(settingsFile).toContain("NavigationBarSection");
    expect(settingsFile).toContain("SubscriptionSection");
    expect(settingsFile).toContain("NotificationSection");
    expect(settingsFile).toContain("CommunitySection");
    expect(settingsFile).toContain("CommunityCard");
    expect(settingsFile).toContain("accountSettingsSurfaceSpacing");
    // The Profile tab highlight now comes from ProfileSubPageFrame, which sets
    // activeRouteId once for all four sub-pages (asserted in profile-subpage-frame).
    // The back link lives in ProfileSubPageFrame now (asserted in
    // profile-subpage-frame). Kept here it would pass off unrelated "/profile"
    // strings elsewhere in the file as proof the back bar exists.
    // Community cards render the web-parity banner PNGs (text + brand logo baked in) from the
    // Metro-bundled assets dir assets/account-settings-community/<id>.png — matching the web SubPage.
    expect(settingsFile).toContain("communityBanners");
    expect(settingsFile).toContain("account-settings-community/facebook.png");
    expect(settingsFile).toContain("<Image");
    expect(settingsFile).not.toContain("communityBrandStyles");
    expect(settingsFile).not.toContain("communityGlyph");
    // Updated with the email-notifications feature: the local `isEmailEnabled` /
    // `isLineEnabled` useState placeholders are gone. Email state now comes from
    // GET /notifications/preferences (server truth), and LINE renders as a
    // permanently-off coming-soon row driven by the design model's per-row flag.
    expect(settingsFile).toContain("createNotificationsApi");
    expect(settingsFile).toContain("notificationPreferencesFallback");
    expect(designFile).toContain("comingSoon: true");
    expect(settingsFile).toMatch(/accountSettingsSurfaceSpacing:[\s\S]*marginTop: 8/);
    // Page padding used to live here (12 sides / 16 top). It moved into the shared frame
    // on 2026-08-14 when one rhythm was locked for every sub-page; this style keeps only
    // the desktop reading width. `subpage-content-rhythm` owns the spacing now.
    expect(settingsFile).toMatch(/content:[\s\S]*maxWidth: 696/);
    expect(settingsFile).toMatch(/notificationStack:[\s\S]*gap: 8/);
    expect(settingsFile).not.toContain("Choose the app language");
    expect(settingsFile).not.toContain("Save language");
  });

  it("referral page > given staging referral screen > then Expo renders the banner earn card invitation tabs and table", () => {
    const routeFile = readMobileFile("app/referral.tsx");
    const designFile = readMobileFile("src/design/webDesignParity.ts");

    expect(designFile).toContain("webReferralPage");
    expect(designFile).toContain("Invite friends to GOGOCASH and earn cash when they shop.");
    expect(designFile).toContain(
      "Share your link or referral code below."
    );
    expect(designFile).toContain("Refer & Earn");
    expect(designFile).toContain("For each friend that you invite");
    expect(designFile).toContain("Share your referral link");
    expect(designFile).toContain("invite link");
    expect(designFile).toContain("Share referral link on social media");
    expect(designFile).toContain("All Invitations");
    expect(designFile).toContain("Created Account");
    expect(designFile).toContain("Shopped with Us");
    expect(designFile).toContain("FriendInvite");
    expect(designFile).toContain("120 pts");
    expect(designFile).toContain("Share with Friends and Get Rewards");
    expect(designFile).toContain("Copy your unique referral link.");
    expect(designFile).toContain("Refer Friends FAQs");
    expect(designFile).toContain("Exclusions");
    expect(designFile).toContain("Refunds, Cancellations, & no-shows");
    expect(designFile).toContain("Tracking Disclaimers");
    expect(routeFile).toContain("CustomerReferralScreen");
    expect(routeFile).not.toContain("CustomerProfileDetailScreen");

    const referralFile = readMobileFile("src/screens/CustomerReferralScreen.tsx");

    // `ReferralSubPage` was this screen's hand-rolled shell + card; it adopted the shared
    // sub-page frame on 2026-08-14, so the page's chrome is asserted by its presence rather
    // than by a wrapper name that no longer exists.
    expect(referralFile).toContain("<ProfileSubPageFrame");
    // `ReferralTopBar` was the hand-rolled back row the frame replaced; its guarantee — a
    // titled row with a way back — is asserted on the frame in `profile-subpage-frame`.
    expect(referralFile).not.toContain("ReferralTopBar");
    expect(referralFile).toContain("ReferralEarnCard");
    expect(referralFile).toContain("ReferralInvitationPanel");
    // The hand-rolled strip became the shared `CustomerSectionTabs` on 2026-08-14, which is
    // pinned against Quest's design by `section-tabs-quest-parity`.
    expect(referralFile).toContain("<CustomerSectionTabs");
    expect(referralFile).not.toContain("ReferralInvitationTabs");
    expect(referralFile).toContain("ReferralInvitationTable");

    /*
     * Web's ReferralInvitationPanel still renders a Point column and a green
     * Success pill. Mobile deliberately stopped mirroring that on 2026-09-10:
     * the owner removed quest points from this row, and the status word went
     * with them — it described a points reversal and had nothing left to
     * describe once the points were gone.
     *
     * What mobile shows instead is the two stages of the invitation and the cash
     * the member has earned from that friend. The web fixture is left asserted
     * so the divergence is deliberate and visible, not silent drift.
     */
    expect(designFile).toContain('"Point", "Status"');
    expect(designFile).toContain('status: "Success"');
    expect(referralFile).not.toContain("{tc(row.status)}");
    expect(referralFile).toContain("referralInviteProgress");
    expect(referralFile).toContain("formatReferralEarned");
    // The bespoke green tag became the shared StatusPill on 2026-08-14, which is what gives
    // a Reversed reward its own tone instead of rendering it green like a successful one.
    expect(referralFile).toContain("<StatusPill");
    expect(referralFile).not.toContain("invitationStatusPill");
    // Those were the bespoke pill's own green fill and ink. StatusPill owns the tones now,
    // and holds them per theme — asserted where they live rather than as literals here.
    const pill = readMobileFile("src/components/StatusPill.tsx");
    expect(pill).toContain("successPill");
    expect(pill).toContain("failedPill");
    expect(referralFile).toContain("ReferralStepsSection");
    expect(referralFile).toContain("ReferralFaqsSection");
    /*
     * The gift watermark is gone: it was not part of option A, the design the founder
     * approved in preview on 2026-08-14. Asserted as ABSENT so it cannot drift back in
     * without that being a decision — the asset itself is still in the repo.
     */
    expect(referralFile).not.toContain("referralGiftImage");
    // Hero marketing banner removed — earn card leads the page.
    expect(referralFile).not.toContain("referralHeroBannerImage");
    // The bitmap help bubble went with the hand-rolled accordion on 2026-08-14; the shared
    // CustomerFaqAccordion draws the glyph, which a PNG could never recolour per theme.
    expect(referralFile).toContain("<CustomerFaqAccordion");
    expect(referralFile).not.toContain("helpBubbleIconImage");
    expect(referralFile).toContain("ContentCopyIcon");
    // Premium pass: how-it-works renders as numbered step cards, not the flat banner image.
    expect(referralFile).toContain("stepCard");
    expect(referralFile).not.toContain("referralStepBannerImage");
    // Premium pass: real brand SVG marks replace the text-glyph icons.
    expect(referralFile).toContain("FacebookBrandIcon");
    expect(referralFile).toContain("LinkedInBrandIcon");
    expect(referralFile).toContain("InstagramBrandIcon");
    expect(referralFile).toContain("XBrandIcon");
    expect(referralFile).toContain("shareUrlEncoded");
    expect(referralFile).toContain("openReferralShare");
    expect(referralFile).toContain("handleSocialPress");
    expect(referralFile).toContain("openExternalUrl");
    const externalUrlHelper = fs.readFileSync(
      path.join(mobileRoot, "src/components/openExternalUrl.ts"),
      "utf8",
    );
    expect(externalUrlHelper).toContain("window.open");
    expect(externalUrlHelper).toContain('"_blank"');
    expect(externalUrlHelper).toContain('"noopener,noreferrer"');
    /*
     * Web parity: white surface (the old blue shell #DCEEFF was recolored to white). The
     * NEGATIVE half is the guarantee and is unchanged — the blue must never return. The
     * positive half named this page's own shell, spacing, desktop rhythm, tab id and back
     * link, all of which ProfileSubPageFrame took over on 2026-08-14; they are asserted on
     * the frame in `profile-subpage-frame` and `subpage-content-rhythm` instead.
     */
    expect(referralFile).not.toContain("referralBlueShell");
    expect(referralFile).not.toContain('"#DCEEFF"');
    expect(referralFile).not.toContain("referralSurfaceSpacing");
    expect(referralFile).not.toContain("referralContentDesktop");
    /*
     * Still the page's own — the earn card keeps a desktop variant inside the frame.
     *
     * It was one `earnCardDesktop` until 2026-08-15. The two-tone card (owner call) moved the
     * padding off the card and onto the green band and the white body below it, so the wider
     * desktop inset moved with it. Asserted as APPLIED, not merely declared: the single style
     * this replaced would have gone on satisfying a name check after it stopped being used.
     */
    expect(referralFile).not.toContain("earnCardDesktop");
    for (const variant of ["earnBandDesktop", "earnBodyDesktop"]) {
      expect(referralFile, `${variant} is declared`).toContain(`${variant}: {`);
      expect(referralFile, `${variant} is applied`).toContain(`styles.${variant}`);
    }
    /*
     * 32/40 was this card's own scale — the largest heading in the app. The card adopted the
     * locked section header on 2026-08-14 (option A in preview), so the size lives in
     * `sectionHeaderStyle` and is pinned once by `section-header-lock` for every page.
     */
    expect(referralFile).toContain("earnTitle: sectionHeaderStyle(colors)");
    expect(referralFile).not.toMatch(/fontSize: 34/);
    // The 56pt green copy fill became the app's default box — 44 tall, bordered, white —
    // when the card was aligned to the locked systems (founder call 2026-08-14).
    expect(referralFile).toMatch(/copyField:[\s\S]*minHeight: 44/);
    expect(referralFile).not.toMatch(/minHeight: 56/);
    expect(referralFile).toMatch(/stepCard:[\s\S]*borderRadius: 16/);
    // 24/31 was this page's own heading scale. All three of its headings joined the locked
    // section header on 2026-08-14 and are pinned by `section-header-lock`.
    expect(referralFile).toContain("faqTitle: sectionHeaderStyle(colors)");
    expect(referralFile).not.toContain("Share GoGoCash and track referral rewards from one place.");
    expect(referralFile).not.toContain("Pending rewards");
    expect(referralFile).not.toContain("Completed referrals");
  });

  it("privacy notice page > given Thai alignment legal document > then Expo carries the dated legal contract and shared renderer", () => {
    const routeFile = readMobileFile("app/privacy-notice.tsx");
    const designFile = readMobileFile("src/design/webDesignParity.ts");
    const privacyFile = readMobileFile("src/screens/CustomerPrivacyNoticeScreen.tsx");

    expect(routeFile).toContain("CustomerPrivacyNoticeScreen");
    expect(designFile).toContain("webPrivacyNoticePage");
    expect(designFile).toContain("Effective Date: 2 August 2026");
    expect(designFile).toContain("Last Updated: 2 August 2026");
    expect(designFile).toContain("GOGO HOLDING Thailand Limited Partnership");
    expect(designFile).toContain("This Privacy Notice");
    expect(designFile).toContain("1. Introduction");
    expect(privacyFile).toContain("PrivacyNoticeArticle");
    expect(privacyFile).toContain("LegalMarkdownBlockView");
    expect(privacyFile).toContain("parseLegalMarkdown");
    expect(privacyFile).toContain('useRuntimeLegalDocument("privacy-notice")');
    expect(privacyFile).toContain("legalArticleMaxWidth");
    expect(privacyFile).toContain("CustomerDesktopHeader");
    expect(privacyFile).toContain("CustomerMobileBottomNav");
    expect(privacyFile).toContain("CustomerCookieConsentBanner");
    expect(privacyFile).toContain("CustomerLineOfficialFab");
    expect(privacyFile).toContain("styles.publicLegalPage");
    expect(privacyFile).not.toContain("privacyBluePage");
    expect(privacyFile).not.toContain('backgroundColor: "#DCEEFF"');
    expect(privacyFile).not.toContain("GoGoCash privacy commitments");
    expect(privacyFile).not.toContain("Data we use");
  });

  it("missing orders page > given staging support form > then Expo renders the self service claim flow", () => {
    const routeFile = readMobileFile("app/missing-orders.tsx");
    const designFile = readMobileFile("src/design/webDesignParity.ts");

    expect(designFile).toContain("webMissingOrdersPage");
    expect(designFile).toContain("Self-service form: add your purchase details");
    expect(designFile).toContain("Get help on LINE");
    // Renamed from "Your purchase" on 2026-08-14 (founder call): the heading names the
    // thing being created, matching the sub-section it sits under.
    expect(designFile).toContain("Create Missing Order");
    expect(designFile).toContain("Store or marketplace");
    expect(designFile).toContain("Order ID");
    expect(designFile).toContain("Purchase Amount in THB");
    expect(designFile).toContain("Your GoGoCash account");
    expect(designFile).toContain("User ID");
    expect(designFile).toContain("Extra context");
    expect(designFile).toContain("Screenshots or receipts");
    expect(designFile).toContain("How to get");
    expect(designFile).toContain("Cashback");
    expect(designFile).toContain("Team Support");
    expect(designFile).toContain("Need help with cashback? We're here to assist you.");
    expect(routeFile).toContain("CustomerMissingOrdersScreen");
    expect(routeFile).not.toContain("CustomerUtilityScreen");

    const missingOrdersFile = readMobileFile("src/screens/CustomerMissingOrdersScreen.tsx");

    expect(missingOrdersFile).toContain("MissingOrdersFormPanel");
    expect(missingOrdersFile).toContain("MissingOrdersFormSection");
    expect(missingOrdersFile).toContain("MissingOrdersQuickCards");
    expect(missingOrdersFile).toContain("MissingOrdersFaqSection");
    // The back row, the Profile tab and the page surface are still there; they moved
    // from this page's hand-rolled `MissingOrdersSubPage` / `MissingOrdersTopBar` into
    // the shared `ProfileSubPageFrame` when it adopted the locked layout. The guarantee
    // is unchanged — the owner is not, and `profile-subpage-frame` now asserts it once
    // for every sub-page instead of per screen.
    expect(missingOrdersFile).toContain("ProfileSubPageFrame");
    expect(missingOrdersFile).not.toContain("MissingOrdersSubPage");
    expect(missingOrdersFile).not.toContain("MissingOrdersTopBar");
    expect(missingOrdersFile).not.toContain("Report order");
    expect(missingOrdersFile).not.toContain("Order evidence");
  });

  it("privacy center page > given staging consent preferences screen > then Expo renders the PDPA optional consent layout", () => {
    const routeFile = readMobileFile("app/privacy-center.tsx");
    const designFile = readMobileFile("src/design/webDesignParity.ts");

    expect(designFile).toContain("webPrivacyCenterPage");
    expect(designFile).toContain("Privacy center");
    expect(designFile).toContain("Consent preferences");
    expect(designFile).toContain("We collect this information for the stated purpose under PDPA.");
    expect(designFile).toContain("Get the full GoGoCash experience");
    expect(designFile).toContain("Accept all optional consents");
    expect(designFile).toContain("Optional data uses");
    expect(designFile).toContain("Marketing analytics");
    expect(designFile).toContain("Analytics");
    expect(designFile).toContain("Session replay");
    expect(designFile).toContain("B2B aggregated insights");
    expect(designFile).not.toMatch(/title:\s*"AI credit scoring"/);
    expect(designFile).toContain("unavailablePurposes");
    expect(designFile).toContain("Cashback tracking (required for service)");
    expect(routeFile).toContain("CustomerPrivacyCenterScreen");
    expect(routeFile).not.toContain("CustomerProfileDetailScreen");

    const privacyCenterFile = readMobileFile("src/screens/CustomerPrivacyCenterScreen.tsx");

// 2026-08-14: the page-level wrapper it drew (`PrivacyCenterSubPage`) is
    // ProfileSubPageFrame now — shell, sheet and back bar in one shared component.
    expect(privacyCenterFile).toContain("ProfileSubPageFrame");
    // The back bar is the frame's too — asserted in `profile-subpage-frame`. The page
    // must NOT draw a second one, or a screen reader announces two back controls.
    expect(privacyCenterFile).not.toContain("PrivacyCenterTopBar");
    expect(privacyCenterFile).toContain("ConsentHeroCard");
    expect(privacyCenterFile).toContain("OptionalConsentCard");
    expect(privacyCenterFile).toContain("UnavailableConsentCard");
    expect(privacyCenterFile).toContain("RequiredConsentCard");
    expect(privacyCenterFile).not.toContain("CheckCircle2");
    expect(privacyCenterFile).not.toContain("CheckIcon");
    expect(privacyCenterFile).toMatch(/heroTitle:[\s\S]*color: colors\.ink/);
    // `privacyCenterSurfaceSpacing` was the 18pt gap above the page's own floating card.
    // The frame's sheet meets the back bar directly, so the spacer has nothing to space.
    expect(privacyCenterFile).not.toContain("privacyCenterSurfaceSpacing");
    // `privacyTintShell` was a transparent wrapper with a 780pt magic height. It is gone:
    // the frame supplies the fill, and a lone gapless wrapper around every section
    // swallowed the locked 24 gap — the sections rendered flush until it was removed.
    expect(privacyCenterFile).not.toContain("privacyTintShell");
    // The Profile tab highlight comes from ProfileSubPageFrame, which defaults
    // activeRouteId to "profile". Restating it is the drift the default removes.
    expect(privacyCenterFile).not.toContain("activeRouteId");
    // The back link lives in ProfileSubPageFrame now (asserted in
    // `profile-subpage-frame`), so the page must NOT draw a second one.
    expect(privacyCenterFile).not.toContain('href="/profile"');
    expect(privacyCenterFile).toContain("setOptionalConsent");
    expect(privacyCenterFile).not.toContain("Update preferences");
    expect(privacyCenterFile).not.toContain("GoGoTrack history");
    // Light-mode nested cards keep mint soft fills; shell follows themed card surface.
    // The page surface is the frame's sheet now; its themed tokens are asserted in
    // `customer-privacy-center-dark-mode` against ProfileSubPageFrame.
    expect(privacyCenterFile).not.toMatch(/\n\s*surface: \{/);
    expect(privacyCenterFile).toContain("premiumPanelCardStyle");
    expect(privacyCenterFile).not.toContain('"#DCEEFF"');
    expect(privacyCenterFile).not.toContain('"#10253F"');
    expect(privacyCenterFile).not.toContain('"#B6D3EC"');
  });

  it("favorite brands page > given staging favorite brands screen > then Expo renders the hero and recent brand grid", () => {
    const routeFile = readMobileFile("app/favorite.tsx");
    const designFile = readMobileFile("src/design/webDesignParity.ts");

    expect(designFile).toContain("webFavoriteBrandsPage");
    expect(designFile).toContain("Favorite Brands");
    expect(designFile).toContain("Find Your Brands");
    expect(designFile).toContain(
      "Find your favorite brands, explore new ones, and enjoy cashback on every purchase."
    );
    expect(designFile).toContain("See More");
    expect(designFile).toContain("Recently Visited Brands");
    expect(designFile).toContain("Your Favorite Brands");
    expect(designFile).toContain("Grab Coupon");
    expect(routeFile).toContain("CustomerFavoriteBrandsScreen");
    expect(routeFile).not.toContain("CustomerProfileDetailScreen");

    const favoriteFile = readMobileFile("src/screens/CustomerFavoriteBrandsScreen.tsx");

    // 2026-08-14: the page joined the locked sub-page layout, so the shell, the surface
    // card and the top bar it used to hand-roll (`FavoriteBrandsSubPage`,
    // `FavoriteBrandsTopBar`) are the frame's now. The back link and Profile-tab
    // highlight are asserted in `profile-subpage-frame`, the spacing in
    // `subpage-content-rhythm`, and the removals in `favorite-brands-subpage-layout`.
    expect(favoriteFile).toContain("ProfileSubPageFrame");
    expect(favoriteFile).toContain("RecentlyVisitedBrandsGrid");
    // Final-form alignment 2026-07-11: the grid renders the shared BrandCard
    // (category chip + heart are BrandCard options), no local clone.
    expect(favoriteFile).toContain("<BrandCard");
    expect(favoriteFile).not.toContain("FavoriteBrandCard");
    // Hero redesign 2026-07-11: the hero lives in its own component (the old
    // inline hero + illustration filled a whole phone screen before any
    // brands appeared), and the 32pt page title renders on DESKTOP only —
    // mobile already shows the title in the top bar.
    expect(favoriteFile).toContain('from "@mobile/components/FavoriteBrandsHero"');
    expect(favoriteFile).toMatch(/\{isDesktop \? \(\s*<Text style=\{styles\.pageTitle\}/);
    expect(favoriteFile).toMatch(/pageTitle:[\s\S]*fontSize: 34,[\s\S]*lineHeight: 40/);

    const heroFile = readMobileFile("src/components/FavoriteBrandsHero.tsx");
    // Compact mobile banner: text + small illustration in ONE ROW (~ a third
    // of the old height); desktop keeps the generous web-parity hero.
    expect(heroFile).toContain("favoriteHeroLogoImage");
    expect(heroFile).toContain("favoriteHeroBagImage");
    expect(heroFile).toContain("heroCardDesktop");
    expect(heroFile).toMatch(/heroCard: \{[\s\S]*?flexDirection: "row"/);
    expect(heroFile).toMatch(/heroBag:[\s\S]*height: 96/);
    expect(heroFile).toMatch(/heroBagDesktop:[\s\S]*height: 200/);
    // The GO logo is desktop-only chrome; mobile spends the space on content.
    expect(heroFile).toMatch(/\{isDesktop \? \(\s*<Image[\s\S]*?favoriteHeroLogoImage/);
    expect(favoriteFile).not.toContain('"#DCEEFF"');
    expect(favoriteFile).not.toContain("favoriteBlueShell");
    // VN/PH put Favorites on the bottom nav, so this page must light that tab
    // there and keep Profile lit on TH — same opt-in as Wallet.
    expect(favoriteFile).toContain(
      'activeRouteId={favoritesOwnsBottomNavTab ? "favorite" : "profile"}',
    );
    // The back link lives in ProfileSubPageFrame now (asserted in
    // `profile-subpage-frame`), so the page must NOT draw a second one.
    expect(favoriteFile).not.toContain('href="/profile"');
    expect(heroFile).toContain('href="/shops"');
    expect(favoriteFile).not.toContain("No favorite brands yet");
    expect(favoriteFile).not.toContain("Browse partners");
  });
});
