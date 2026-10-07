import { Link } from "expo-router";
import { iosTextWeight } from "@mobile/design/designMixType";
import { StyleSheet, View } from "react-native";

import { MotionPressable } from "@mobile/components/MotionPressable";
import { DESIGN_MIX_BANK_SECTION_ACTION, DESIGN_MIX_BANK_SECTION_TITLE } from "@mobile/design/designMixBank";
import { useCopy } from "@mobile/i18n/useCopy";
import { Text } from "@mobile/theme/AppText";
import { motion } from "@mobile/theme/motion";
import { minimumTapTargetStyle, TAP_TARGET_HIT_SLOP } from "@mobile/theme/tapTarget";

import { HomeHeroBanners } from "./HomeHeroBanners";
import { useHomeScreenStyles } from "./homeScreenHooks";
import type { HomeLayoutMetrics } from "./homeTypes";

/** Where the grid's "Promos" tile goes, so the heading and the tile agree. */
const PROMOS_HREF = "/coupons";

/**
 * Local design mix (owner, 2026-10-07): the two small banners move from the
 * top of the sheet to a "Promos" section above Top Brands, like the bank apps.
 */
export function HomePromotionsBlock({ homeLayout }: { readonly homeLayout: HomeLayoutMetrics }) {
  const homeStyles = useHomeScreenStyles();
  const tc = useCopy();
  return (
    <View style={styles.section} testID="home-promotions">
      <View style={homeStyles.sectionHeader}>
        <View style={homeStyles.titleRow}>
          <Text numberOfLines={1} style={[homeStyles.sectionTitle, DESIGN_MIX_BANK_SECTION_TITLE, iosTextWeight("sectionTitle")]}>
            {tc("Promos")}
          </Text>
        </View>
        <Link asChild href={PROMOS_HREF}>
          <MotionPressable hitSlop={TAP_TARGET_HIT_SLOP} pressScale={motion.scale.subtlePress} style={minimumTapTargetStyle}>
            <Text style={[homeStyles.sectionAction, DESIGN_MIX_BANK_SECTION_ACTION]}>{`${tc("View all")}  →`}</Text>
          </MotionPressable>
        </Link>
      </View>
      <HomeHeroBanners homeLayout={homeLayout} part="side" />
    </View>
  );
}

const styles = StyleSheet.create({
  section: {
    gap: 16,
  },
});
