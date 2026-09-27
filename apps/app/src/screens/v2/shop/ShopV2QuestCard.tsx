import { Link } from "expo-router";
import { Image, StyleSheet, View, type ImageSourcePropType } from "react-native";

import { SpringPressable } from "@mobile/components/SpringPressable";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { motion } from "@mobile/theme/motion";
import { v2Shape, v2Surfaces } from "@mobile/theme/v2Tokens";

export type ShopV2QuestBanner = {
  readonly href: string;
  readonly accessibilityLabel: string;
  readonly imageWidth: number;
  readonly imageHeight: number;
};

/*
 * v2 frame for the GoGoQuest banner. The banner is a finished image (its copy
 * is part of the artwork), so it stays an image: same asset, same link, same
 * label as the legacy ShopQuestBanner. Only the frame is v2 — the 16dp card
 * radius, a hairline, and the shared spring press (still under Reduce Motion).
 */
export function ShopV2QuestCard({
  banner,
  source,
}: {
  readonly banner: ShopV2QuestBanner;
  readonly source: ImageSourcePropType;
}) {
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  // Link asChild forwards style through a Slot that rejects arrays on web.
  const frameStyle = StyleSheet.flatten([
    styles.frame,
    {
      aspectRatio: banner.imageWidth / banner.imageHeight,
      borderColor: surfaces.borderSubtle,
    },
  ]);

  return (
    <Link asChild href={banner.href as never}>
      <SpringPressable
        accessibilityLabel={banner.accessibilityLabel}
        accessibilityRole="link"
        contentStyle={frameStyle}
        pressScale={motion.scale.subtlePress}
        style={styles.cell}
        testID="shop-detail-v2-quest"
      >
        {/* The link carries the label; the artwork is hidden so it is not read twice. */}
        <View
          accessibilityElementsHidden
          aria-hidden
          importantForAccessibility="no-hide-descendants"
          style={styles.clip}
        >
          <Image
            accessible={false}
            resizeMode="cover"
            source={source}
            style={styles.image}
          />
        </View>
      </SpringPressable>
    </Link>
  );
}

const styles = StyleSheet.create({
  cell: {
    width: "100%",
  },
  frame: {
    width: "100%",
    borderRadius: v2Shape.card,
    borderWidth: 1,
    overflow: "hidden",
  },
  clip: {
    flex: 1,
    borderRadius: v2Shape.card - 1,
    overflow: "hidden",
  },
  image: {
    width: "100%",
    height: "100%",
  },
});
