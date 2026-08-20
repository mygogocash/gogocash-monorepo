import { useQuery } from "@tanstack/react-query";
import {
  ActivityIndicator,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";

import { getSharedAdminApiClient } from "@admin/api/sharedClient";
import { useSharedAdminSession } from "@admin/auth/AdminSessionProvider";
import {
  type DashboardStats,
  type DashboardSummary,
  getDashboardStats,
  getDashboardSummary,
} from "@admin/api/dashboardApi";
import { BarChart } from "@admin/charts/BarChart";
import {
  cardStyle,
  heroMetric,
  screenContentStyle,
  screenStyle,
  space,
  type as typeScale,
  useThemedStyles,
  type AdminTheme,
} from "@admin/theme";

/**
 * A focused subset of the web dashboard (~2,364 client LOC), not a mirror.
 *
 * The two queries are independent on purpose: the summary aggregates
 * conversions and withdrawals and is the more likely to fail or lag, and it
 * must not blank the cheap user counts when it does.
 */
export function DashboardScreen() {
  const styles = useThemedStyles(createDashboardStyles);
  const { state } = useSharedAdminSession();
  const countrySet =
    state.status === "signed-in" ? state.identity.countrySet : undefined;
  const stats = useQuery<DashboardStats>({
    queryKey: ["dashboard", "stats", countrySet],
    queryFn: async () =>
      getDashboardStats(await getSharedAdminApiClient(), countrySet),
  });
  const summary = useQuery<DashboardSummary>({
    queryKey: ["dashboard", "summary", countrySet],
    queryFn: async () =>
      getDashboardSummary(await getSharedAdminApiClient(), countrySet),
  });

  if (stats.isPending && summary.isPending) {
    return <ActivityIndicator accessibilityLabel="Loading dashboard" />;
  }

  const withdraw = summary.data?.withdrawByStatus;
  const currency = summary.data?.currency ?? "";

  return (
    <ScrollView contentContainerStyle={styles.container} style={styles.screen}>
      <View style={styles.card}>
        <Text style={styles.heading}>Users</Text>
        {stats.error ? (
          <Text accessibilityRole="alert" style={styles.error}>
            Could not load user counts: {stats.error.message}
          </Text>
        ) : (
          <BarChart
            data={[
              { label: "GoGoCash", value: stats.data?.gogocashUsers ?? 0 },
              { label: "MyCashback", value: stats.data?.mycashbackUsers ?? 0 },
            ]}
          />
        )}
      </View>

      <View style={styles.card}>
        <Text style={styles.heading}>Withdrawals</Text>
        {summary.error ? (
          <Text accessibilityRole="alert" style={styles.error}>
            Could not load summary: {summary.error.message}
          </Text>
        ) : (
          <>
            <BarChart
              data={[
                { label: "Pending", value: withdraw?.pending.count ?? 0 },
                { label: "Approved", value: withdraw?.approved.count ?? 0 },
                { label: "Rejected", value: withdraw?.rejected.count ?? 0 },
              ]}
              title="By status (count)"
            />
            {/* Hero metrics, stepped by breakpoint. These are the numbers an
                operator opens the screen for, so they get the display size
                rather than sitting at body scale in a label/value row. */}
            <View style={styles.metric}>
              <Text style={styles.label}>Conversions</Text>
              <Text style={styles.metricValue}>
                {summary.data?.conversionCount ?? 0}
              </Text>
            </View>
            <View style={styles.metric}>
              <Text style={styles.label}>Total payout</Text>
              {/* ISO code as a suffix, never a symbol — DESIGN_SYSTEM §6.1. */}
              <Text style={styles.metricValue}>
                {summary.data?.conversionTotalPayout ?? 0} {currency}
              </Text>
            </View>
          </>
        )}
      </View>
    </ScrollView>
  );
}

function createDashboardStyles(t: AdminTheme) {
  return StyleSheet.create({
    screen: screenStyle(t.colors),
    container: {
      ...screenContentStyle(t.layout.screenPadding, t.layout.maxContentWidth),
      gap: t.layout.gutter,
    },
    card: cardStyle(t.colors),
    heading: { ...typeScale.sectionTitle, color: t.colors.ink },
    metric: { gap: space.hair, paddingVertical: space.sm },
    label: { ...typeScale.label, color: t.colors.inkMuted },
    metricValue: {
      ...heroMetric(t.layout.heroScale, t.device),
      color: t.colors.ink,
    },
    error: { ...typeScale.body, color: t.colors.dangerText },
  });
}
