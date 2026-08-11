import { StyleSheet, Text, View } from "react-native";

import { ABSENT } from "@admin/money-path/formatMoney";
import {
  barFillStyle,
  barTrackStyle,
  numericType,
  space,
  type as typeScale,
  useThemedStyles,
  type AdminTheme,
} from "@admin/theme";

/**
 * Bar chart drawn with flexbox Views. NO charting dependency.
 *
 * The web admin uses ApexCharts (dashboard) and recharts (executive); neither
 * runs on React Native primitives. The plan named `victory-native` as the
 * replacement, but that pulls in react-native-svg, and this repo's
 * `min-release-age = 7` makes adding two new packages a deliberate step rather
 * than an incidental one.
 *
 * Both of those charts plot a single numeric series against category labels —
 * a proportional bar per category. That does not need a rendering library, and
 * a View-based implementation has properties a library does not: it is
 * unit-testable without a canvas or an SVG mock, and it cannot regress on an
 * Expo SDK bump.
 *
 * If a later screen genuinely needs axes, tooltips, or interaction, escalate
 * then — with a real requirement rather than an assumed one.
 *
 * FIXED HERE: the track and the bar both shipped without a `backgroundColor`, so
 * every bar rendered transparent and the chart read as missing data rather than
 * as a styling bug. Colours now come from `chartSeries`/`chartTrack`, which the
 * theme gate asserts clear 3:1 against each other in both modes.
 */

/**
 * `value: null` means NO DATA, which is not the same as zero.
 *
 * A zero-height bar and a no-data bar look identical, so a null renders an empty
 * track and an em dash in the value column instead of a bar of length 0. On a
 * money series that distinction is the difference between "we took nothing that
 * day" and "we do not know", and only one of those is a fact.
 */
export type BarDatum = { label: string; value: number | null };

/**
 * §6.1: an absent value renders as an em dash, never as a number.
 *
 * Reused from the money-path formatter rather than redeclared, so the two cannot
 * drift into showing different marks for the same "no data".
 */
const NO_DATA = ABSENT;

export type BarChartProps = {
  data: readonly BarDatum[];
  /** Rendered above the plot for screen readers and sighted users alike. */
  title?: string;
  /** Formats a value for its row label. Defaults to a plain number. */
  format?: (value: number) => string;
  /**
   * Scale bars against this instead of the series' own maximum.
   *
   * This is what lets two charts be compared. Left to itself each chart
   * normalises to its own peak, so a payout series and the GMV series it is a
   * fraction of render at the same visual length — the two look alike even while
   * the margin between them collapses, which is precisely the relationship an
   * operator is scanning for. Passing the same `scaleMax` to both makes payout
   * render as the fraction of GMV it actually is.
   *
   * Ignored when not finite or not positive, falling back to the per-series
   * maximum rather than dividing by zero and collapsing every bar.
   */
  scaleMax?: number;
};

/**
 * Exported for testing: the width percentage each bar takes.
 *
 * Scales against the maximum, not the sum — a share-of-total scale makes a
 * dominant category swamp everything else into invisible slivers, which is the
 * opposite of what an operator scanning a dashboard needs.
 *
 * A non-finite or negative value contributes 0 rather than NaN, because a
 * width of "NaN%" silently collapses the bar and the row reads as zero.
 *
 * NOTE this is the wrong scale for a utilisation meter, where 100% must mean
 * 100%. Use a dedicated meter for that rather than reusing this.
 */
export function barWidths(
  data: readonly BarDatum[],
  scaleMax?: number,
): number[] {
  const safe = data.map((d) =>
    d.value !== null && Number.isFinite(d.value) && d.value > 0 ? d.value : 0,
  );
  // A caller-supplied scale only wins when it is usable. A zero or negative
  // `scaleMax` would divide every bar to nothing or flip it negative, so fall
  // back to the series maximum rather than rendering a chart of empty tracks.
  const max =
    scaleMax !== undefined && Number.isFinite(scaleMax) && scaleMax > 0
      ? scaleMax
      : Math.max(...safe, 0);
  if (max === 0) return safe.map(() => 0);
  // Clamped: a value above `scaleMax` must not render past the track.
  return safe.map((v) => Math.min(100, Math.round((v / max) * 100)));
}

export function BarChart({ data, title, format, scaleMax }: BarChartProps) {
  const styles = useThemedStyles(createBarChartStyles);
  const widths = barWidths(data, scaleMax);
  const render = format ?? ((v: number) => String(v));

  if (data.length === 0) {
    return (
      <View style={styles.container}>
        {title ? <Text style={styles.title}>{title}</Text> : null}
        <Text style={styles.empty}>No data.</Text>
      </View>
    );
  }

  return (
    <View style={styles.container}>
      {title ? <Text style={styles.title}>{title}</Text> : null}
      {data.map((datum, i) => {
        // Read aloud and printed as "no data", never as 0 — see BarDatum.
        const shown = datum.value === null ? NO_DATA : render(datum.value);
        return (
          <View key={datum.label} style={styles.row}>
            <Text style={styles.label}>{datum.label}</Text>
            <View style={styles.track}>
              {datum.value === null ? null : (
                <View
                  accessibilityLabel={`${datum.label}: ${shown}`}
                  style={[styles.bar, { width: `${widths[i]}%` }]}
                />
              )}
            </View>
            {/*
              Labelled ONLY when there is no bar. When a bar exists it already
              announces "label: value", and duplicating that here makes every
              `getByLabelText` match two nodes — which is how this was caught.
            */}
            <Text
              accessibilityLabel={
                datum.value === null ? `${datum.label}: no data` : undefined
              }
              style={styles.value}
            >
              {shown}
            </Text>
          </View>
        );
      })}
    </View>
  );
}

function createBarChartStyles(t: AdminTheme) {
  return StyleSheet.create({
    container: { gap: space.xs, paddingVertical: space.sm },
    title: { ...typeScale.value, color: t.colors.ink },
    row: { alignItems: "center", flexDirection: "row", gap: space.sm },
    label: { ...typeScale.caption, color: t.colors.inkMuted, width: 96 },
    track: barTrackStyle(t.colors),
    bar: barFillStyle(t.colors),
    // Tabular figures: a right-aligned fixed-width value column is exactly the
    // case proportional digits sit ragged in.
    //
    // Widened from 64. At 64 a grouped money value with decimals — "102.20 THB" —
    // wrapped onto a second line, so rows carrying decimals rendered taller than
    // their neighbours and the column stopped scanning as a column. 64 was enough
    // while every caller passed small integers; the money series is the first one
    // that does not.
    value: {
      ...numericType.caption,
      color: t.colors.ink,
      textAlign: "right",
      width: 104,
    },
    empty: { ...typeScale.body, color: t.colors.inkMuted },
  });
}
