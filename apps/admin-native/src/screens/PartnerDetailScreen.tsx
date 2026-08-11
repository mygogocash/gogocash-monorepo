import { useQuery } from "@tanstack/react-query";
import { ActivityIndicator, StyleSheet, Text, View } from "react-native";

import { getSharedAdminApiClient } from "@admin/api/sharedClient";
import { formatDateTime } from "@admin/format/dateFormat";
import { type PartnerAppSummary, getPartner } from "@admin/api/partnersApi";
import {
  screenContentStyle,
  screenStyle,
  space,
  type as typeScale,
  useThemedStyles,
  type AdminTheme,
} from "@admin/theme";

export type PartnerDetailScreenProps = { partnerKey: string };

/**
 * Read-only. The credential issue/revoke flows from the web screen are
 * deliberately NOT ported: they are write paths behind @Roles('approver'), and
 * one of them reveals a secret exactly once — which needs a considered
 * treatment on a device (clipboard, screenshot exposure, app-switcher preview)
 * rather than a straight port.
 */
export function PartnerDetailScreen({ partnerKey }: PartnerDetailScreenProps) {
  const styles = useThemedStyles(createPartnerDetailStyles);
  const { data, isPending, error } = useQuery<PartnerAppSummary | null>({
    queryKey: ["partners", "detail", partnerKey],
    queryFn: async () =>
      getPartner(await getSharedAdminApiClient(), partnerKey),
    // No key, no request: routing to this screen without one is a bug, and
    // hitting /admin/partners/ would list rather than 404.
    enabled: partnerKey.trim().length > 0,
  });

  if (!partnerKey.trim()) {
    return (
      <View style={styles.container}>
        <Text style={styles.meta}>No partner selected.</Text>
      </View>
    );
  }

  if (isPending) {
    return <ActivityIndicator accessibilityLabel="Loading partner" />;
  }

  if (error) {
    return (
      <View style={styles.container}>
        <Text accessibilityRole="alert" style={styles.error}>
          Could not load partner: {error.message}
        </Text>
      </View>
    );
  }

  if (!data) {
    return (
      <View style={styles.container}>
        <Text style={styles.meta}>Partner not found.</Text>
      </View>
    );
  }

  return (
    <View style={styles.container}>
      <Text style={styles.title}>{data.display_name}</Text>
      <Text style={styles.label}>Key</Text>
      <Text style={styles.value}>{data.partner_key}</Text>
      <Text style={styles.label}>Status</Text>
      <Text style={styles.value}>{data.status}</Text>
      {data.created_at ? (
        <>
          <Text style={styles.label}>Created</Text>
          <Text style={styles.value}>
            {formatDateTime(data.created_at, { seconds: false })}
          </Text>
        </>
      ) : null}
    </View>
  );
}

function createPartnerDetailStyles(t: AdminTheme) {
  return StyleSheet.create({
    container: {
      ...screenContentStyle(t.layout.screenPadding, t.layout.maxContentWidth),
      ...screenStyle(t.colors),
      gap: space.xs,
    },
    title: {
      ...typeScale.sectionTitle,
      color: t.colors.ink,
      marginBottom: space.sm,
    },
    label: { ...typeScale.label, color: t.colors.inkMuted, marginTop: space.sm },
    value: { ...typeScale.subtitle, color: t.colors.ink },
    meta: { ...typeScale.value, color: t.colors.inkMuted },
    error: { ...typeScale.value, color: t.colors.dangerText },
  });
}
