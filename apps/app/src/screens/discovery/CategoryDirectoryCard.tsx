import { useState } from "react";
import { Link } from "expo-router";
import { Image } from "expo-image";
import { StyleSheet, View, type ViewStyle } from "react-native";
import { ArrowRight as ArrowRightIcon } from "@mobile/theme/icons";
import { Text } from "@mobile/theme/AppText";
import { webCategoryDirectory } from "@mobile/design/webDesignParity";
import { MotionPressable } from "@mobile/components/MotionPressable";
import { CategoryArt } from "@mobile/components/v2/categoryArt/CategoryArt";
import { getCategoryCardArtLayout } from "@mobile/components/v2/categoryArt/categoryArtLayout";
import { trackCategorySelect } from "@mobile/analytics/events";
import { useCopy } from "@mobile/i18n/useCopy";
import { getCategoryTone } from "@mobile/theme/categoryColors";
import { motion } from "@mobile/theme/motion";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import { typography } from "@mobile/theme/tokens";

import { createDiscoveryScreenStyles } from "./customerDiscoveryStyles";
import { type CategoryDirectoryItem } from "./discoveryTypes";

function toLength(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

/** Padding + border on one side of the card: the image frame fills the rest of its width. */
function getCardContentInset(style: ViewStyle): number {
  return (
    toLength(style.paddingLeft ?? style.paddingHorizontal ?? style.padding) +
    toLength(style.borderLeftWidth ?? style.borderWidth)
  );
}

export function CategoryDirectoryCard({
  cardWidth,
  category,
  index,
  isDesktop,
}: {
  cardWidth: number;
  category: CategoryDirectoryItem;
  index: number;
  isDesktop: boolean;
}) {
  const styles = useThemedStyles(createDiscoveryScreenStyles);
  const { colors } = useTheme();
  const tc = useCopy();
  // An upload that fails to load falls back to the category art, never an empty frame.
  const [failedImageUri, setFailedImageUri] = useState<string | null>(null);
  const imageUri =
    category.imageUri && category.imageUri !== failedImageUri ? category.imageUri : null;
  // No upload: the category's own illustration on its tinted plate (categoryColors).
  const artLayout = getCategoryCardArtLayout(
    cardWidth -
      2 *
        getCardContentInset(
          StyleSheet.flatten([
            styles.categoryDirectoryCard,
            isDesktop ? styles.categoryDirectoryCardDesktop : null,
          ]),
        ),
    toLength(StyleSheet.flatten(styles.categoryDirectoryImageFrame).aspectRatio) || 1,
  );
  const artPlate = getCategoryTone(colors, category.iconKey).plate;

  return (
    // Fire merchant_category_select on the Link (composed before navigation, same
    // as HeroBannerLink's select_promotion) — a category tap is a real intent signal.
    <Link
      asChild
      href={category.href as never}
      onPress={() =>
        trackCategorySelect(null, {
          categoryName: category.title,
          source: "category_directory",
        })
      }
    >
      <MotionPressable
        accessibilityLabel={`${category.title} ${webCategoryDirectory.cardCta}`}
        accessibilityRole="link"
        pressScale={motion.scale.subtlePress}
        style={StyleSheet.flatten([
          styles.categoryDirectoryCard,
          {
            width: cardWidth,
          },
          isDesktop ? styles.categoryDirectoryCardDesktop : null,
        ])}
        testID={`category-directory-card-${index}`}
      >
        <View
          style={[
            styles.categoryDirectoryImageFrame,
            imageUri ? null : { backgroundColor: artPlate },
          ]}
        >
          {imageUri ? (
            // Decorative like the art: the card's accessibilityLabel names the category.
            <Image
              accessibilityElementsHidden
              accessible={false}
              alt=""
              aria-hidden
              cachePolicy="memory-disk"
              contentFit="cover"
              importantForAccessibility="no-hide-descendants"
              onError={() => setFailedImageUri(imageUri)}
              recyclingKey={imageUri}
              source={{ uri: imageUri }}
              style={styles.categoryDirectoryImage}
              testID={`category-directory-image-${index}`}
            />
          ) : (
            <View
              style={[
                styles.categoryDirectoryArt,
                { left: artLayout.left, top: artLayout.top },
              ]}
            >
              <CategoryArt iconKey={category.iconKey} size={artLayout.size} />
            </View>
          )}
          <View style={styles.categoryDirectoryBadge}>
            <Text style={styles.categoryDirectoryBadgeText}>{tc(webCategoryDirectory.cardEyebrow)}</Text>
          </View>
        </View>

        <View style={styles.categoryDirectoryCardBody}>
          <Text
            numberOfLines={2}
            style={[
              styles.categoryDirectoryCardTitle,
              isDesktop ? styles.categoryDirectoryCardTitleDesktop : null,
            ]}
          >
            {tc(category.title)}
          </Text>
          <View style={styles.categoryDirectoryCardFooter}>
            <Text numberOfLines={1} style={styles.categoryDirectoryCardCta}>
              {tc(webCategoryDirectory.cardCta)}
            </Text>
            <View style={styles.categoryDirectoryArrowCircle}>
              <ArrowRightIcon
                color={colors.primaryDark}
                size={16}
                strokeWidth={typography.iconStrokeWidth}
                style={styles.categoryDirectoryArrowIcon}
              />
            </View>
          </View>
        </View>
      </MotionPressable>
    </Link>
  );
}
