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
  getDashboardInsights,
  getDashboardStats,
  getDashboardSummary,
} from "@admin/api/dashboardApi";
import { listPartners } from "@admin/api/partnersApi";
import { BarChart } from "@admin/charts/BarChart";
import { MoneyOverTime } from "@admin/charts/MoneyOverTime";
import {
  insetStyle,
  numericType,
  screenContentStyle,
  screenStyle,
  space,
  type as typeScale,
  useThemedStyles,
  type AdminTheme,
} from "@admin/theme";

/**
 * Executive summary from REAL endpoints.
 *
 * The web /executive renders applyExecutiveFilters() over 284 lines of
 * fixtures in src/data/executive/mockExecutiveData.ts — every figure on it is
 * invented, and it says so in its own UI. Porting that would have shipped
 * fabricated funnel, cohort and waterfall numbers to a phone.
 *
 * So this is not a port of that screen. It is the subset of its KPIs that a
 * real endpoint can answer, sourced from endpoints already ported and tested:
 *
 *   users            /admin/dashboard/stats
 *   conversions      /admin/dashboard/summary
 *   withdrawals      /admin/dashboard/summary
 *   partners         /admin/partners
 *   period KPIs      /admin/dashboard/insights (sale amount, points issued,
 *                    registrations trend, top offers)
 *
 * The insights figures are labelled as what they are — sale amount of tracked
 * conversions, points issued — not as the fixture metrics they approximate.
 * What still has NO backing data is named at the bottom of the screen rather
 * than omitted silently, because an executive screen that quietly drops
 * metrics is worse than one that says which are missing.
 */

const UNSOURCED = [
  "Monthly / daily active users",
  "Net revenue",
  "Acquisition funnel",
  "Retention cohorts",
  "Revenue waterfall",
];

/** Bars get unreadable past ~two weeks of dailies on a phone. */
const REGISTRATION_TREND_DAYS = 14;
const TOP_OFFER_ROWS = 5;

export function ExecutiveScreen() {
  const styles = useThemedStyles(createExecutiveStyles);
  const { state } = useSharedAdminSession();
  const countrySet =
    state.status === "signed-in" ? state.identity.countrySet : undefined;
  const client = () => getSharedAdminApiClient();
  const stats = useQuery({
    queryKey: ["dashboard", "stats", countrySet],
    queryFn: async () => getDashboardStats(await client(), countrySet),
  });
  const summary = useQuery({
    queryKey: ["dashboard", "summary", countrySet],
    queryFn: async () => getDashboardSummary(await client(), countrySet),
  });
  const partners = useQuery({
    queryKey: ["partners", "list", countrySet],
    queryFn: async () => listPartners(await client(), countrySet),
  });
  const insights = useQuery({
    queryKey: ["dashboard", "insights", countrySet],
    queryFn: async () =>
      getDashboardInsights(await client(), undefined, countrySet),
  });

  if (
    stats.isPending &&
    summary.isPending &&
    partners.isPending &&
    insights.isPending
  ) {
    return <ActivityIndicator accessibilityLabel="Loading executive summary" />;
  }

  const failed = [stats, summary, partners, insights].filter(
    (q) => q.error,
  ).length;
  const withdraw = summary.data?.withdrawByStatus;
  const currency = summary.data?.currency ?? "";
  const trend = (insights.data?.registrations ?? []).slice(
    -REGISTRATION_TREND_DAYS,
  );
  const topOffers = [...(insights.data?.topOffers ?? [])]
    .sort((a, b) => b.conversions - a.conversions)
    .slice(0, TOP_OFFER_ROWS);

  return (
    <ScrollView
      contentContainerStyle={styles.container}
      style={styles.screen}
      testID="executive-screen"
    >
      {failed > 0 ? (
        <Text accessibilityRole="alert" style={styles.error}>
          {failed} of 4 sources failed. Figures below exclude them.
        </Text>
      ) : null}

      <BarChart
        data={[
          { label: "GoGoCash", value: stats.data?.gogocashUsers ?? 0 },
          { label: "MyCashback", value: stats.data?.mycashbackUsers ?? 0 },
        ]}
        title="Registered users"
      />

      <BarChart
        data={[
          { label: "Pending", value: withdraw?.pending.count ?? 0 },
          { label: "Approved", value: withdraw?.approved.count ?? 0 },
          { label: "Rejected", value: withdraw?.rejected.count ?? 0 },
        ]}
        title="Withdrawals by status"
      />

      <Text style={styles.kpi}>
        Conversions: {summary.data?.conversionCount ?? 0}
      </Text>
      <Text style={styles.kpi}>
        Total payout: {summary.data?.conversionTotalPayout ?? 0} {currency}
      </Text>
      <Text style={styles.kpi}>Partners: {partners.data?.length ?? 0}</Text>

      {insights.data ? (
        <>
          {/* Labelled as what they are, not the fixture metrics they
              approximate: sale amount of TRACKED conversions, points issued. */}
          <Text style={styles.kpi}>
            Sale amount ({insights.data.range || "period"}):{" "}
            {insights.data.saleAmount} {insights.data.currency}
          </Text>
          <Text style={styles.kpi}>
            Points issued ({insights.data.range || "period"}):{" "}
            {insights.data.pointsIssued}
          </Text>

          {/*
            The dated money series. It needed no API work — the endpoint was
            already sending it and this client was discarding it.
          */}
          <MoneyOverTime
            currency={insights.data.currency}
            points={insights.data.statistics.day}
          />

          {trend.length > 0 ? (
            <BarChart
              data={trend.map((row) => ({
                // "2026-08-09" → "08-09"; a phone-width axis has no room for years.
                label: row.date.slice(5),
                value: row.users,
              }))}
              title="New registrations by day"
            />
          ) : null}

          {topOffers.length > 0 ? (
            <>
              <Text style={styles.heading}>Top offers by conversions</Text>
              {topOffers.map((offer) => (
                <Text key={offer.offerName} style={styles.kpi}>
                  {offer.offerName}: {offer.conversions} conv · payout{" "}
                  {offer.payout} {insights.data.currency}
                </Text>
              ))}
            </>
          ) : null}
        </>
      ) : null}

      <Text style={styles.heading}>Not shown — no data source</Text>
      <View style={styles.unsourced}>
        {UNSOURCED.map((metric) => (
          <Text key={metric} style={styles.missing}>
            {metric}
          </Text>
        ))}
        <Text style={styles.note}>
          The web executive dashboard renders these from fixtures, not from the
          API. They are listed rather than invented.
        </Text>
      </View>
    </ScrollView>
  );
}

function createExecutiveStyles(t: AdminTheme) {
  return StyleSheet.create({
    screen: screenStyle(t.colors),
    container: {
      ...screenContentStyle(t.layout.screenPadding, t.layout.maxContentWidth),
      gap: space.xs,
    },
    // Tabular: every KPI line here ends in a number, and they stack vertically.
    kpi: {
      ...numericType.value,
      color: t.colors.ink,
      paddingVertical: space.xs,
    },
    heading: {
      ...typeScale.subtitle,
      color: t.colors.ink,
      marginTop: space.xl,
    },
    /**
     * The unsourced block is deliberately CONTAINED and muted.
     *
     * A bare list of metric names in body ink reads like a list of values whose
     * numbers failed to load. Inside a recessed panel with muted ink it reads as
     * what it is: metrics with no data source. That distinction is the whole
     * reason this section exists instead of the web screen's fixtures.
     */
    unsourced: { ...insetStyle(t.colors), marginTop: space.sm },
    missing: {
      ...typeScale.body,
      color: t.colors.inkMuted,
      paddingVertical: space.hair,
    },
    note: { ...typeScale.caption, color: t.colors.inkSubtle },
    error: { ...typeScale.body, color: t.colors.dangerText },
  });
}
