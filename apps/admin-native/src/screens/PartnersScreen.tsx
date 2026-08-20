import { useQuery } from "@tanstack/react-query";
import {
  ActivityIndicator,
  FlatList,
  StyleSheet,
  Text,
  View,
} from "react-native";

import { getSharedAdminApiClient } from "@admin/api/sharedClient";
import { useSharedAdminSession } from "@admin/auth/AdminSessionProvider";
import { type PartnerAppSummary, listPartners } from "@admin/api/partnersApi";
import {
  insetStyle,
  screenContentStyle,
  space,
  type as typeScale,
  useThemedStyles,
  type AdminTheme,
} from "@admin/theme";

export function PartnersScreen() {
  const styles = useThemedStyles(createPartnersStyles);
  const { state } = useSharedAdminSession();
  const countrySet =
    state.status === "signed-in" ? state.identity.countrySet : undefined;
  const { data, isPending, error } = useQuery<PartnerAppSummary[]>({
    queryKey: ["partners", "list", countrySet],
    queryFn: async () =>
      listPartners(await getSharedAdminApiClient(), countrySet),
  });

  if (isPending)
    return <ActivityIndicator accessibilityLabel="Loading partners" />;

  // Surface the failure. An empty table on an auth error is how a broken
  // session gets mistaken for "no partners yet".
  if (error) {
    return (
      <View style={styles.container}>
        <Text style={styles.error}>
          Could not load partners: {error.message}
        </Text>
      </View>
    );
  }

  if (!data || data.length === 0) {
    return (
      <View style={styles.container}>
        <Text style={styles.empty}>No partners yet.</Text>
      </View>
    );
  }

  return (
    <FlatList
      data={data}
      keyExtractor={(item) => item.partner_key}
      contentContainerStyle={styles.container}
      renderItem={({ item }) => (
        <View style={styles.row}>
          <Text style={styles.name}>{item.display_name}</Text>
          <Text style={styles.meta}>{item.partner_key}</Text>
          <Text style={styles.meta}>{item.status}</Text>
        </View>
      )}
    />
  );
}

function createPartnersStyles(t: AdminTheme) {
  return StyleSheet.create({
    container: {
      ...screenContentStyle(t.layout.screenPadding, t.layout.maxContentWidth),
      backgroundColor: t.colors.canvas,
      gap: space.sm,
    },
    // Each partner is a card, not a table row.
    row: insetStyle(t.colors),
    name: { ...typeScale.subtitle, color: t.colors.ink },
    meta: { ...typeScale.body, color: t.colors.inkMuted },
    empty: { ...typeScale.value, color: t.colors.inkMuted },
    error: { ...typeScale.value, color: t.colors.dangerText },
  });
}
