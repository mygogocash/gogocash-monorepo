import { Link } from "expo-router";
import { StyleSheet, View } from "react-native";
import Animated from "react-native-reanimated";
import { useIntl } from "react-intl";

import { useCustomerAccountResource } from "@mobile/account/customerAccountResource";
import { resolveCategoryIconKeys } from "@mobile/account/directoryCatalogResource";
import { formatUpsizeEndDate } from "@mobile/api/upsizeEndDate";
import { CategoryGlyph } from "@mobile/components/CategoryGlyph";
import { MotionPressable } from "@mobile/components/MotionPressable";
import { StatusChip } from "@mobile/components/v2/StatusChip";
import { useSessionEntrance } from "@mobile/components/v2/useSessionEntrance";
import { useCopy } from "@mobile/i18n/useCopy";
import { compareCopy } from "@mobile/screens/compareCopy";
import { Text } from "@mobile/theme/AppText";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { TAP_TARGET_HIT_SLOP } from "@mobile/theme/tapTarget";
import { v2Shape, v2StatusTone, v2Surfaces } from "@mobile/theme/v2Tokens";

import {
  SHOP_V2_CARD_PADDING,
  SHOP_V2_SHEET_PADDING_TOP,
  resolveShopV2HeadlineRate,
  resolveShopV2Chips,
  type ShopDetailV2Shop,
} from "./shopDetailV2Model";

/*
 * Identity sheet (GoFood restaurant page): a full-width sheet with a 24dp top
 * radius rising over the hero, holding the brand name, the category chip (+
 * the Xtra chip for an Xtra shop), then the labelled offer chips. There is
 * deliberately NO Shop Now here: the floating bar owns the page's single
 * "Shop now at {brand}" control, and its pill already recaps the real rate.
 *
 * Owner, 2026-09-27: no stat strip. The Max cap and per-type rates live in
 * the rates card and the tracking windows in "Cashback Tracking Period", so no
 * figure is ever clipped into a narrow cell. Terms live only in the Terms &
 * Conditions section, reached from the rates card's exclusions row.
 *
 * Owner, 2026-09-29: the headline rate sits top right of the brand name, as on
 * the shop cards ("Up to {rate}"), so it is visible without scrolling. Same
 * rule as the bar's recap: only a real rate, never "0%" or "—".
 */
export function ShopV2IdentityCard({
  bestRate,
  isXtra = false,
  shop,
}: {
  readonly bestRate: boolean;
  /** Involve Xtra shop (the controller's liveXtra) — adds the Xtra chip. */
  readonly isXtra?: boolean;
  readonly shop: ShopDetailV2Shop;
}) {
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const tc = useCopy();
  const { locale } = useIntl();
  const { style: entrance } = useSessionEntrance("shop-detail-v2:card", 0, "rise");
  // Owner, 2026-09-05: the chip wears the admin category icon, as on legacy.
  const categoryIconResource = useCustomerAccountResource({
    fixtureData: undefined,
    resourceId: "categoryList",
  });
  const categoryIconKeys = resolveCategoryIconKeys(
    categoryIconResource.source,
    categoryIconResource.data,
  );
  const headlineRate = resolveShopV2HeadlineRate(shop.cashback);
  const rateTone = v2StatusTone(colors, "success");
  const upsizeRates = shop.upsizeRates ?? [];
  const upsizeEndsOn =
    upsizeRates.length > 0 ? formatUpsizeEndDate(shop.upsizeEndsOn, locale) : null;
  const chips = resolveShopV2Chips({
    bestRate,
    expireInDays: shop.expireInDays,
    isPlatform: shop.isPlatform,
    isTopBrand: shop.isTopBrand,
    showExtraCashbackTag: shop.showExtraCashbackTag,
    upsizeCount: upsizeRates.length,
  });

  return (
    <Animated.View style={entrance}>
      <View
        style={[
          styles.sheet,
          {
            backgroundColor: surfaces.page,
            borderColor: surfaces.borderSubtle,
            // Dark: the band fades into the page colour, so a hairline draws the
            // sheet's edge. Light: white over the band reads on its own.
            borderTopWidth: colors.isDark ? 1 : 0,
          },
        ]}
        testID="shop-detail-v2-identity"
      >
        <View style={styles.nameRow}>
          <Text
            accessibilityRole="header"
            numberOfLines={2}
            style={[styles.name, { color: surfaces.inkStrong }]}
            testID="shop-detail-brand-name"
          >
            {shop.brand}
          </Text>
          {headlineRate ? (
            <View
              style={[styles.rateBadge, { backgroundColor: rateTone.tint }]}
              testID="shop-detail-v2-rate-badge"
            >
              <Text numberOfLines={1} style={[styles.rateBadgeText, { color: rateTone.fg }]}>
                {tc("Up to {rate}", { rate: headlineRate })}
              </Text>
            </View>
          ) : null}
        </View>
        <View style={styles.tagRow}>
          <Link asChild href={`/category/${encodeURIComponent(shop.category)}` as never}>
            <MotionPressable
              accessibilityRole="link"
              hitSlop={TAP_TARGET_HIT_SLOP}
              pressScale={0.98}
              // Link asChild forwards style through expo-router's Slot, which
              // throws on arrays at runtime (web) — flatten like the legacy chip.
              style={StyleSheet.flatten([
                styles.categoryChip,
                { backgroundColor: colors.fieldMuted, borderColor: surfaces.borderSubtle },
              ])}
            >
              <CategoryGlyph
                category={shop.category}
                color={colors.ink}
                iconKey={categoryIconKeys[shop.category]}
                size={16}
              />
              <Text numberOfLines={1} style={[styles.categoryText, { color: colors.ink }]}>
                {shop.category}
              </Text>
            </MotionPressable>
          </Link>
          {isXtra ? (
            <StatusChip
              label={tc("Xtra cashback")}
              testID="shop-detail-v2-xtra-chip"
              tone="success"
            />
          ) : null}
        </View>
        {chips.length > 0 ? (
          <View accessibilityLabel={tc("Offer highlights")} style={styles.chipRow}>
            {chips.map((chip) => {
              switch (chip) {
                case "upsize":
                  return (
                    <StatusChip
                      key={chip}
                      label={
                        upsizeEndsOn
                          ? `${tc("Upsized")} · ${tc("Now to {date}", { date: upsizeEndsOn })}`
                          : tc("Upsized")
                      }
                      testID="shop-detail-upsize-tag"
                      tone="success"
                    />
                  );
                case "bestRate":
                  return (
                    <StatusChip
                      key={chip}
                      label={tc(compareCopy.bestRateNow)}
                      testID="shop-detail-best-rate-tag"
                      tone="success"
                    />
                  );
                case "platformBrand":
                  return (
                    <StatusChip
                      key={chip}
                      label={tc("Platform brand")}
                      testID="shop-detail-platform-brand-tag"
                      tone="info"
                    />
                  );
                case "topBrand":
                  return (
                    <StatusChip
                      key={chip}
                      label={tc("Top brand")}
                      testID="shop-detail-top-brand-tag"
                      tone="info"
                    />
                  );
                case "extraCashback":
                  // Text only: the figure is the rate the bar already recaps,
                  // so the chip never repeats it in colour (or reads
                  // "Extra Cashback —").
                  return (
                    <StatusChip
                      key={chip}
                      label={tc("Extra Cashback")}
                      testID="shop-detail-extra-cashback-tag"
                      tone="info"
                    />
                  );
                case "expire":
                  return (
                    <StatusChip
                      key={chip}
                      label={`${tc("Expire in")} ${shop.expireInDays} ${tc("days")}`}
                      testID="shop-detail-expire-tag"
                      tone="pending"
                    />
                  );
                default: {
                  const exhaustive: never = chip;
                  return exhaustive;
                }
              }
            })}
          </View>
        ) : null}
      </View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  sheet: {
    borderTopLeftRadius: v2Shape.sheet,
    borderTopRightRadius: v2Shape.sheet,
    paddingTop: SHOP_V2_SHEET_PADDING_TOP,
    paddingHorizontal: SHOP_V2_CARD_PADDING,
    paddingBottom: 8,
    gap: 12,
  },
  nameRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 12,
  },
  name: {
    flex: 1,
    fontSize: 22,
    lineHeight: 28,
    fontWeight: "800",
  },
  rateBadge: {
    flexShrink: 0,
    minHeight: 28,
    justifyContent: "center",
    paddingHorizontal: 12,
    borderRadius: v2Shape.pill,
  },
  rateBadgeText: {
    fontSize: 15,
    lineHeight: 20,
    fontWeight: "800",
  },
  tagRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 8,
    marginTop: -4,
  },
  categoryChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    minHeight: 28,
    paddingHorizontal: 10,
    borderRadius: v2Shape.pill,
    borderWidth: 1,
  },
  categoryText: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "600",
  },
  chipRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
  },
});
