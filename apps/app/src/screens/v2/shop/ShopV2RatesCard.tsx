import { useState } from "react";
import { StyleSheet, View } from "react-native";
import { useIntl } from "react-intl";

import { MotionPressable } from "@mobile/components/MotionPressable";
import { SpringPressable } from "@mobile/components/SpringPressable";
import { resolveListRate } from "@mobile/components/v2/shops/shopListV2Model";
import { SectionHeaderV2 } from "@mobile/components/v2/SectionHeaderV2";
import { SurfaceCard } from "@mobile/components/v2/SurfaceCard";
import { useCopy } from "@mobile/i18n/useCopy";
import { Text } from "@mobile/theme/AppText";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { AlertCircle, BadgePercent, ChevronRight } from "@mobile/theme/icons";
import { getServiceTone } from "@mobile/theme/serviceColors";
import { v2Shape, v2StatusTone, v2Surfaces } from "@mobile/theme/v2Tokens";

import { ShopV2IconPlate } from "./ShopV2IconPlate";
import {
  formatShopV2MaxCap,
  resolveShopV2ProductRates,
  type ShopDetailV2Shop,
} from "./shopDetailV2Model";

/*
 * Rates card: upsized lines boxed first (old rate struck only when the data
 * carries it), the "starting from … up to …" summary, the Max cap, then the
 * per-type list collapsing after five (#564; hidden for "All product types",
 * #465). An amber row attached to the card bottom points at the exclusions
 * (ShopBack pattern) and scrolls to the terms card in place — no navigation.
 * The summary leads with a shop-tone plate; list rows are split by hairlines
 * (GoFood menu list). Rates stay strong ink — colour only on the plate.
 */
export function ShopV2RatesCard({
  onCheckExclusions,
  shop,
}: {
  readonly onCheckExclusions: () => void;
  readonly shop: ShopDetailV2Shop;
}) {
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const tone = getServiceTone(colors, "shop");
  const warn = v2StatusTone(colors, "pending");
  const tc = useCopy();
  const { locale } = useIntl();
  const [expanded, setExpanded] = useState(false);
  const upsizeRates = shop.upsizeRates ?? [];
  const maxCap = formatShopV2MaxCap(shop.maxCap, shop.maxCapCurrency, locale);
  // A rate-less offer maps to a "0%"–"0%" summary: no summary row at all then,
  // and never a "starting from 0%" line under a real top rate.
  const summaryUpTo = resolveListRate(shop.rateSummary.upTo);
  const summaryFrom = resolveListRate(shop.rateSummary.from);
  // #465 — a single-rate offer lists no per-type rows.
  const perType = resolveShopV2ProductRates(
    shop.allProductTypes ? [] : shop.productRates,
    expanded,
  );
  const hasRows = upsizeRates.length + perType.visible.length > 0;

  return (
    <View style={styles.section} testID="shop-detail-v2-rates">
      <SectionHeaderV2 title={tc("Cashback rates")} />
      <SurfaceCard style={styles.card}>
        <View style={styles.body}>
          {shop.allProductTypes || summaryUpTo === null ? null : (
            <View style={styles.summaryRow} testID="shop-detail-v2-rate-summary">
              <ShopV2IconPlate Icon={BadgePercent} />
              <View style={styles.summary}>
                {summaryFrom === null ? (
                  <Text style={[styles.summaryText, { color: colors.muted }]}>
                    {tc("Cashback up to")} {summaryUpTo}
                  </Text>
                ) : (
                  <>
                    <Text style={[styles.summaryText, { color: colors.muted }]}>
                      {tc("Cashback starting from")} {summaryFrom}
                    </Text>
                    <Text style={[styles.summaryText, { color: colors.muted }]}>
                      {tc("up to")} {summaryUpTo}
                    </Text>
                  </>
                )}
              </View>
            </View>
          )}
          {maxCap ? (
            <View style={styles.row} testID="shop-detail-v2-max-cap-row">
              <Text style={[styles.rowName, { color: colors.ink }]}>{tc("Max cap")}</Text>
              <Text
                style={[styles.rowRate, { color: surfaces.inkStrong }]}
                testID="shop-detail-max-cap"
              >
                {maxCap}
              </Text>
            </View>
          ) : shop.maxPerTransaction ? (
            <Text style={[styles.fine, { color: colors.muted }]}>{tc(shop.maxPerTransaction)}</Text>
          ) : null}
          {hasRows ? (
            <View style={styles.list} testID="shop-detail-product-rate-list">
              {upsizeRates.length > 0 ? (
                <View style={[styles.upsizeBox, { backgroundColor: tone.tint }]}>
                  {upsizeRates.map((rate) => (
                    <View key={`upsize-${rate.name}`} style={styles.row}>
                      <Text style={[styles.rowName, { color: colors.ink }]}>{rate.name}</Text>
                      {rate.previousRate ? (
                        <Text
                          style={[styles.was, { color: colors.muted }]}
                          testID="shop-detail-rate-was"
                        >
                          {rate.previousRate}
                        </Text>
                      ) : null}
                      <Text style={[styles.rowRateStrong, { color: surfaces.inkStrong }]}>
                        {rate.rate}
                      </Text>
                    </View>
                  ))}
                </View>
              ) : null}
              {perType.visible.map((rate, index) => (
                <View
                  key={rate.name}
                  style={[
                    styles.row,
                    styles.listRow,
                    index > 0 || upsizeRates.length > 0
                      ? {
                          borderTopWidth: StyleSheet.hairlineWidth,
                          borderTopColor: surfaces.borderSubtle,
                        }
                      : null,
                  ]}
                >
                  <Text style={[styles.rowName, { color: colors.ink }]}>{rate.name}</Text>
                  <Text style={[styles.rowRate, { color: surfaces.inkStrong }]}>{rate.rate}</Text>
                </View>
              ))}
              {perType.collapsible ? (
                <MotionPressable
                  accessibilityRole="button"
                  accessibilityState={{ expanded }}
                  onPress={() => setExpanded((open) => !open)}
                  pressScale={0.98}
                  style={styles.toggle}
                  testID="shop-detail-product-rate-toggle"
                >
                  <Text style={[styles.toggleText, { color: colors.accentSoft }]}>
                    {expanded ? tc("View less") : `${tc("View more")} (${perType.hiddenCount})`}
                  </Text>
                </MotionPressable>
              ) : null}
            </View>
          ) : null}
          <Text style={[styles.fine, { color: colors.muted }]}>{tc(shop.disclaimer)}</Text>
        </View>
        <SpringPressable
          accessibilityRole="button"
          contentStyle={[styles.exclusions, { backgroundColor: warn.tint }]}
          onPress={onCheckExclusions}
          pressScale={0.99}
          testID="shop-detail-v2-check-exclusions"
        >
          <AlertCircle color={warn.fg} size={18} weight="bold" />
          <Text style={[styles.exclusionsText, { color: warn.fg }]}>
            {tc("Check exclusions and T&Cs")}
          </Text>
          <ChevronRight color={warn.fg} size={18} />
        </SpringPressable>
      </SurfaceCard>
    </View>
  );
}

const styles = StyleSheet.create({
  section: {
    gap: 12,
  },
  card: {
    overflow: "hidden",
  },
  body: {
    gap: 12,
    padding: 16,
  },
  summaryRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  summary: {
    flex: 1,
    flexDirection: "row",
    flexWrap: "wrap",
    columnGap: 8,
  },
  summaryText: {
    fontSize: 15,
    lineHeight: 22,
  },
  list: {
    gap: 0,
  },
  upsizeBox: {
    gap: 12,
    padding: 12,
    marginBottom: 4,
    borderRadius: v2Shape.logo,
  },
  listRow: {
    minHeight: 44,
    alignItems: "center",
    paddingVertical: 10,
  },
  row: {
    flexDirection: "row",
    alignItems: "baseline",
    gap: 12,
  },
  rowName: {
    flex: 1,
    fontSize: 15,
    lineHeight: 22,
  },
  was: {
    fontSize: 13,
    lineHeight: 18,
    textDecorationLine: "line-through",
  },
  rowRate: {
    fontSize: 15,
    lineHeight: 22,
    fontWeight: "700",
    fontVariant: ["tabular-nums"],
  },
  rowRateStrong: {
    fontSize: 15,
    lineHeight: 22,
    fontWeight: "800",
    fontVariant: ["tabular-nums"],
  },
  toggle: {
    alignSelf: "flex-start",
    minHeight: 44,
    justifyContent: "center",
  },
  toggleText: {
    fontSize: 15,
    lineHeight: 22,
    fontWeight: "600",
  },
  fine: {
    fontSize: 13,
    lineHeight: 18,
  },
  exclusions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    minHeight: 44,
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  exclusionsText: {
    flex: 1,
    fontSize: 15,
    lineHeight: 22,
    fontWeight: "600",
  },
});
