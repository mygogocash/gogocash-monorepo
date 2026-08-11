import { StyleSheet, Text, View } from "react-native";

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

export type BarDatum = { label: string; value: number };

export type BarChartProps = {
  data: readonly BarDatum[];
  /** Rendered above the plot for screen readers and sighted users alike. */
  title?: string;
  /** Formats a value for its row label. Defaults to a plain number. */
  format?: (value: number) => string;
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
export function barWidths(data: readonly BarDatum[]): number[] {
  const safe = data.map((d) =>
    Number.isFinite(d.value) && d.value > 0 ? d.value : 0,
  );
  const max = Math.max(...safe, 0);
  if (max === 0) return safe.map(() => 0);
  return safe.map((v) => Math.round((v / max) * 100));
}

export function BarChart({ data, title, format }: BarChartProps) {
  const styles = useThemedStyles(createBarChartStyles);
  const widths = barWidths(data);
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
      {data.map((datum, i) => (
        <View key={datum.label} style={styles.row}>
          <Text style={styles.label}>{datum.label}</Text>
          <View style={styles.track}>
            <View
              accessibilityLabel={`${datum.label}: ${render(datum.value)}`}
              style={[styles.bar, { width: `${widths[i]}%` }]}
            />
          </View>
          <Text style={styles.value}>{render(datum.value)}</Text>
        </View>
      ))}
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
    value: {
      ...numericType.caption,
      color: t.colors.ink,
      textAlign: "right",
      width: 64,
    },
    empty: { ...typeScale.body, color: t.colors.inkMuted },
  });
}
