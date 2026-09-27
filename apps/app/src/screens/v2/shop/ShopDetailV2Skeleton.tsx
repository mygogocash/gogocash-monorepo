import { StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { ShimmerBlock } from "@mobile/components/v2/ShimmerBlock";
import { SurfaceCard } from "@mobile/components/v2/SurfaceCard";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { getServiceTone } from "@mobile/theme/serviceColors";
import { v2Shape, v2Surfaces } from "@mobile/theme/v2Tokens";

import {
  SHOP_V2_ACTIVATION_BAR_RADIUS,
  SHOP_V2_ACTIVATION_PILL_HEIGHT,
  SHOP_V2_CARD_OVERLAP,
  SHOP_V2_CARD_PADDING,
  SHOP_V2_CONTENT_MAX_WIDTH,
  SHOP_V2_HERO_BODY,
  SHOP_V2_HERO_LOGO_TILE,
  SHOP_V2_SHEET_PADDING_TOP,
} from "./shopDetailV2Model";

/*
 * Shape-matched v2 loading state, handed to CustomerAccountResourceState's
 * `loadingSkeleton` slot (that container owns the progressbar role and label;
 * these blocks are decorative). Static shop-tone band with the logo-tile
 * block centred in it, the full-width sheet with name / chip bars and the stat
 * strip, the step nodes, a rates card and the floating pill. Never a "0%" or a
 * fixture rate while loading.
 */
export function ShopDetailV2Skeleton() {
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const insets = useSafeAreaInsets();
  const tone = getServiceTone(colors, "shop");
  const tileTop = Math.max(
    8,
    (SHOP_V2_HERO_BODY - SHOP_V2_CARD_OVERLAP - SHOP_V2_HERO_LOGO_TILE) / 2,
  );

  return (
    <View style={[styles.page, { backgroundColor: surfaces.page }]} testID="shop-detail-v2-skeleton">
      <View
        style={[
          styles.hero,
          { height: insets.top + SHOP_V2_HERO_BODY, backgroundColor: tone.tint },
        ]}
      >
        <View style={[styles.tileRow, { top: insets.top + tileTop }]}>
          <ShimmerBlock
            height={SHOP_V2_HERO_LOGO_TILE}
            radius={v2Shape.sheet}
            width={SHOP_V2_HERO_LOGO_TILE}
          />
        </View>
      </View>
      <View style={[styles.sheet, { backgroundColor: surfaces.page }]}>
        <ShimmerBlock height={28} radius={8} width="60%" />
        <ShimmerBlock height={28} radius={v2Shape.pill} width={112} />
        <ShimmerBlock height={68} radius={v2Shape.card} />
      </View>
      <View style={styles.column}>
        <View style={styles.steps}>
          {[0, 1, 2].map((step) => (
            <ShimmerBlock height={36} key={step} radius={v2Shape.pill} width={36} />
          ))}
        </View>
        <SurfaceCard style={styles.card}>
          {[0, 1, 2, 3].map((line) => (
            <ShimmerBlock height={18} key={line} radius={6} width={line === 3 ? "55%" : "100%"} />
          ))}
        </SurfaceCard>
        <ShimmerBlock height={SHOP_V2_ACTIVATION_PILL_HEIGHT} radius={SHOP_V2_ACTIVATION_BAR_RADIUS} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  page: {
    flex: 1,
    width: "100%",
  },
  hero: {
    width: "100%",
  },
  tileRow: {
    position: "absolute",
    left: 0,
    right: 0,
    alignItems: "center",
  },
  sheet: {
    width: "100%",
    maxWidth: SHOP_V2_CONTENT_MAX_WIDTH,
    alignSelf: "center",
    marginTop: -SHOP_V2_CARD_OVERLAP,
    borderTopLeftRadius: v2Shape.sheet,
    borderTopRightRadius: v2Shape.sheet,
    paddingTop: SHOP_V2_SHEET_PADDING_TOP,
    paddingHorizontal: SHOP_V2_CARD_PADDING,
    gap: 12,
  },
  column: {
    width: "100%",
    maxWidth: SHOP_V2_CONTENT_MAX_WIDTH,
    alignSelf: "center",
    paddingTop: 24,
    paddingHorizontal: 16,
    gap: 24,
  },
  card: {
    gap: 12,
    padding: 16,
  },
  steps: {
    flexDirection: "row",
    justifyContent: "space-around",
  },
});
