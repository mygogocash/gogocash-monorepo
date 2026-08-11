import { useLocalSearchParams } from "expo-router";
import { useQuery } from "@tanstack/react-query";
import { ActivityIndicator, StyleSheet, Text, View } from "react-native";

import { getSharedAdminApiClient } from "@admin/api/sharedClient";
import { type OfferRow, getOffer } from "@admin/api/offersApi";
import {
  screenContentStyle,
  screenStyle,
  space,
  type as typeScale,
  useThemedStyles,
  type AdminTheme,
} from "@admin/theme";

export default function BrandDetailRoute() {
  const styles = useThemedStyles(createBrandDetailStyles);
  const { id } = useLocalSearchParams<{ id: string }>();
  const key = id ?? "";
  const { data, isPending, error } = useQuery<OfferRow | null>({
    queryKey: ["offer", "detail", key],
    queryFn: async () => getOffer(await getSharedAdminApiClient(), key),
    enabled: key.trim().length > 0,
  });

  if (!key.trim()) return <Text style={styles.meta}>No brand selected.</Text>;
  if (isPending)
    return <ActivityIndicator accessibilityLabel="Loading brand" />;
  if (error) {
    return (
      <Text accessibilityRole="alert" style={styles.error}>
        Could not load brand: {error.message}
      </Text>
    );
  }
  if (!data) return <Text style={styles.meta}>Brand not found.</Text>;

  return (
    <View style={styles.container}>
      <Text style={styles.title}>{data.offer_name ?? data._id}</Text>
      <Text style={styles.meta}>{data.categories ?? "—"}</Text>
      <Text style={styles.meta}>{data.status ?? "—"}</Text>
    </View>
  );
}

function createBrandDetailStyles(t: AdminTheme) {
  return StyleSheet.create({
    container: {
      ...screenContentStyle(t.layout.screenPadding, t.layout.maxContentWidth),
      ...screenStyle(t.colors),
      gap: space.xs,
    },
    title: { ...typeScale.sectionTitle, color: t.colors.ink },
    /** Doubles as the standalone empty line, hence its own padding. */
    meta: {
      ...typeScale.body,
      color: t.colors.inkMuted,
      padding: t.layout.screenPadding,
    },
    /**
     * A load failure rendered in the same muted grey as "Brand not found" reads
     * as an empty state rather than as a fault, so it takes the danger ink.
     */
    error: {
      ...typeScale.body,
      color: t.colors.dangerText,
      padding: t.layout.screenPadding,
    },
  });
}
