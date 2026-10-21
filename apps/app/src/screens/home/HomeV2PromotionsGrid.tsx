import { useMemo } from "react";
import { cutMoney2 } from "@gogocash/contracts";
import { StyleSheet, View } from "react-native";
import Animated from "react-native-reanimated";
import Svg, { Circle } from "react-native-svg";

import { useCustomerAccountResource } from "@mobile/account/customerAccountResource";
import { mapPublicShopCoupons } from "@mobile/api/shopCouponMapper";
import type { ShopCoupon } from "@mobile/api/shopCouponTypes";
import { deriveCatalogTint } from "@mobile/api/catalogMapper";
import { BrandDetailLink } from "@mobile/components/BrandDetailLink";
import { BrandLogoTile, brandInitials } from "@mobile/components/BrandLogoTile";
import { LinearGradientFill, type GradientFillStop } from "@mobile/components/GradientFill";
import { SpringPressable } from "@mobile/components/SpringPressable";
import { SectionHeaderV2 } from "@mobile/components/v2/SectionHeaderV2";
import { ShimmerBlock } from "@mobile/components/v2/ShimmerBlock";
import { useSessionEntrance } from "@mobile/components/v2/useSessionEntrance";
import { useLocale } from "@mobile/i18n/LocaleProvider";
import { useCopy } from "@mobile/i18n/useCopy";
import { useOpenCustomerV2Link } from "@mobile/navigation/useOpenCustomerV2Link";
import {
  daysUntilEnd,
  dealExpiry,
  hasMinimumSpend,
  hasVisibleCode,
  type Translate,
} from "@mobile/screens/v2/deals/couponPresentation";
import { useBangkokDayClock } from "@mobile/screens/v2/deals/useBangkokDayClock";
import { Text } from "@mobile/theme/AppText";
import { elevationCss } from "@mobile/theme/elevation";
import { Ticket } from "@mobile/theme/icons";
import { motion } from "@mobile/theme/motion";
import { getServiceTone } from "@mobile/theme/serviceColors";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { v2Shape, v2Space, v2Surfaces } from "@mobile/theme/v2Tokens";

/** Most promotion cards Home shows; the full list is one tap away in Promos. */
export const HOME_PROMOTIONS_MAX = 6;
const LOGO = 40;
/** Text and decoration on the deals-red creative; the tile itself stays white. */
const ON_CREATIVE = "#FFFFFF";

export type PromoHeroValue = {
  /** Currency as admin stored it (never a default), or null for a percent. */
  readonly currency: string | null;
  readonly amount: string;
  readonly percent: boolean;
};

/** #3106: cut to 2 decimals, never rounded. */
function formatNumber(value: number): string {
  return Number.isInteger(value) ? String(value) : cutMoney2(value).toFixed(2);
}

/** The coupon's own saving, split for the big creative type — or null. */
export function promoHeroValue(coupon: ShopCoupon): PromoHeroValue | null {
  if (coupon.discount === null || coupon.discountType === null || coupon.discount <= 0) {
    return null;
  }
  const amount = formatNumber(coupon.discount);
  return coupon.discountType === "percent"
    ? { amount: `${amount}%`, currency: null, percent: true }
    : { amount, currency: coupon.discountCurrency?.trim() || null, percent: false };
}

/**
 * Home promotions: live coupons that lead to a brand page, in the server's
 * soonest-to-expire order. A coupon without a brand has nowhere to go from
 * here, and an expired one is not a promotion.
 */
export function selectHomePromotions(
  coupons: readonly ShopCoupon[],
  now: number,
  max = HOME_PROMOTIONS_MAX,
): ShopCoupon[] {
  return coupons
    .filter((coupon) => {
      if (!coupon.brandId) return false;
      const days = daysUntilEnd(coupon, now);
      return days === null || days >= 0;
    })
    .slice(0, Math.max(0, max));
}

export function promotionAccessibilityLabel(
  coupon: ShopCoupon,
  tc: Translate,
  expiryLabel: string | null,
): string {
  const hero = promoHeroValue(coupon);
  const value = hero
    ? `${hero.currency ? `${hero.currency} ` : ""}${hero.amount} ${tc("OFF")}`
    : null;
  return [coupon.brandName, coupon.name, value, expiryLabel].filter(Boolean).join(", ");
}

function PromotionCard({
  coupon,
  index,
  now,
}: {
  coupon: ShopCoupon;
  index: number;
  now: number;
}) {
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const tc = useCopy();
  const { locale } = useLocale();
  const deals = getServiceTone(colors, "deals");
  const hero = promoHeroValue(coupon);
  const expiry = dealExpiry(coupon, now, locale, tc);
  const urgent = expiry?.urgent ? expiry.label : null;
  const brand = coupon.brandName?.trim() || "";
  const logoUri = coupon.brandLogoUri?.trim() || null;
  const tint = deriveCatalogTint(brand || coupon.name);
  const { style: entrance } = useSessionEntrance(`home:promotions:${coupon.id}`, index, "pop");
  // Alternate the sweep so a row of reds does not read as one block.
  const stops: ReadonlyArray<GradientFillStop> = [
    ["0", deals.gradient[0]],
    ["1", deals.gradient[1]],
  ];
  const lifted = colors.isDark ? null : { boxShadow: elevationCss(colors, "card") };
  const condition = hasMinimumSpend(coupon)
    ? tc("Min. spend {amount}", {
        amount: [coupon.minimumSpendCurrency, coupon.minimumSpend].filter(Boolean).join(" "),
      })
    : tc("No min. spend");

  return (
    <BrandDetailLink href={`/shop/${coupon.brandId}`} sourceSection="home">
      <SpringPressable
        accessibilityLabel={promotionAccessibilityLabel(coupon, tc, urgent)}
        accessibilityRole="link"
        pressScale={motion.scale.tilePress}
        style={styles.cell}
        testID={`home-v2-promotion-${coupon.id}`}
      >
        <Animated.View
          style={[
            styles.card,
            { backgroundColor: colors.card, borderColor: surfaces.borderSubtle },
            lifted,
            entrance,
          ]}
        >
          <View style={styles.creative}>
            <LinearGradientFill
              direction={index % 2 === 0 ? "diagonal135" : "toBottom"}
              stops={stops}
            />
            <View
              accessibilityElementsHidden
              aria-hidden
              importantForAccessibility="no-hide-descendants"
              style={styles.decoration}
            >
              <Svg height="100%" width="100%">
                <Circle cx="92%" cy="8%" fill={ON_CREATIVE} fillOpacity={0.16} r={44} />
                <Circle cx="10%" cy="100%" fill={ON_CREATIVE} fillOpacity={0.12} r={52} />
              </Svg>
            </View>
            <View style={[styles.logo, { borderColor: surfaces.borderSubtle }]}>
              <BrandLogoTile
                brand={brand}
                containerStyle={styles.logoInner}
                fallbackText={brandInitials(brand || coupon.name)}
                fallbackTextStyle={[styles.monogram, { color: tint }]}
                source={logoUri ? { uri: logoUri } : null}
                sourceKey={logoUri ?? undefined}
                tint={tint}
              />
            </View>
            {urgent ? (
              <View style={styles.urgent}>
                <Text numberOfLines={1} style={[styles.urgentText, { color: deals.solid }]}>
                  {urgent}
                </Text>
              </View>
            ) : null}
            <View style={styles.heroText}>
              {hero ? (
                <>
                  <Text numberOfLines={1} style={[styles.heroValue, { color: ON_CREATIVE }]}>
                    {hero.currency ? (
                      <Text style={styles.heroCurrency}>{`${hero.currency} `}</Text>
                    ) : null}
                    {hero.amount}
                  </Text>
                  <Text numberOfLines={1} style={[styles.heroOff, { color: ON_CREATIVE }]}>
                    {tc("OFF")}
                  </Text>
                </>
              ) : (
                <Text numberOfLines={2} style={[styles.heroOff, { color: ON_CREATIVE }]}>
                  {tc("Coupon")}
                </Text>
              )}
            </View>
          </View>
          <View style={styles.body}>
            {brand ? (
              <Text numberOfLines={1} style={[styles.brand, { color: colors.muted }]}>
                {brand}
              </Text>
            ) : null}
            <Text numberOfLines={2} style={[styles.title, { color: colors.ink }]}>
              {coupon.name}
            </Text>
            <Text numberOfLines={1} style={[styles.condition, { color: colors.muted }]}>
              {condition}
            </Text>
            {hasVisibleCode(coupon) ? (
              <View style={styles.footer}>
                <View style={[styles.tag, { backgroundColor: deals.tint }]}>
                  <View
                    accessibilityElementsHidden
                    aria-hidden
                    importantForAccessibility="no-hide-descendants"
                  >
                    <Ticket color={deals.fg} size={14} weight="fill" />
                  </View>
                  <Text numberOfLines={1} style={[styles.tagText, { color: colors.ink }]}>
                    {tc("Collect code")}
                  </Text>
                </View>
              </View>
            ) : null}
          </View>
        </Animated.View>
      </SpringPressable>
    </BrandDetailLink>
  );
}

/**
 * v2 Home "Promotions": Grab's two-up promo feed built from the live public
 * coupon list (the same feed as Promos) — real brand, real saving, real
 * expiry, real code. Replaces the four category shortcut tiles on v2 only.
 */
export function HomeV2PromotionsGrid() {
  const tc = useCopy();
  const openLink = useOpenCustomerV2Link();
  const now = useBangkokDayClock();
  const resource = useCustomerAccountResource<never[], unknown>({
    fixtureData: [],
    resourceId: "publicCoupons",
  });
  const promotions = useMemo(
    () => selectHomePromotions(mapPublicShopCoupons(resource.data), now),
    [now, resource.data],
  );
  const loading = resource.status === "loading" && promotions.length === 0;
  if (!loading && promotions.length === 0) return null;

  const rows: ShopCoupon[][] = [];
  for (let i = 0; i < promotions.length; i += 2) rows.push(promotions.slice(i, i + 2));

  return (
    <View style={styles.section} testID="home-v2-promotions">
      <View style={styles.header}>
        <SectionHeaderV2
          actionLabel={tc("See all")}
          onAction={() => openLink("/coupons")}
          title={tc("Promotions")}
        />
      </View>
      {loading ? (
        <View
          accessibilityLabel={tc("Loading…")}
          accessibilityRole="progressbar"
          style={styles.row}
        >
          {[0, 1].map((key) => (
            <View key={key} style={styles.cell}>
              <ShimmerBlock height={260} radius={v2Shape.card} width="100%" />
            </View>
          ))}
        </View>
      ) : (
        <View style={styles.grid}>
          {rows.map((row, rowIndex) => (
            <View key={row.map((coupon) => coupon.id).join("|")} style={styles.row}>
              {row.map((coupon, column) => (
                <PromotionCard
                  coupon={coupon}
                  index={rowIndex * 2 + column}
                  key={coupon.id}
                  now={now}
                />
              ))}
              {row.length === 1 ? <View style={styles.cell} /> : null}
            </View>
          ))}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  section: {
    gap: v2Space.sm,
  },
  header: {
    paddingHorizontal: v2Space.gutter,
  },
  grid: {
    gap: v2Space.sm,
    paddingHorizontal: v2Space.gutter,
  },
  row: {
    flexDirection: "row",
    gap: v2Space.sm,
    paddingHorizontal: 0,
  },
  cell: {
    flex: 1,
  },
  card: {
    flex: 1,
    borderRadius: v2Shape.card,
    borderWidth: 1,
    overflow: "hidden",
  },
  creative: {
    aspectRatio: 1,
    overflow: "hidden",
  },
  decoration: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    pointerEvents: "none",
  },
  logo: {
    position: "absolute",
    top: v2Space.sm,
    left: v2Space.sm,
    width: LOGO,
    height: LOGO,
    borderRadius: v2Shape.logo,
    borderWidth: 1,
    backgroundColor: ON_CREATIVE,
    overflow: "hidden",
  },
  logoInner: {
    width: "100%",
    height: "100%",
    padding: 4,
    backgroundColor: ON_CREATIVE,
  },
  monogram: {
    fontSize: 15,
    lineHeight: 20,
    fontWeight: "800",
  },
  urgent: {
    position: "absolute",
    top: v2Space.sm,
    right: v2Space.sm,
    maxWidth: "58%",
    borderRadius: 999,
    paddingHorizontal: v2Space.xs,
    paddingVertical: 2,
    backgroundColor: ON_CREATIVE,
  },
  urgentText: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "700",
  },
  heroText: {
    position: "absolute",
    left: v2Space.sm,
    right: v2Space.sm,
    bottom: v2Space.sm,
  },
  heroValue: {
    fontSize: 40,
    lineHeight: 44,
    fontWeight: "800",
    fontVariant: ["tabular-nums"],
  },
  heroCurrency: {
    fontSize: 20,
    lineHeight: 26,
    fontWeight: "800",
  },
  heroOff: {
    fontSize: 22,
    lineHeight: 28,
    fontWeight: "800",
  },
  body: {
    flex: 1,
    gap: v2Space.xxs,
    padding: v2Space.sm,
  },
  title: {
    fontSize: 15,
    lineHeight: 22,
    fontWeight: "700",
  },
  condition: {
    fontSize: 13,
    lineHeight: 18,
  },
  footer: {
    marginTop: "auto",
    paddingTop: v2Space.xxs,
    flexDirection: "row",
    alignItems: "center",
    gap: v2Space.xs,
  },
  tag: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    height: 24,
    paddingHorizontal: v2Space.xs,
    borderRadius: 999,
    flexShrink: 0,
  },
  tagText: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "600",
  },
  brand: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "600",
  },
});
