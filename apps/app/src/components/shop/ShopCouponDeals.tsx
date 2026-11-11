import { Image, StyleSheet, View } from "react-native";
import { cutMoney2 } from "@gogocash/contracts";
import { useEffect, useRef, useState } from "react";
import { useIntl } from "react-intl";

import walletNoDataImage from "../../../assets/wallet-no-data.png";
import type { CustomerAccountResourceStatus } from "@mobile/account/customerAccountResource";
import {
  createCouponEventId,
  recordCouponEngagement,
} from "@mobile/api/couponAnalytics";
import type { ShopCoupon } from "@mobile/api/shopCouponTypes";
// Same "Now to <date>" presentation as the upsize chip, so a member reads one
// date format across the brand page.
import { formatUpsizeEndDate } from "@mobile/api/upsizeEndDate";
import { trackCouponCopied, trackCouponViewed } from "@mobile/analytics/events";
import { MotionPressable } from "@mobile/components/MotionPressable";
import { Skeleton, SkeletonText } from "@mobile/components/Skeleton";
import { useToast } from "@mobile/hooks/useToast";
import { useCopy } from "@mobile/i18n/useCopy";
import { getMobileEnv } from "@mobile/config/env";
import { copyToClipboard } from "@mobile/lib/clipboard";
import { playHaptic } from "@mobile/lib/hapticMoment";
import { ArrowRight as ArrowRightIcon } from "@mobile/theme/icons";
import { Text } from "@mobile/theme/AppText";
import type { ThemeColors } from "@mobile/theme/colorPalettes";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import { motion } from "@mobile/theme/motion";
import { radii, spacing, typography } from "@mobile/theme/tokens";
import { sectionHeaderStyle } from "@mobile/theme/sectionHeader";

type ShopCouponDealsProps = {
  brandId: string;
  /** Shown at the head of each coupon, the way the brand's own posts do. */
  brandName: string;
  coupons: readonly ShopCoupon[];
  emptySubtitle: string;
  emptyTitle: string;
  onRetry: () => void;
  onUseCoupon: (coupon: ShopCoupon) => void;
  status: CustomerAccountResourceStatus;
  title: string;
  /**
   * Off where the page's own top bar already names the list (the /coupons
   * browse), so the title is not printed twice. `title` still labels the
   * loading state.
   */
  showTitle?: boolean;
};

function formatDiscount(coupon: ShopCoupon): string | null {
  const { discount } = coupon;
  if (discount === null || coupon.discountType === null) return null;
  // #3106: cut to 2 decimals, never rounded.
  const value = Number.isInteger(discount) ? discount : cutMoney2(discount).toFixed(2);
  return coupon.discountType === "cash"
    ? coupon.discountCurrency
      ? `${coupon.discountCurrency} ${value} off`
      : `${value} off`
    : `${value}% off`;
}

/**
 * The one line that carries the saving: the discount, plus the cap when admin
 * set one. "8% off, up to THB 100".
 */
function formatHeadline(
  coupon: ShopCoupon,
  withCap: (discount: string, cap: string) => string,
): string | null {
  const discount = formatDiscount(coupon);
  if (!discount) return null;
  if (coupon.maxCap === null) return discount;
  const currency = coupon.maxCapCurrency ? `${coupon.maxCapCurrency} ` : "";
  return withCap(discount, `${currency}${coupon.maxCap}`);
}

/**
 * Who it is for and what it takes to qualify, built from the structured fields
 * so it reads the same on every coupon. Empty when admin set neither.
 */
/**
 * How many times one person may use this coupon, or null when the coupon is
 * old enough never to have stored it. `usagePerUser` is the concrete number;
 * `oneTimeUse` is the switch that sets it to 1, and is the only thing a legacy
 * row carries.
 */
function usesPerPerson(coupon: ShopCoupon): number | null {
  if (coupon.usagePerUser !== null) return coupon.usagePerUser;
  return coupon.oneTimeUse === true ? 1 : null;
}

function formatConditions(
  coupon: ShopCoupon,
  labels: {
    minimumSpend: string;
    noMinimum: string;
    perPerson: (count: number) => string;
  },
): string | null {
  const parts: string[] = [];
  if (coupon.eligibility) parts.push(coupon.eligibility);
  // Owner, 2026-09-05: the per-user limit reads with eligibility. Without it a
  // one-per-person coupon still announced "Unlimited for you all!", which is
  // about total stock and says nothing about how often one person may use it.
  const perPerson = usesPerPerson(coupon);
  if (perPerson !== null && perPerson > 0) {
    parts.push(labels.perPerson(perPerson));
  }
  parts.push(
    coupon.minimumSpend
      ? `${labels.minimumSpend} ${coupon.minimumSpendCurrency ?? ""} ${coupon.minimumSpend}`
          .replace(/\s+/g, " ")
          .trim()
      : labels.noMinimum,
  );
  return parts.length > 0 ? parts.join(" · ") : null;
}

export function ShopCouponDeals({
  brandId,
  brandName,
  coupons,
  emptySubtitle,
  emptyTitle,
  onRetry,
  onUseCoupon,
  showTitle = true,
  status,
  title,
}: ShopCouponDealsProps) {
  const styles = useThemedStyles(createStyles);
  const tc = useCopy();

  return (
    <View style={styles.section}>
      {showTitle ? <Text style={styles.sectionTitle}>{tc(title)}</Text> : null}
      {status === "loading" ? <DealsLoadingState title={title} /> : null}
      {status === "error" || status === "offline" || status === "disabled" ? (
        <DealsErrorState onRetry={onRetry} />
      ) : null}
      {(status === "empty" || status === "ready") && coupons.length === 0 ? (
        <DealsEmptyState
          emptySubtitle={emptySubtitle}
          emptyTitle={emptyTitle}
        />
      ) : null}
      {coupons.length > 0 ? (
        <View accessibilityRole="list" style={styles.couponList}>
          {coupons.map((coupon) => (
            // A coupon that knows its own brand wins over the list's brand:
            // the cross-brand browse (#2611) renders rows from many brands in
            // one list, while a shop page's coupons carry no brand of their own
            // and fall back to the single brand the page is about.
            <ShopCouponCard
              brandId={coupon.brandId ?? brandId}
              brandName={coupon.brandName ?? brandName}
              coupon={coupon}
              key={coupon.id}
              onUseCoupon={onUseCoupon}
            />
          ))}
        </View>
      ) : null}
    </View>
  );
}

function DealsLoadingState({ title }: { title: string }) {
  const styles = useThemedStyles(createStyles);
  const tc = useCopy();
  return (
    /*
     * #1868 — the shimmer used to be silent. Skeleton.tsx hides every
     * placeholder from assistive tech on purpose (Skeleton.tsx:20-21,:31-41),
     * so the announcement has to live on the WRAPPER: one progressbar with one
     * human label, rather than a screen reader walking four decorative blocks.
     * Same shape as CustomerRouteState.tsx:169-178.
     *
     * The label reuses the section's own `title` rather than a new "Loading
     * deals" string: the caller already decides what this section is called, so
     * composing keeps the two in step and needs no new catalog key.
     */
    <View
      accessibilityLabel={`${tc("Loading…")} ${tc(title)}`}
      accessibilityLiveRegion="polite"
      accessibilityRole="progressbar"
      style={styles.loadingCard}
      testID="shop-coupon-loading"
    >
      <Skeleton height={24} width="35%" />
      <SkeletonText lines={3} />
    </View>
  );
}

function DealsErrorState({ onRetry }: { onRetry: () => void }) {
  const styles = useThemedStyles(createStyles);
  const tc = useCopy();
  return (
    <View style={styles.statusCard}>
      <Text style={styles.statusText}>
        {tc("We could not load deals right now.")}
      </Text>
      <MotionPressable
        accessibilityLabel={tc("Retry loading deals")}
        accessibilityRole="button"
        onPress={onRetry}
        pressScale={motion.scale.subtlePress}
        style={styles.retryButton}
      >
        <Text style={styles.retryText}>{tc("Retry")}</Text>
      </MotionPressable>
    </View>
  );
}

function DealsEmptyState({
  emptySubtitle,
  emptyTitle,
}: {
  emptySubtitle: string;
  emptyTitle: string;
}) {
  const styles = useThemedStyles(createStyles);
  const tc = useCopy();
  return (
    <View style={styles.emptyCard}>
      <Image
        accessibilityLabel="No deals available"
        alt="No deals available"
        resizeMode="contain"
        source={walletNoDataImage}
        style={styles.emptyImage}
      />
      <Text style={styles.emptyTitle}>{tc(emptyTitle)}</Text>
      <Text style={styles.emptySubtitle}>{tc(emptySubtitle)}</Text>
    </View>
  );
}

function ShopCouponCard({
  brandId,
  brandName,
  coupon,
  onUseCoupon,
}: {
  brandId: string;
  brandName: string;
  coupon: ShopCoupon;
  onUseCoupon: (coupon: ShopCoupon) => void;
}) {
  const styles = useThemedStyles(createStyles);
  const { colors } = useTheme();
  const tc = useCopy();
  const toast = useToast();
  const { locale } = useIntl();
  const headline = formatHeadline(coupon, (discount, cap) =>
    tc("{discount}, up to {cap}", { cap, discount }),
  );
  const conditions = formatConditions(coupon, {
    minimumSpend: tc("Min spend"),
    noMinimum: tc("No minimum spend"),
    perPerson: (count) =>
      count === 1
        ? tc("One use per person")
        : tc("{count} uses per person", { count }),
  });
  // Admin types this in a textarea, so it arrives with hard line breaks. The
  // card flows it as one paragraph instead of honouring where they hit return.
  const adminNote = coupon.description?.replace(/\s+/g, " ").trim() || null;
  const endsOn = formatUpsizeEndDate(coupon.endDate, locale);
  const period = endsOn ? tc("Now to {date}", { date: endsOn }) : null;
  const apiUrl = getMobileEnv().apiUrl;
  const viewEventId = useRef(createCouponEventId("view"));
  const [termsExpanded, setTermsExpanded] = useState(false);
  const hasVisibleCode = coupon.codeEnabled && Boolean(coupon.code);
  const discountType = coupon.discountType ?? undefined;

  useEffect(() => {
    void recordCouponEngagement({
      apiUrl,
      couponId: coupon.id,
      eventId: viewEventId.current,
      eventType: "view",
    });
    trackCouponViewed(null, {
      couponId: coupon.id,
      brandId,
      discountType,
      sourceSection: "shop_detail",
    });
  }, [apiUrl, brandId, coupon.id, discountType]);

  const handleCopyCode = () => {
    if (!coupon.code) return;
    void copyToClipboard(coupon.code).then((copied) => {
      if (!copied) return;
      toast.show(tc("Copied to clipboard"));
      playHaptic("valueCopied");
      void recordCouponEngagement({
        apiUrl,
        couponId: coupon.id,
        eventId: createCouponEventId("copy"),
        eventType: "copy",
      });
      trackCouponCopied(null, {
        couponId: coupon.id,
        brandId,
        discountType,
        sourceSection: "shop_detail",
      });
    });
  };

  const handleLongPressCode = () => {
    playHaptic("longPressMenu");
    handleCopyCode();
  };

  const handleCodeAccessibilityAction = (event: {
    nativeEvent: { actionName: string };
  }) => {
    if (event.nativeEvent.actionName === "copy") {
      handleCopyCode();
    }
  };

  const handleUseCoupon = () => {
    trackCouponCopied(null, {
      couponId: coupon.id,
      brandId,
      discountType,
      sourceSection: "shop_detail",
    });
    onUseCoupon(coupon);
  };

  return (
    <View accessibilityLabel={coupon.name} accessibilityRole="summary">
      <View style={styles.couponBody}>
        <Text style={styles.couponBrand} testID="coupon-brand">
          {brandName}
        </Text>
        <Text style={styles.couponName} testID="coupon-name">
          {coupon.name}
        </Text>
        {headline ? (
          <View style={styles.headlineBand}>
            <Text style={styles.headlineText} testID="coupon-headline">
              {headline}
            </Text>
          </View>
        ) : null}
        {conditions ? (
          <Text style={styles.conditionsText} testID="coupon-conditions">
            {conditions}
          </Text>
        ) : null}
        {/* Owner, 2026-09-05: a coupon is either limited with a quantity admin
            typed, or unlimited — the line always says which. The count is the
            amount admin set, not what is left: "first 40 persons" is a claim
            about the size of the offer, so it must not tick down as codes go.
            Older coupons that never stored an amount fall back to the
            remaining count, which is the only number they have. */}
        <Text style={styles.quantityText} testID="coupon-quantity">
          {coupon.remainingQuantity !== null
            ? tc("Limited for first {count} persons only!", {
                count: coupon.totalQuantity ?? coupon.remainingQuantity,
              })
            : tc("Unlimited for you all!")}
        </Text>
        {period ? (
          <Text style={styles.periodText} testID="coupon-period">
            {period}
          </Text>
        ) : null}
        <View style={styles.perforation}>
          <View
            style={[styles.perforationNotch, styles.perforationNotchLeft]}
          />
          <View
            style={[styles.perforationNotch, styles.perforationNotchRight]}
          />
        </View>
        {hasVisibleCode ? (
          <MotionPressable
            accessibilityActions={[
              {
                name: "copy",
                label: `${tc("Copy code")} ${coupon.code}`,
              },
            ]}
            accessibilityLabel={`${tc("Copy code")} ${coupon.code}`}
            accessibilityRole="button"
            onAccessibilityAction={handleCodeAccessibilityAction}
            onLongPress={handleLongPressCode}
            onPress={handleCopyCode}
            pressScale={motion.scale.subtlePress}
            style={styles.actionPill}
          >
            <Text style={styles.actionLabel}>
              {tc("Get code")}{" "}
              <Text style={styles.actionCode}>{coupon.code}</Text>
            </Text>
            <View style={styles.actionArrow}>
              <ArrowRightIcon
                color={colors.onPrimaryDark}
                size={18}
                strokeWidth={2}
              />
            </View>
          </MotionPressable>
        ) : coupon.codeEnabled ? (
          <Text accessibilityRole="alert" style={styles.unavailableText}>
            {tc("Coupon code unavailable")}
          </Text>
        ) : coupon.linkAvailable ? (
          <MotionPressable
            accessibilityLabel={`${tc("Get code now!")} ${coupon.name}`}
            accessibilityRole="button"
            onPress={handleUseCoupon}
            pressScale={motion.scale.subtlePress}
            style={styles.actionPill}
          >
            <Text style={styles.actionLabel}>{tc("Get code now!")}</Text>
            <View style={styles.actionArrow}>
              <ArrowRightIcon
                color={colors.onPrimaryDark}
                size={18}
                strokeWidth={2}
              />
            </View>
          </MotionPressable>
        ) : (
          <Text accessibilityRole="alert" style={styles.unavailableText}>
            {tc("Coupon link unavailable")}
          </Text>
        )}
      </View>
      {coupon.termsAndConditions || adminNote ? (
        <View style={styles.termsSection}>
          <MotionPressable
            accessibilityLabel={`${tc("Read terms & conditions for")} ${coupon.name}`}
            accessibilityRole="button"
            accessibilityState={{ expanded: termsExpanded }}
            onPress={() => setTermsExpanded((expanded) => !expanded)}
            pressScale={motion.scale.subtlePress}
            style={styles.termsButton}
          >
            <Text style={styles.termsButtonText}>
              {tc(
                termsExpanded
                  ? "Hide terms & conditions"
                  : "Read terms & conditions",
              )}
            </Text>
          </MotionPressable>
          {termsExpanded ? (
            <>
              {/* Owner, 2026-09-05: admin's own sentence used to print on the
                  face of the coupon, where it repeated the discount, the cap,
                  the minimum spend and the dates the structured fields already
                  carry — and contradicted them whenever those changed. It sits
                  with the terms now, above them, for the reader who opens the
                  panel. */}
              {adminNote ? (
                <Text
                  style={styles.termsText}
                  testID="coupon-terms-description"
                >
                  {adminNote}
                </Text>
              ) : null}
              {coupon.termsAndConditions ? (
                <Text style={styles.termsText}>
                  {coupon.termsAndConditions}
                </Text>
              ) : null}
            </>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

function createStyles(colors: ThemeColors) {
  return StyleSheet.create({
    section: {
      gap: spacing.lg,
    },
    sectionTitle: sectionHeaderStyle(colors),
    couponList: {
      gap: spacing.md,
    },
    // Owner pick, 2026-09-05 ("Design D"): the shape GoGoCash already posts on
    // social — the saving on a solid brand-green band, a dashed tear, and the
    // code in the pill below it. The dark cap the posts carry was dropped on
    // owner review, 2026-09-05.
    couponBody: {
      alignItems: "center",
      backgroundColor: colors.card,
      // 26 is off the frozen radii scale, so it is a literal on purpose.
      borderRadius: 26,
      // The same soft lift as the hero summary card, in place of the 1px
      // border the card used to draw — the reference posts float, they are
      // not outlined.
      boxShadow: "0 4px 20px rgba(0,0,0,0.12)",
      gap: spacing.sm,
      paddingBottom: 18,
      paddingHorizontal: 20,
      paddingTop: 22,
    },
    couponBrand: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 22,
      fontWeight: "700",
      textAlign: "center",
    },
    couponName: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 17,
      fontStyle: "italic",
      fontWeight: "500",
      letterSpacing: 1.2,
      textAlign: "center",
      textTransform: "uppercase",
    },
    // A highlighter, not a wash: brand green carries dark ink at 8.7:1, where
    // the app's pale mint measures 1.13:1 on a white card and says nothing.
    headlineBand: {
      alignSelf: "stretch",
      backgroundColor: colors.primary,
      borderRadius: radii.sm,
      paddingHorizontal: 14,
      paddingVertical: 10,
      // Owner, 2026-09-05: the band sits slightly off square, like a marker
      // stroke. The text inside carries its own tilt on top of this one.
      transform: [{ rotate: "-2deg" }],
    },
    headlineText: {
      color: colors.onPrimaryDark,
      fontFamily: typography.family,
      fontSize: 22,
      fontVariant: ["tabular-nums"],
      fontWeight: "700",
      textAlign: "center",
      // Owner, 2026-09-05: the words land at -1deg ON SCREEN. The band around
      // them is already at -2deg and a child's rotation adds to its parent's,
      // so +1 here is what renders as -1.
      transform: [{ rotate: "1deg" }],
    },
    conditionsText: {
      // Deep green, not the brand green: at 13.5px the brand green measures
      // 2.97:1 on a white card, well under the 4.5 floor. This one is 7.91:1.
      color: colors.accent,
      fontFamily: typography.family,
      fontSize: 15,
      lineHeight: 19,
      textAlign: "center",
    },
    quantityText: {
      color: colors.primaryDark,
      fontFamily: typography.family,
      fontSize: 20,
      fontStyle: "italic",
      fontWeight: "700",
      textAlign: "center",
    },
    periodText: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 15,
      fontStyle: "italic",
      fontVariant: ["tabular-nums"],
      textAlign: "center",
    },
    // The dashed tear, with a notch bitten out of each edge of the card.
    perforation: {
      alignSelf: "stretch",
      borderColor: colors.border,
      borderStyle: "dashed",
      borderTopWidth: 1,
      marginBottom: 4,
      marginTop: 14,
      position: "relative",
    },
    perforationNotch: {
      backgroundColor: colors.background,
      borderRadius: radii.chip,
      height: 16,
      position: "absolute",
      top: -8,
      width: 16,
    },
    perforationNotchLeft: {
      left: -28,
    },
    perforationNotchRight: {
      right: -28,
    },
    actionPill: {
      alignItems: "center",
      alignSelf: "stretch",
      borderColor: colors.border,
      borderRadius: radii.chip,
      borderWidth: 1,
      flexDirection: "row",
      // Owner, 2026-09-05: [18][label][10][arrow][6]. The label takes the space
      // that is left and centres its text inside it, so the gap to the arrow is
      // a real 10 rather than whatever the text happened to leave over.
      gap: spacing.sm,
      minHeight: 52,
      paddingLeft: 18,
      paddingRight: 6,
    },
    actionLabel: {
      color: colors.ink,
      flex: 1,
      fontFamily: typography.family,
      fontSize: 20,
      fontWeight: "700",
      textAlign: "center",
    },
    actionCode: {
      fontWeight: "500",
      letterSpacing: 1.2,
    },
    actionArrow: {
      alignItems: "center",
      backgroundColor: colors.primary,
      borderRadius: radii.chip,
      height: 40,
      justifyContent: "center",
      width: 40,
    },
    metaText: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 15,
      lineHeight: 20,
    },
    codeRow: {
      alignItems: "center",
      backgroundColor: colors.fieldMuted,
      borderColor: colors.borderStrong,
      borderRadius: radii.md,
      borderWidth: 1,
      flexDirection: "row",
      gap: spacing.sm,
      justifyContent: "space-between",
      marginTop: spacing.xs,
      minHeight: 46,
      paddingHorizontal: spacing.md,
    },
    codeText: {
      color: colors.ink,
      flex: 1,
      fontFamily: typography.family,
      fontSize: 17,
      fontWeight: "700",
      letterSpacing: 0.5,
    },
    copyButton: {
      alignItems: "center",
      flexDirection: "row",
      gap: 6,
      minHeight: 44,
      paddingHorizontal: spacing.sm,
    },
    copyText: {
      color: colors.primaryDark,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: "700",
    },
    useButton: {
      alignItems: "center",
      alignSelf: "flex-start",
      backgroundColor: colors.primary,
      borderRadius: radii.chip,
      justifyContent: "center",
      marginTop: spacing.xs,
      minHeight: 44,
      paddingHorizontal: spacing.lg,
    },
    useButtonText: {
      color: colors.onPrimary,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: "700",
    },
    unavailableText: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: "600",
      marginTop: spacing.xs,
    },
    termsSection: {
      borderTopColor: colors.border,
      borderTopWidth: 1,
      gap: spacing.sm,
      marginTop: spacing.xs,
      paddingTop: spacing.sm,
    },
    termsButton: {
      alignSelf: "flex-start",
      minHeight: 44,
      justifyContent: "center",
    },
    termsButtonText: {
      color: colors.primaryDark,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: "700",
    },
    termsText: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 15,
      lineHeight: 20,
    },
    loadingCard: {
      backgroundColor: colors.card,
      borderRadius: radii.lg,
      gap: spacing.md,
      padding: spacing.lg,
    },
    statusCard: {
      alignItems: "center",
      backgroundColor: colors.card,
      borderColor: colors.border,
      borderRadius: radii.lg,
      borderWidth: 1,
      gap: spacing.md,
      padding: spacing.lg,
    },
    statusText: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 17,
      textAlign: "center",
    },
    retryButton: {
      alignItems: "center",
      backgroundColor: colors.primarySoft,
      borderRadius: radii.chip,
      justifyContent: "center",
      minHeight: 44,
      paddingHorizontal: spacing.lg,
    },
    retryText: {
      color: colors.primaryDark,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: "700",
    },
    emptyCard: {
      alignItems: "center",
      gap: spacing.sm,
    },
    emptyImage: {
      height: 220,
      width: 220,
    },
    emptyTitle: {
      color: colors.primary,
      fontFamily: typography.family,
      fontSize: 22,
      fontWeight: "600",
      textAlign: "center",
    },
    emptySubtitle: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 17,
      lineHeight: 22,
      maxWidth: 360,
      textAlign: "center",
    },
  });
}
