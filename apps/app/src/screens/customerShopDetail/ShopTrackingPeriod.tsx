import { View } from "react-native";

import { useCopy } from "@mobile/i18n/useCopy";
import { Text } from "@mobile/theme/AppText";
import {
  Banknote as BanknoteIcon,
  CheckCircle as CheckCircleIcon,
  ShoppingBag as ShoppingBagIcon,
} from "@mobile/theme/icons";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { typography } from "@mobile/theme/tokens";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";

import type { ShopDetail } from "./shopDetailModel";
import { createShopDetailScreenStyles } from "./shopDetailStyles";

type TrackingStep = ShopDetail["trackingPeriod"][number];

export function ShopTrackingPeriod({ shop }: { shop: ShopDetail }) {
  const styles = useThemedStyles(createShopDetailScreenStyles);
  const tc = useCopy();
  return (
    <View style={styles.trackingSection}>
      <Text style={styles.sectionTitle}>{tc("Cashback Tracking Period")}</Text>
      <View style={styles.trackingRow}>
        {shop.trackingPeriod.map((step, index) => (
          <TrackingStepItem
            key={step.label}
            showConnector={index < shop.trackingPeriod.length - 1}
            step={step}
          />
        ))}
      </View>
    </View>
  );
}

// Tracking details like "within 30 day" carry a dynamic count, so the catalog
// can't hold every variant — translate the "within"/"day" halves around the
// number; anything else goes through tc() whole.
export function translateTrackingDetail(
  detail: string,
  tc: (s: string) => string,
): string {
  const match = detail.match(/^within (\d+) day$/);
  if (match) {
    return `${tc("within")} ${match[1]} ${tc("day")}`;
  }
  return tc(detail);
}

function TrackingStepItem({
  showConnector,
  step,
}: {
  showConnector: boolean;
  step: TrackingStep;
}) {
  const styles = useThemedStyles(createShopDetailScreenStyles);
  const tc = useCopy();
  return (
    <View style={styles.trackingItemWrap}>
      <View style={styles.trackingItem}>
        <TrackingIcon name={step.icon} />
        <Text style={styles.trackingLabel}>{tc(step.label)}</Text>
        <Text style={styles.trackingDetail}>
          {translateTrackingDetail(step.detail, tc)}
        </Text>
        {/* Default subtitles ("from the following month" / "after validation")
            have catalog entries so tc() localizes them; admin-entered custom
            subtitles miss the catalog and render as-typed. */}
        {step.subtitle ? (
          <Text style={styles.trackingSubtitle}>{tc(step.subtitle)}</Text>
        ) : null}
      </View>
      {showConnector ? <View style={styles.trackingConnector} /> : null}
    </View>
  );
}

function TrackingIcon({ name }: { name: TrackingStep["icon"] }) {
  const { colors } = useTheme();
  const Icon =
    name === "shopping"
      ? ShoppingBagIcon
      : name === "check"
        ? CheckCircleIcon
        : BanknoteIcon;

  return (
    <Icon
      color={colors.muted}
      size={24}
      strokeWidth={typography.iconStrokeWidth}
    />
  );
}
