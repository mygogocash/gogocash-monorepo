import { StyleSheet, View } from "react-native";
import Animated from "react-native-reanimated";

import { SpringPressable } from "@mobile/components/SpringPressable";
import { SurfaceCard } from "@mobile/components/v2/SurfaceCard";
import { useSessionEntrance } from "@mobile/components/v2/useSessionEntrance";
import { useCopy } from "@mobile/i18n/useCopy";
import { Text } from "@mobile/theme/AppText";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { ArrowRight, Tag, Ticket } from "@mobile/theme/icons";
import { getServiceTone } from "@mobile/theme/serviceColors";
import { v2Shape } from "@mobile/theme/v2Tokens";

import type { ShopV2CouponSummary } from "./shopDetailV2Model";

const HEADER_MIN_HEIGHT = 64;
const ICON_PLATE = 40;
const ARROW_PLATE = 24;
const TITLE_ROW_PITCH = 28;

/*
 * CouponsSummaryCard — GoFood's "{n} promos are available" card, fed only by
 * real coupons: the count is coupons.length and the lines are the coupons' own
 * titles (resolveShopV2CouponSummary decides visibility; the body renders this
 * only when it returns a summary). A tap scrolls to the Design D coupon list in
 * place — no navigation, no mint, and never a second Shop Now.
 *
 * Deals hue: the 40dp plate is the pastel tint with the fg glyph; the trailing
 * arrow circle uses the tone's `solid` with its white glyph, which clears 3:1
 * in both themes (the dark fg would not). Titles stay ink — colour marks the
 * surface, never the copy.
 */
export function ShopV2CouponsSummaryCard({
  onPress,
  summary,
}: {
  readonly onPress: () => void;
  readonly summary: ShopV2CouponSummary;
}) {
  const { colors } = useTheme();
  const tone = getServiceTone(colors, "deals");
  const tc = useCopy();
  const { style: entrance } = useSessionEntrance("shop-detail-v2:coupons-summary");
  const title =
    summary.count === 1
      ? tc("1 coupon available")
      : tc("{n} coupons available", { n: summary.count });

  return (
    <Animated.View style={entrance}>
      <SpringPressable
        accessibilityLabel={title}
        accessibilityRole="button"
        haptic="scroll"
        onPress={onPress}
        pressScale={0.99}
        testID="shop-detail-v2-coupons-summary"
      >
        <SurfaceCard style={styles.card}>
          <View style={styles.header}>
            <View style={[styles.plate, { backgroundColor: tone.tint }]}>
              <Ticket color={tone.fg} size={22} weight="bold" />
            </View>
            <Text numberOfLines={2} style={[styles.title, { color: colors.ink }]}>
              {title}
            </Text>
            <View style={[styles.arrow, { backgroundColor: tone.solid }]}>
              <ArrowRight color={tone.onSolid} size={16} weight="bold" />
            </View>
          </View>
          {summary.titles.length > 0 ? (
            <View style={[styles.body, { backgroundColor: colors.fieldMuted }]}>
              {summary.titles.map((coupon) => (
                <View key={coupon.id} style={styles.row}>
                  <Tag color={tone.fg} size={16} weight="bold" />
                  <Text numberOfLines={1} style={[styles.rowText, { color: colors.ink }]}>
                    {coupon.title}
                  </Text>
                </View>
              ))}
            </View>
          ) : null}
        </SurfaceCard>
      </SpringPressable>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  card: {
    overflow: "hidden",
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    minHeight: HEADER_MIN_HEIGHT,
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  plate: {
    width: ICON_PLATE,
    height: ICON_PLATE,
    borderRadius: v2Shape.pill,
    alignItems: "center",
    justifyContent: "center",
  },
  title: {
    flex: 1,
    fontSize: 17,
    lineHeight: 24,
    fontWeight: "700",
  },
  arrow: {
    width: ARROW_PLATE,
    height: ARROW_PLATE,
    borderRadius: v2Shape.pill,
    alignItems: "center",
    justifyContent: "center",
  },
  body: {
    paddingHorizontal: 16,
    paddingVertical: 8,
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    minHeight: TITLE_ROW_PITCH,
  },
  rowText: {
    flex: 1,
    fontSize: 15,
    lineHeight: 22,
  },
});
