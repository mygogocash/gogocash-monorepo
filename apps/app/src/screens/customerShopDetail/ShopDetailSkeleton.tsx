import { View } from "react-native";

import { Skeleton, SkeletonText } from "@mobile/components/Skeleton";
import { radii } from "@mobile/theme/tokens";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";

import { createShopDetailScreenStyles } from "./shopDetailStyles";

// Content-shaped loading placeholder handed to the shared resource-state guard's opt-in
// loadingSkeleton prop, so the merchant page's loading state shows a skeleton (hero banner +
// summary card + a couple of detail blocks) instead of the generic spinner. Primitives
// (Skeleton/SkeletonText) already hide themselves from screen readers and skip the pulse
// loop under reduced motion (Wave A).
export function ShopDetailSkeleton() {
  const styles = useThemedStyles(createShopDetailScreenStyles);
  return (
    <View style={styles.skeletonWrap} testID="shop-detail-skeleton">
      <Skeleton height={200} radius={radii.lg} width="100%" />
      <Skeleton
        height={68}
        radius={radii.lg}
        style={styles.skeletonSummary}
        width="90%"
      />
      <SkeletonText lines={3} style={styles.skeletonBlock} />
      <SkeletonText lines={4} style={styles.skeletonBlock} />
    </View>
  );
}
