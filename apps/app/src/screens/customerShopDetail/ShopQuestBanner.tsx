import { Link } from "expo-router";
import { Image, StyleSheet } from "react-native";

import { MotionPressable } from "@mobile/components/MotionPressable";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";

import { questBannerAssets, type ShopDetail } from "./shopDetailModel";
import { createShopDetailScreenStyles } from "./shopDetailStyles";

export function ShopQuestBanner({ shop }: { shop: ShopDetail }) {
  const styles = useThemedStyles(createShopDetailScreenStyles);
  const questBannerFrameStyle = StyleSheet.flatten([
    styles.questBannerFrame,
    {
      aspectRatio: shop.questBanner.imageWidth / shop.questBanner.imageHeight,
      borderRadius: shop.questBanner.radius,
    },
  ]);

  return (
    <Link asChild href={shop.questBanner.href as never}>
      <MotionPressable
        accessibilityLabel={shop.questBanner.accessibilityLabel}
        pressScale={0.99}
        style={questBannerFrameStyle}
      >
        <Image
          accessibilityLabel={shop.questBanner.accessibilityLabel}
          alt={shop.questBanner.accessibilityLabel}
          resizeMode="cover"
          source={questBannerAssets[shop.questBanner.imageAsset]}
          style={styles.questBannerImage}
        />
      </MotionPressable>
    </Link>
  );
}
