import { StyleSheet, Text, View } from "react-native";

import type { StatisticsPoint } from "@admin/api/dashboardApi";
import { BarChart, type BarDatum } from "@admin/charts/BarChart";
import { formatAmount } from "@admin/money-path/formatMoney";
import {
  numericType,
  space,
  type as typeScale,
  useThemedStyles,
  type AdminTheme,
} from "@admin/theme";

/**
 * GMV and payout over time, on ONE shared scale.
 *
 * WHY THE SHARED SCALE IS THE WHOLE POINT. `BarChart` normalises to its own
 * series' maximum, which is right when comparing categories and wrong here.
 * Payout is a fraction of GMV, so two independently-scaled charts render both
 * series at the same visual length — they look alike even while the margin
 * between them collapses, which is the one relationship an operator is scanning
 * for. Both charts are therefore given the same `scaleMax`, so payout renders as
 * the fraction of GMV it actually is.
 *
 * A single dual-line chart on a shared axis would show this more directly, and was
 * the original design. It needs `react-native-svg`, a new native dependency here;
 * that was declined in favour of no new dependency, so the shared scale plus the
 * stated ratio below recover the comparison without one.
 *
 * WHAT THESE NUMBERS ARE, EXACTLY. The server accrues `saleAmount` and `payout`
 * only for conversions whose currency is THB AND whose status is financially
 * included, while its conversion COUNT is ungated. A bucket can therefore show
 * conversions with no money against it, and that is correct rather than a bug — so
 * the money series are labelled settled-THB-only on screen. Labelling it is not
 * decoration: unlabelled, the mismatch reads as broken arithmetic, and the
 * tempting repair is to reconcile the two into a number that is wrong.
 */

export type MoneyOverTimeProps = {
  points: readonly StatisticsPoint[];
  currency: string;
  /** Most recent buckets to show. Bars get unreadable past ~two weeks on a phone. */
  maxBuckets?: number;
};

const DEFAULT_MAX_BUCKETS = 14;

/** `dd/mm` — §6.1 date order, trimmed to fit the 96pt label column. */
export function shortBucketLabel(date: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (match) return `${match[3]}/${match[2]}`;
  // Month (`2026-08`), quarter (`2026-Q3`) and year (`2026`) buckets arrive in
  // their own shapes; show them as sent rather than mangling them into a day.
  return date || "—";
}

/**
 * The scale both charts share: the largest real value across BOTH series.
 *
 * Exported for testing. Nulls contribute nothing — an absent value must not become
 * a zero that drags the scale, nor a NaN that collapses every bar.
 */
export function sharedScaleMax(points: readonly StatisticsPoint[]): number {
  const values = points.flatMap((point) =>
    [point.saleAmount, point.payout].filter(
      (value): value is number =>
        value !== null && Number.isFinite(value) && value > 0,
    ),
  );
  return values.length === 0 ? 0 : Math.max(...values);
}

/**
 * Payout as a percentage of GMV across the window, or `null` when it cannot be
 * computed.
 *
 * Exported for testing. Returns `null` rather than 0 when GMV is 0, because
 * "0% paid out" and "no basis to divide by" are different claims and only the
 * first is a fact about the business.
 */
export function payoutRatioPct(
  points: readonly StatisticsPoint[],
): number | null {
  const total = (pick: (point: StatisticsPoint) => number | null) =>
    points.reduce((sum, point) => {
      const value = pick(point);
      return value !== null && Number.isFinite(value) ? sum + value : sum;
    }, 0);

  const gmv = total((point) => point.saleAmount);
  if (gmv <= 0) return null;
  return Math.round((total((point) => point.payout) / gmv) * 1000) / 10;
}

export function MoneyOverTime({
  points,
  currency,
  maxBuckets = DEFAULT_MAX_BUCKETS,
}: MoneyOverTimeProps) {
  const styles = useThemedStyles(createMoneyOverTimeStyles);
  const buckets = points.slice(-maxBuckets);

  if (buckets.length === 0) {
    return (
      <View style={styles.section}>
        <Text style={styles.heading}>GMV and payout over time</Text>
        <Text style={styles.empty}>
          No dated activity in this period. This is a real answer from the API,
          not a missing data source.
        </Text>
      </View>
    );
  }

  const scaleMax = sharedScaleMax(buckets);
  const ratio = payoutRatioPct(buckets);
  // `formatAmount` rather than a template: it groups thousands, caps fractions at
  // two decimals and appends the ISO code as a suffix (§6.1, never a symbol).
  // Interpolating the raw number instead produced "86.80000000000001 THB" on the
  // first render — float noise presented as a settled figure.
  const money = (value: number) => formatAmount(value, currency);

  const toBars = (pick: (point: StatisticsPoint) => number | null): BarDatum[] =>
    buckets.map((point) => ({
      label: shortBucketLabel(point.date),
      value: pick(point),
    }));

  return (
    <View style={styles.section}>
      <Text style={styles.heading}>GMV and payout over time</Text>
      <Text style={styles.note}>
        Both charts share one scale, so payout is drawn as the fraction of GMV it
        actually is. Settled THB conversions only — a bucket can show conversions
        elsewhere on this screen with no money here, which is correct.
      </Text>

      <BarChart
        data={toBars((point) => point.saleAmount)}
        format={money}
        scaleMax={scaleMax}
        title="GMV (sale amount)"
      />
      <BarChart
        data={toBars((point) => point.payout)}
        format={money}
        scaleMax={scaleMax}
        title="Payout (estimated earnings)"
      />

      <Text style={styles.ratio}>
        {ratio === null
          ? "Payout share: — (no settled GMV in this period to divide by)"
          : `Payout share: ${ratio}% of GMV over these ${buckets.length} buckets`}
      </Text>
    </View>
  );
}

function createMoneyOverTimeStyles(t: AdminTheme) {
  return StyleSheet.create({
    section: { gap: space.xs, marginTop: space.lg },
    heading: { ...typeScale.subtitle, color: t.colors.ink },
    note: { ...typeScale.caption, color: t.colors.inkSubtle },
    ratio: { ...numericType.value, color: t.colors.ink, marginTop: space.xs },
    empty: { ...typeScale.body, color: t.colors.inkMuted },
  });
}
