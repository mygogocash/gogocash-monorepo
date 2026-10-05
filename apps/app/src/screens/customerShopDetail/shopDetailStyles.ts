import { Platform, StyleSheet } from "react-native";

import { mobileShellLayout } from "@mobile/design/webDesignParity";
import { pickThemed, type ThemeColors } from "@mobile/theme/colorPalettes";
import { radii, shadows, spacing, typography } from "@mobile/theme/tokens";
import { sectionHeaderStyle } from "@mobile/theme/sectionHeader";

export function createShopDetailScreenStyles(colors: ThemeColors) {
  return StyleSheet.create({
    viewport: {
      alignItems: "center",
      backgroundColor: colors.background,
      flex: 1,
    },
    skeletonWrap: {
      gap: spacing.md,
      padding: spacing.lg,
      width: "100%",
    },
    skeletonSummary: {
      alignSelf: "center",
      marginTop: -28,
    },
    skeletonBlock: {
      marginTop: spacing.md,
    },
    phoneFrame: {
      backgroundColor: colors.background,
      flex: 1,
      position: "relative",
      width: "100%",
    },
    phoneFrameDualPane: {
      maxWidth: "100%",
    },
    desktopShellFrame: {
      backgroundColor: colors.background,
      flex: 1,
      position: "relative",
      width: "100%",
    },
    desktopContentCap: {
      alignSelf: "center",
      // Shared desktop page rhythm: clear the sticky header, separate sections.
      gap: mobileShellLayout.desktopPageSectionGap,
      paddingTop: mobileShellLayout.desktopPageTopGap,
      width: "100%",
    },
    desktopFooterCap: {
      alignSelf: "center",
      width: "100%",
    },
    pageDesktopFullBleed: {
      paddingHorizontal: 0,
    },
    page: {
      gap: 32,
    },
    desktopFooter: {
      marginTop: 64,
    },
    heroWrap: {
      alignItems: "center",
      paddingBottom: 32,
    },
    // Owner, 2026-09-04: mobile closes the gap under the hero.
    heroWrapMobile: {
      paddingBottom: 0,
    },
    heroBanner: {
      // Follows the 1200x410 banner design ratio at every width — deliberately
      // no minimum-height override: one used to square the frame on phones,
      // making contentFit="cover" crop same-ratio banner art (2400x820 uploads)
      // hard on both sides. Pinned by shop-hero-banner-parity.test.ts.
      aspectRatio: 1200 / 410,
      backgroundColor: "#D9D9D9",
      // #1332 held this at 8 to match the card below. Owner, 2026-09-04, looking
      // at the live page: the cover rounds at 20 and the card at 12, no longer
      // matching. A literal because 20 is not on the frozen radii scale.
      borderRadius: 20,
      overflow: "hidden",
      position: "relative",
      width: "100%",
    },
    heroImage: {
      height: "100%",
      width: "100%",
    },
    // Owner, 2026-10-03 (supersedes #1090): the back circle, top-left on the cover.
    heroBackButton: {
      alignItems: "center",
      backgroundColor: colors.card,
      borderRadius: 20,
      boxShadow: "0 2px 8px rgba(0,0,0,0.16)",
      height: 40,
      justifyContent: "center",
      left: 12,
      position: "absolute",
      top: 12,
      width: 40,
    },
    summaryCard: {
      alignItems: "stretch",
      backgroundColor: colors.card,
      // Owner, 2026-09-04: a full pill at both sizes. Pinned by
      // shop-hero-banner-parity.test.ts.
      borderRadius: radii.chip,
      boxShadow: "0 4px 20px rgba(0,0,0,0.12)",
      flexDirection: "column",
      gap: 12,
      // #1090 — straddle the banner's bottom edge by a CONSTANT share of the
      // banner height, not a constant pixel count. heroBanner is aspectRatio
      // 1200/410 with no fixed height, so a flat `-39` was 9.5% of the art on
      // desktop but 33% on a 375px phone, where it covered the brand logo.
      // Percentage margins resolve against the parent's WIDTH (CSS and Yoga
      // alike) and heroWrap's width equals the banner's, so -3.25% of width is
      // 9.51% of banner height everywhere: 0.0951 / (1200 / 410) = 0.0325.
      // Desktop is unchanged (1200 x 0.0325 = 39px). Pinned by
      // shop-hero-banner-parity.test.ts.
      marginTop: "-3.25%",
      paddingHorizontal: 18,
      paddingVertical: 12,
      width: "90%",
      zIndex: 2,
    },
    // Owner, 2026-09-04: mobile insides only — 20 on the left, 8 everywhere else.
    summaryCardMobile: {
      // 10px further over the banner than the shared -3.25%, kept as a share of
      // the width so it does not become a fixed pull on a narrow phone.
      marginTop: "-6.16%",
      paddingBottom: 8,
      paddingLeft: 20,
      paddingRight: 8,
      paddingTop: 8,
    },
    summaryCardDesktop: {
      alignItems: "center",
      alignSelf: "center",
      flexDirection: "row",
      gap: 10,
      maxWidth: 720,
      // Owner, 2026-09-04: mobile fits its content; desktop keeps the 68pt card.
      minHeight: 68,
      // Owner, 2026-09-04: 22 on the left, 18 everywhere else.
      paddingBottom: 18,
      paddingLeft: 22,
      paddingRight: 18,
      paddingTop: 18,
      width: "100%",
    },
    summaryTitleWrap: {
      flex: 1,
      justifyContent: "center",
      minWidth: 0,
    },
    summaryTitleWrapDesktop: {
      minHeight: 48,
    },
    summaryTitleMobile: {
      fontSize: 20,
      lineHeight: 22,
      width: "100%",
    },
    summaryMobileRow: {
      alignItems: "center",
      flexDirection: "row",
      gap: 10,
      width: "100%",
    },
    // Mobile row is tight (295px inner at 400px viewport): slim the heart and
    // Shop Now so the flexed brand-name column keeps ~80px and short names
    // stay on one line instead of breaking mid-word.
    favoriteButtonCompact: {
      height: 44,
      width: 44,
    },
    // Owner, 2026-09-04: mobile only — same insides as the category tag, and no
    // fixed height, so the padding sets the height. Deliberately under the 44pt
    // tap floor; raised with them and they chose the tighter button.
    shopNowButtonCompact: {
      minWidth: 0,
      paddingHorizontal: 14,
      paddingVertical: 8,
    },
    // Owner, 2026-09-04: desktop size. Mobile overrides it below at 18.
    summaryTitle: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 28,
      fontWeight: "600",
      lineHeight: 34,
    },
    // #1090 — the reference stages a bare heart on the card, no chip behind it.
    // The 48pt box stays (touch target); only the fill and border go.
    favoriteButton: {
      alignItems: "center",
      backgroundColor: "transparent",
      borderRadius: radii.chip,
      flexShrink: 0,
      height: 48,
      justifyContent: "center",
      width: 48,
    },
    shopNowButton: {
      alignItems: "center",
      backgroundColor: pickThemed(colors, colors.ink, colors.primary),
      borderRadius: radii.chip,
      flexShrink: 0,
      justifyContent: "center",
      minWidth: 126,
      paddingHorizontal: 18,
    },
    // Desktop keeps its fixed height; mobile lets the padding set it.
    shopNowButtonDesktop: {
      height: 48,
    },
    shopNowText: {
      color: colors.white,
      fontFamily: typography.family,
      fontSize: 20,
      fontWeight: "600",
    },
    // Owner, 2026-09-04: mobile only. Desktop is theirs to do later.
    shopNowTextCompact: {
      fontSize: 15,
    },
    detailGrid: {
      gap: 32,
      width: "100%",
    },
    detailGridDesktop: {
      flexDirection: "row",
      gap: 80,
    },
    leftColumn: {
      gap: 40,
      minWidth: 0,
    },
    leftColumnDesktop: {
      flexBasis: 400,
      flexGrow: 0,
      flexShrink: 0,
    },
    rightColumn: {
      gap: 56,
      minWidth: 0,
    },
    rightColumnDesktop: {
      flexBasis: 0,
      flexGrow: 1,
      flexShrink: 1,
    },
    cashbackRail: {
      gap: 24,
    },
    cashbackHeader: {
      alignItems: "baseline",
      flexDirection: "row",
      flexWrap: "wrap",
      gap: 16,
      justifyContent: "space-between",
      width: "100%",
    },
    cashbackLabel: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 22,
      fontWeight: typography.bodyWeight,
      lineHeight: 24,
    },
    cashbackValue: {
      color: colors.primary,
      flexShrink: 0,
      fontFamily: typography.family,
      fontSize: 40,
      fontWeight: "600",
      lineHeight: 42,
    },
    tagRow: {
      flexDirection: "row",
      flexWrap: "wrap",
      gap: 10,
    },
    // Owner, 2026-09-04: the category chip is deliberately shorter than the
    // 44pt tap floor. Raised with them, and they chose the tighter box.
    categoryTag: {
      alignItems: "center",
      backgroundColor: colors.background,
      borderColor: colors.border,
      borderRadius: radii.chip,
      borderWidth: 1,
      boxShadow: "0 1px 3px rgba(0,0,0,0.05)",
      flexDirection: "row",
      gap: 8,
      paddingHorizontal: 14,
      paddingVertical: 6,
    },
    extraTag: {
      alignItems: "center",
      backgroundColor: pickThemed(colors, "#F7FDFB", colors.card),
      borderColor: pickThemed(colors, "#C8EBE0", colors.border),
      borderRadius: radii.chip,
      borderWidth: 1,
      flexDirection: "row",
      gap: 8,
      minHeight: 40,
      paddingHorizontal: 14,
      paddingVertical: 8,
    },
    fireIcon: {
      fontSize: 17,
      lineHeight: 18,
    },
    tagText: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: "500",
      lineHeight: 18,
    },
    tagStrong: {
      color: colors.primaryDark,
      fontWeight: "600",
    },
    rateDetails: {
      borderTopColor: colors.border,
      borderTopWidth: 1,
      gap: 12,
      paddingTop: 14,
    },
    disclaimer: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: typography.bodyWeight,
      lineHeight: 24,
    },
    rateSummaryRow: {
      alignItems: "baseline",
      flexDirection: "row",
      gap: 16,
      justifyContent: "space-between",
    },
    // Quiet secondary info — bright 16px ink competed with the mint hero rate
    // above and out-shouted the surrounding disclaimers (design feedback
    // 2026-07-10).
    rateSummaryText: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: typography.bodyWeight,
      lineHeight: 20,
    },
    // #955 — recognizable Max cap fact (stronger than disclaimer prose).
    maxCapText: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: "600",
      lineHeight: 20,
    },
    productRateList: {
      borderTopColor: colors.border,
      borderTopWidth: 1,
    },
    productRateRow: {
      alignItems: "center",
      borderBottomColor: colors.border,
      borderBottomWidth: 1,
      flexDirection: "row",
      gap: 12,
      justifyContent: "space-between",
      paddingVertical: 11,
    },
    productRateName: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: typography.bodyWeight,
    },
    productRateValue: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 17,
      fontWeight: "600",
    },
    productRateToggle: {
      alignItems: "center",
      paddingVertical: 12,
    },
    productRateToggleText: {
      color: colors.primaryDark,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: "600",
    },
    // The chip sits in a column, not the tag row, so it has to stop itself from
    // stretching the full width the way the other tags never have to.
    upsizeTag: {
      alignSelf: "flex-start",
    },
    // Upsize highlight (owner pick, 2026-09-04, "A's rows, C's tag"). A boosted
    // line keeps the row geometry every other line has; only its name darkens,
    // its rate turns green, and the rate it replaced sits beside it struck out.
    productRateNameUp: {
      color: colors.ink,
    },
    productRateValueGroup: {
      alignItems: "baseline",
      columnGap: 6,
      flexDirection: "row",
    },
    productRateValueUp: {
      color: colors.primaryDark,
      fontVariant: ["tabular-nums"],
      fontWeight: "700",
    },
    productRateWas: {
      color: colors.muted,
      fontSize: 13,
      fontVariant: ["tabular-nums"],
      fontWeight: typography.bodyWeight,
      opacity: 0.75,
      textDecorationLine: "line-through",
    },
    noteBox: {
      backgroundColor: pickThemed(colors, "#F7FDFB", colors.card),
      borderColor: pickThemed(colors, "#C8EBE0", colors.border),
      borderRadius: 12,
      borderWidth: 1,
      paddingHorizontal: 12,
      paddingVertical: 12,
    },
    noteTitle: {
      color: colors.primaryDark,
      fontFamily: typography.family,
      fontSize: 13,
      fontWeight: "600",
      letterSpacing: 0.4,
      lineHeight: 16,
      marginBottom: 6,
    },
    noteBody: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: typography.bodyWeight,
      lineHeight: 22,
    },
    trackingSection: {
      gap: 24,
    },
    sectionTitle: sectionHeaderStyle(colors),
    trackingRow: {
      flexDirection: "row",
      justifyContent: "space-between",
    },
    trackingItemWrap: {
      // flex-start, not center: centring made the connector's position depend on the
      // TALLEST step in the row, so a short step's connector was placed by its neighbour.
      alignItems: "flex-start",
      flex: 1,
      flexDirection: "row",
    },
    trackingItem: {
      alignItems: "center",
      flex: 1,
      gap: 6,
    },
    trackingConnector: {
      borderBottomColor: colors.border,
      borderBottomWidth: 1,
      flex: 0.35,
      // Half the 24px TrackingIcon, measured from the top of the step — so the line meets
      // the icon centre regardless of how tall the label/detail/subtitle stack below it
      // grows. The previous -34 was tuned against one snapshot and drifted with content.
      marginTop: 12,
    },
    trackingLabel: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 13,
      fontWeight: "500",
      lineHeight: 15,
      textAlign: "center",
    },
    trackingDetail: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 13,
      fontWeight: typography.bodyWeight,
      lineHeight: 15,
      textAlign: "center",
    },
    trackingSubtitle: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 13,
      fontWeight: typography.bodyWeight,
      lineHeight: 13,
      textAlign: "center",
    },
    referralCard: {
      backgroundColor: colors.card,
      borderColor: pickThemed(colors, "#C8EBE0", colors.border),
      borderRadius: 20,
      borderWidth: 1,
      gap: 14,
      padding: 18,
      boxShadow: shadows.cardCss,
    },
    referralIcon: {
      alignItems: "center",
      backgroundColor: colors.primarySoft,
      borderRadius: radii.md,
      height: 52,
      justifyContent: "center",
      width: 52,
    },
    referralCopy: {
      gap: 6,
    },
    referralTitle: {
      color: colors.primaryDark,
      fontFamily: typography.family,
      fontSize: 22,
      fontWeight: "700",
    },
    referralSubtitle: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 17,
      fontWeight: "600",
      lineHeight: 20,
    },
    referralBody: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: typography.bodyWeight,
      lineHeight: 22,
    },
    shareButton: {
      alignItems: "center",
      alignSelf: "flex-start",
      backgroundColor: colors.primary,
      borderRadius: radii.chip,
      flexDirection: "row",
      gap: 8,
      minHeight: 38,
      paddingHorizontal: 18,
    },
    shareButtonText: {
      color: colors.onPrimary,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: "700",
    },
    questBannerFrame: {
      overflow: "hidden",
      width: "100%",
    },
    questBannerImage: {
      height: "100%",
      width: "100%",
    },
    termsPanel: {
      backgroundColor: colors.card,
      borderColor: colors.border,
      borderRadius: 20,
      borderWidth: 1,
      gap: 16,
      padding: 18,
    },
    termsHeader: {
      alignItems: "center",
      flexDirection: "row",
      gap: 12,
    },
    termsEmoji: {
      fontSize: 28,
      lineHeight: 28,
    },
    termsTitleWrap: {
      flex: 1,
      gap: 2,
    },
    termsSubtitle: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: typography.bodyWeight,
    },
    termsSectionTitle: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 17,
      fontWeight: "600",
    },
    termsList: {
      gap: 10,
    },
    termBulletRow: {
      alignItems: "flex-start",
      flexDirection: "row",
      gap: 8,
    },
    termBulletDot: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 17,
      lineHeight: 22,
    },
    termBulletText: {
      color: colors.muted,
      flex: 1,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: typography.bodyWeight,
      lineHeight: 22,
    },
    // #466 — preserve admin newlines in freeform custom T&Cs (esp. web).
    termsFreeformBody: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: typography.bodyWeight,
      lineHeight: 22,
      ...(Platform.OS === "web"
        ? ({ whiteSpace: "pre-wrap" } as object)
        : null),
    },
    relatedSection: {
      gap: 18,
    },
    relatedRow: {
      gap: 12,
      paddingRight: spacing.md,
    },
  });
}
