import { Image } from "expo-image";
import { Link } from "expo-router";
import {
  Platform,
  ScrollView,
  StyleSheet,
  View,
  type DimensionValue,
} from "react-native";
import Animated from "react-native-reanimated";

import { SpringPressable } from "@mobile/components/SpringPressable";
import { CategoryArt } from "@mobile/components/v2/categoryArt/CategoryArt";
import { useSessionEntrance } from "@mobile/components/v2/useSessionEntrance";
import { Text } from "@mobile/theme/AppText";
import { getCategoryTone } from "@mobile/theme/categoryColors";
import { SquaresFour } from "@mobile/theme/icons";
import { motion } from "@mobile/theme/motion";
import { getServiceTone } from "@mobile/theme/serviceColors";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { v2Space, v2Surfaces } from "@mobile/theme/v2Tokens";

/*
 * GoFood cuisine circles (SEEN dd634686 photo circles and e6efa148 illustrated
 * circles, same geometry): a 64dp plate in the category's own pastel with the
 * illustrated CategoryArt, label below. Category uploads stay OFF in category
 * chrome (founder call 2026-07-22, CATEGORY_UPLOADS_ENABLED in
 * directoryCatalogResource): an image is drawn only when the card data itself
 * carries an http(s) `imageUri`.
 */

export const CATEGORY_CIRCLE_ITEM_WIDTH = 80;
const PLATE = 64;
const ART = 44;
const RING_OFFSET = 4;
const HTTP_URL = /^https?:\/\//i;

export type CategoryCircleProps = {
  /** Stable identity (category name); also keys the session entrance. */
  readonly id: string;
  /** Visible label, already translated (tc(category)). */
  readonly label: string;
  /** Category art key (resolveCategoryArtKey / card.iconKey). Ignored for "all". */
  readonly iconKey?: string;
  /** http(s) upload from the card data; anything else draws the art. */
  readonly imageUri?: string;
  /** Internal route, e.g. `/category/${encodeURIComponent(name)}` (Decision D2). */
  readonly href?: string;
  /** Extra press work (analytics), or the whole action when there is no href. */
  readonly onPress?: () => void;
  /** Category switcher only: 2dp primary ring, bold strong label. */
  readonly selected?: boolean;
  /** "all" draws the neutral 'more' plate with a SquaresFour glyph. */
  readonly variant?: "category" | "all";
  /** Session-entrance group, e.g. "shops:circles". */
  readonly entranceKey?: string;
  /** Position in the group; the stagger is capped at motion.staggerMaxItems. */
  readonly index?: number;
  /** Cell width; 80 in rails, a percentage in grids. */
  readonly width?: DimensionValue;
  readonly accessibilityLabel?: string;
  readonly testID?: string;
};

/*
 * Item 80w; plate 64 (radius 32); art 44 centred; label 13/18 600 ink, two
 * lines, 8dp below. Pops in once per session; press dips to scale.tilePress.
 * a11y: role link (or button with no href), label = the category name.
 */
export function CategoryCircle({
  id,
  label,
  iconKey = "default",
  imageUri,
  href,
  onPress,
  selected = false,
  variant = "category",
  entranceKey = "shops:circles",
  index = 0,
  width = CATEGORY_CIRCLE_ITEM_WIDTH,
  accessibilityLabel,
  testID,
}: CategoryCircleProps) {
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const { style: entrance } = useSessionEntrance(`${entranceKey}:${id}`, index, "pop");
  const isAll = variant === "all";
  const plateColor = isAll
    ? getServiceTone(colors, "more").tint
    : getCategoryTone(colors, iconKey).plate;
  const photo = !isAll && imageUri && HTTP_URL.test(imageUri) ? imageUri : null;
  // react-native-web reads state from aria-*: the current category in a
  // switcher is a pressed toggle (button) or the current page (link).
  const webStateProps =
    Platform.OS === "web" && selected
      ? href
        ? ({ "aria-current": "page" } as const)
        : ({ "aria-pressed": true } as const)
      : null;

  const circle = (
    <SpringPressable
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityRole={href ? "link" : "button"}
      accessibilityState={selected ? { selected } : undefined}
      {...webStateProps}
      contentStyle={styles.content}
      onPress={href ? undefined : onPress}
      pressScale={motion.scale.tilePress}
      // Flat on purpose: <Link asChild> throws on a style array (web Slot).
      style={StyleSheet.flatten([styles.cell, { width }])}
      testID={testID}
    >
      <Animated.View style={[styles.plateBox, entrance]}>
        {selected ? (
          <View
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            style={[styles.ring, { borderColor: colors.primary }]}
          />
        ) : null}
        <View
          accessibilityElementsHidden
          aria-hidden
          importantForAccessibility="no-hide-descendants"
          style={[
            styles.plate,
            { backgroundColor: plateColor },
            photo ? { borderColor: surfaces.borderSubtle, borderWidth: 1 } : null,
          ]}
        >
          {photo ? (
            <Image
              accessible={false}
              cachePolicy="memory-disk"
              contentFit="cover"
              recyclingKey={photo}
              source={{ uri: photo }}
              style={styles.photo}
            />
          ) : isAll ? (
            <SquaresFour
              color={getServiceTone(colors, "more").fg}
              size={28}
              weight="duotone"
            />
          ) : (
            <CategoryArt iconKey={iconKey} size={ART} />
          )}
        </View>
      </Animated.View>
      <Text
        numberOfLines={2}
        style={[
          styles.label,
          selected
            ? { color: surfaces.inkStrong, fontWeight: "700" }
            : { color: colors.ink },
        ]}
      >
        {label}
      </Text>
    </SpringPressable>
  );

  if (!href) return circle;
  return (
    <Link asChild href={href as never} onPress={onPress}>
      {circle}
    </Link>
  );
}

export type CategoryCircleItem = Omit<
  CategoryCircleProps,
  "entranceKey" | "index" | "width"
>;

/*
 * Horizontal rail: paddingHorizontal 16, gap 8 → 88dp pitch, so a 393dp
 * phone shows four circles and a 25dp peek of the fifth.
 */
export function CategoryCircleRail({
  items,
  entranceKey = "shops:circles",
  accessibilityLabel,
  testID,
}: {
  readonly items: readonly CategoryCircleItem[];
  readonly entranceKey?: string;
  readonly accessibilityLabel?: string;
  readonly testID?: string;
}) {
  return (
    <ScrollView
      accessibilityLabel={accessibilityLabel}
      contentContainerStyle={styles.rail}
      horizontal
      showsHorizontalScrollIndicator={false}
      testID={testID}
    >
      {items.map((item, index) => (
        <CategoryCircle
          {...item}
          entranceKey={entranceKey}
          index={index}
          key={item.id}
        />
      ))}
    </ScrollView>
  );
}

/*
 * Grid variant: N columns (4 on /search, 3 in the category switcher sheet),
 * each (W−32)/N wide, row gap 16. Cells size by percentage, so the grid needs
 * no layout measurement.
 */
export function CategoryCircleGrid({
  items,
  columns = 4,
  entranceKey = "shops:circles",
  testID,
}: {
  readonly items: readonly CategoryCircleItem[];
  readonly columns?: number;
  readonly entranceKey?: string;
  readonly testID?: string;
}) {
  const safeColumns = Math.max(1, Math.floor(columns));
  const cellWidth = `${100 / safeColumns}%` as DimensionValue;
  return (
    <View style={styles.grid} testID={testID}>
      {items.map((item, index) => (
        <CategoryCircle
          {...item}
          entranceKey={entranceKey}
          index={index}
          key={item.id}
          width={cellWidth}
        />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  cell: {
    alignItems: "center",
  },
  content: {
    alignItems: "center",
    gap: v2Space.xs,
    width: "100%",
    minHeight: 44,
  },
  plateBox: {
    width: PLATE,
    height: PLATE,
  },
  ring: {
    position: "absolute",
    top: -RING_OFFSET,
    left: -RING_OFFSET,
    width: PLATE + RING_OFFSET * 2,
    height: PLATE + RING_OFFSET * 2,
    borderRadius: (PLATE + RING_OFFSET * 2) / 2,
    borderWidth: 2,
  },
  plate: {
    width: PLATE,
    height: PLATE,
    borderRadius: PLATE / 2,
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
  },
  photo: {
    // Radius on the image itself: Android's new architecture does not reliably
    // clip a child image to the parent's rounded overflow (BrandLogoTile note).
    width: "100%",
    height: "100%",
    borderRadius: PLATE / 2,
  },
  label: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "600",
    textAlign: "center",
    paddingHorizontal: 2,
  },
  rail: {
    flexDirection: "row",
    gap: v2Space.xs,
    paddingHorizontal: v2Space.gutter,
  },
  grid: {
    flexDirection: "row",
    flexWrap: "wrap",
    rowGap: v2Space.md,
    paddingHorizontal: v2Space.gutter,
  },
});
