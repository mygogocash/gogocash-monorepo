import { Link, useRouter } from "expo-router";
import { iosTextWeight } from "@mobile/design/designMixType";
import { useMemo } from "react";
import { Image, StyleSheet, View } from "react-native";

import { useFavoriteBrands } from "@mobile/account/FavoriteBrandsProvider";
import { useCustomerAccountResource } from "@mobile/account/customerAccountResource";
import { resolveTopBrands, type TopBrandCard, type TopBrandsPayload } from "@mobile/account/topBrandResource";
import { MotionPressable } from "@mobile/components/MotionPressable";
import { SideScrollRow } from "@mobile/components/SideScrollRow";
import { getMobileEnv } from "@mobile/config/env";
import {
  DESIGN_MIX_BANK_SECTION_ACTION,
  DESIGN_MIX_BANK_SECTION_TITLE,
  designMixBankPlate,
} from "@mobile/design/designMixBank";
import { webTopBrandCards } from "@mobile/design/webDesignParity";
import { useCatalogCountry } from "@mobile/i18n/useCatalogCountry";
import { useCopy } from "@mobile/i18n/useCopy";
import { Text } from "@mobile/theme/AppText";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { Plus } from "@mobile/theme/icons";
import { motion } from "@mobile/theme/motion";
import { minimumTapTargetStyle, TAP_TARGET_HIT_SLOP } from "@mobile/theme/tapTarget";

import { useHomeScreenStyles } from "./homeScreenHooks";
import { ADD_FAVORITE_HREF, favoriteShopsOverflow, resolveFavoriteShopChips } from "./homeFavoriteShopsModel";
import type { HomeLayoutMetrics } from "./homeTypes";

/** Matches the bank menu circle (Krungthai NEXT favourites measured ~51). */
const LOGO = 48;
const FAVORITES_HREF = "/favorite";
/** The bank Home's page side padding on a phone, which the scrolling row bleeds through to the screen edge. */
const BANK_HOME_EDGE = 24;
/** 60 wide chips 20 apart (an 80 pitch), so on a 375 to 390 phone the fifth logo peeks past the edge. */
const SCROLL_GAP = 20;

/**
 * Local design mix "favourite shops" (owner, 2026-10-07): the bank apps'
 * favourites row on Home. Saved shops as round logos plus an add button; with
 * none saved yet, one card says so and opens the shop list.
 */
export function HomeFavoriteShopsRow({
  brandCatalogData,
  homeLayout,
}: {
  readonly brandCatalogData: unknown;
  readonly homeLayout: HomeLayoutMetrics;
}) {
  const homeStyles = useHomeScreenStyles();
  const { colors } = useTheme();
  const tc = useCopy();
  const router = useRouter();
  const region = useCatalogCountry();
  const { favoriteBrands, favoriteIds } = useFavoriteBrands();
  const topBrandResource = useCustomerAccountResource<readonly TopBrandCard[], TopBrandsPayload>({
    fixtureData: webTopBrandCards,
    resourceId: "topBrand",
  });
  const apiBaseUrl = useMemo(() => getMobileEnv().apiUrl, []);
  const topBrands = resolveTopBrands(
    topBrandResource.source,
    topBrandResource.data,
    webTopBrandCards,
    brandCatalogData,
    region,
    apiBaseUrl,
    homeLayout.isDesktop ? "desktop" : "mobile",
  );
  const chips = resolveFavoriteShopChips(favoriteBrands, favoriteIds, topBrands);
  const plate = designMixBankPlate(colors);
  const addPlate = [styles.logo, styles.center, { backgroundColor: plate.background, borderColor: plate.border }];
  const tiles = (
    <>
      {chips.map((chip) => (
        <MotionPressable
          accessibilityLabel={chip.name}
          accessibilityRole="link"
          key={chip.id}
          onPress={() => router.push(chip.href as never)}
          pressScale={motion.scale.subtlePress}
          style={styles.chip}
        >
          {chip.logoUri ? (
            <Image
              source={{ uri: chip.logoUri }}
              style={[styles.logo, { borderColor: colors.border }]}
            />
          ) : (
            <View style={[styles.logo, styles.center, { backgroundColor: chip.tint, borderColor: colors.border }]}>
              <Text style={styles.monogram}>{chip.name.slice(0, 1).toUpperCase()}</Text>
            </View>
          )}
          <Text numberOfLines={1} style={[styles.chipLabel, { color: colors.ink }, iosTextWeight("label")]}>
            {chip.name}
          </Text>
        </MotionPressable>
      ))}
      <MotionPressable
        accessibilityLabel={tc("Add")}
        accessibilityRole="button"
        onPress={() => router.push(ADD_FAVORITE_HREF as never)}
        pressScale={motion.scale.subtlePress}
        style={styles.chip}
      >
        <View style={addPlate}>
          <Plus color={plate.icon} size={24} weight="regular" />
        </View>
        <Text numberOfLines={1} style={[styles.chipLabel, { color: colors.ink }, iosTextWeight("label")]}>
          {tc("Add")}
        </Text>
      </MotionPressable>
    </>
  );

  return (
    <View style={styles.section} testID="home-favorite-shops">
      <View style={homeStyles.sectionHeader}>
        <View style={homeStyles.titleRow}>
          <Text numberOfLines={1} style={[homeStyles.sectionTitle, DESIGN_MIX_BANK_SECTION_TITLE, iosTextWeight("sectionTitle")]}>
            {tc("My favorite brands")}
          </Text>
        </View>
        {chips.length > 0 ? (
          <Link asChild href={FAVORITES_HREF}>
            <MotionPressable hitSlop={TAP_TARGET_HIT_SLOP} pressScale={motion.scale.subtlePress} style={minimumTapTargetStyle}>
              <Text style={[homeStyles.sectionAction, DESIGN_MIX_BANK_SECTION_ACTION]}>{`${tc("View all")}  →`}</Text>
            </MotionPressable>
          </Link>
        ) : null}
      </View>
      {chips.length > 0 ? (
        // Four and Add spread across the width as drawn; with more, the row swipes sideways
        // (founder report 2026-11-08: it showed four at most and could not swipe).
        favoriteShopsOverflow(chips.length) ? (
          <SideScrollRow edge={BANK_HOME_EDGE} gap={SCROLL_GAP} testID="home-favorite-shops-row">
            {tiles}
          </SideScrollRow>
        ) : (
          <View style={styles.row} testID="home-favorite-shops-row">
            {tiles}
          </View>
        )
      ) : (
        <MotionPressable
          accessibilityRole="button"
          onPress={() => router.push(ADD_FAVORITE_HREF as never)}
          pressScale={motion.scale.subtlePress}
          style={[styles.emptyCard, { backgroundColor: colors.fieldMuted, borderColor: colors.borderStrong }]}
          testID="home-favorite-shops-empty"
        >
          <View style={addPlate}>
            <Plus color={plate.icon} size={24} weight="regular" />
          </View>
          <View style={styles.emptyCopy}>
            <Text style={[styles.emptyTitle, { color: colors.ink }, iosTextWeight("headline")]}>{tc("No favorite brands yet")}</Text>
            <Text style={[styles.emptyBody, { color: colors.muted }]}>
              {tc("Save merchants you visit often and return to their cashback offers quickly.")}
            </Text>
          </View>
        </MotionPressable>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  section: {
    gap: 16,
  },
  row: {
    flexDirection: "row",
    justifyContent: "space-between",
  },
  chip: {
    alignItems: "center",
    gap: 6,
    width: 60,
  },
  logo: {
    borderRadius: LOGO / 2,
    borderWidth: 1,
    height: LOGO,
    overflow: "hidden",
    width: LOGO,
  },
  center: {
    alignItems: "center",
    justifyContent: "center",
  },
  monogram: {
    color: "#FFFFFF",
    fontSize: 22,
    fontWeight: "800",
  },
  chipLabel: {
    fontSize: 12,
    fontWeight: "600",
    lineHeight: 16,
    textAlign: "center",
  },
  emptyCard: {
    alignItems: "center",
    borderRadius: 20,
    borderStyle: "dashed",
    borderWidth: 1,
    flexDirection: "row",
    gap: 14,
    paddingHorizontal: 16,
    paddingVertical: 14,
  },
  emptyCopy: {
    flex: 1,
    gap: 2,
  },
  emptyTitle: {
    fontSize: 14,
    fontWeight: "700",
    lineHeight: 20,
  },
  emptyBody: {
    fontSize: 12,
    lineHeight: 18,
  },
});
