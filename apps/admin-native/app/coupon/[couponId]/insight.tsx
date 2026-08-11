import { useLocalSearchParams } from "expo-router";
import { useQuery } from "@tanstack/react-query";
import { ActivityIndicator, StyleSheet, Text, View } from "react-native";

import { getSharedAdminApiClient } from "@admin/api/sharedClient";
import {
  type CouponInsights,
  getCouponInsights,
} from "@admin/api/couponInsightsApi";
import { BarChart } from "@admin/charts/BarChart";
import {
  screenContentStyle,
  screenStyle,
  space,
  type as typeScale,
  useThemedStyles,
  type AdminTheme,
} from "@admin/theme";

export default function CouponInsightRoute() {
  const styles = useThemedStyles(createCouponInsightStyles);
  const { couponId } = useLocalSearchParams<{ couponId: string }>();
  const key = couponId ?? "";
  const { data, isPending, error } = useQuery<CouponInsights | null>({
    queryKey: ["coupon", "insights", key],
    queryFn: async () =>
      getCouponInsights(await getSharedAdminApiClient(), key),
    enabled: key.trim().length > 0,
  });

  if (!key.trim()) return <Text style={styles.meta}>No coupon selected.</Text>;
  if (isPending)
    return <ActivityIndicator accessibilityLabel="Loading insights" />;
  if (error) {
    return (
      <Text accessibilityRole="alert" style={styles.error}>
        Could not load insights: {error.message}
      </Text>
    );
  }
  if (!data)
    return <Text style={styles.meta}>No insights for this coupon.</Text>;

  return (
    <View style={styles.container}>
      <Text style={styles.title}>{data.name}</Text>
      <Text style={styles.meta}>
        {data.code} · {data.offerName}
      </Text>
      <BarChart
        data={[
          { label: "Detail views", value: data.detailViews },
          { label: "Code copies", value: data.codeCopies },
          { label: "Redemptions", value: data.usageAmount },
        ]}
        title="Engagement"
      />
    </View>
  );
}

function createCouponInsightStyles(t: AdminTheme) {
  return StyleSheet.create({
    container: {
      ...screenContentStyle(t.layout.screenPadding, t.layout.maxContentWidth),
      ...screenStyle(t.colors),
      gap: space.sm,
    },
    title: { ...typeScale.sectionTitle, color: t.colors.ink },
    meta: { ...typeScale.body, color: t.colors.inkMuted },
    /**
     * A load failure rendered in the same muted grey as "No insights for this
     * coupon" reads as an empty state rather than as a fault.
     */
    error: { ...typeScale.body, color: t.colors.dangerText },
  });
}
