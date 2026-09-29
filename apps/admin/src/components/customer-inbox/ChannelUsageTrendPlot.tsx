"use client";

import {
  Bar,
  BarChart,
  CartesianGrid,
  LabelList,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

export type TrendPoint = { month: string; line: number | null; inApp: number };

type SeriesPair = { line: string; inApp: string };

/**
 * The recharts body of the channel-usage trend. Kept in its own module so
 * recharts loads with `next/dynamic` only when the card has data to chart.
 */
export default function ChannelUsageTrendPlot({
  points,
  isDark,
  colors,
  labels,
  formatCount,
}: {
  points: TrendPoint[];
  isDark: boolean;
  colors: SeriesPair;
  labels: SeriesPair;
  formatCount: (value: number) => string;
}) {
  const ink = isDark
    ? {
        grid: "#1d2939",
        axis: "#98a2b3",
        text: "#d0d5dd",
        tooltipBg: "#101828",
        tooltipBorder: "#344054",
        cursor: "rgba(255,255,255,0.04)",
      }
    : {
        grid: "#f2f4f7",
        axis: "#667085",
        text: "#475467",
        tooltipBg: "#ffffff",
        tooltipBorder: "#e4e7ec",
        cursor: "rgba(16,24,40,0.04)",
      };
  const lastIndex = points.length - 1;
  const directLabel = (
    entry: { value: unknown },
    index: number,
  ): string | undefined =>
    index === lastIndex && typeof entry.value === "number"
      ? formatCount(entry.value)
      : undefined;

  return (
    <ResponsiveContainer width="100%" height="100%" debounce={50}>
      <BarChart
        data={points}
        margin={{ top: 20, right: 8, left: 0, bottom: 0 }}
        barGap={2}
        barCategoryGap="30%"
      >
        <CartesianGrid vertical={false} stroke={ink.grid} />
        <XAxis
          dataKey="month"
          tick={{ fontSize: 11, fill: ink.axis }}
          stroke={ink.grid}
          tickLine={false}
        />
        <YAxis
          allowDecimals={false}
          tickFormatter={(value: number) => formatCount(value)}
          tick={{ fontSize: 11, fill: ink.axis }}
          width={52}
          axisLine={false}
          tickLine={false}
        />
        <Tooltip
          cursor={{ fill: ink.cursor }}
          content={({ active, label }) => {
            const point = active
              ? points.find((row) => row.month === label)
              : undefined;
            if (!point) return null;
            return (
              <div
                className="text-head-sm-desc rounded-lg border px-3 py-2 shadow-sm"
                style={{
                  backgroundColor: ink.tooltipBg,
                  borderColor: ink.tooltipBorder,
                  color: ink.text,
                }}
              >
                <p className="font-semibold">{point.month}</p>
                <p className="mt-1 flex items-center gap-2">
                  <span
                    aria-hidden
                    className="inline-block h-0.5 w-3"
                    style={{ backgroundColor: colors.line }}
                  />
                  <strong className="tabular-nums">
                    {point.line === null
                      ? "Not connected"
                      : formatCount(point.line)}
                  </strong>
                  <span>{labels.line}</span>
                </p>
                <p className="mt-0.5 flex items-center gap-2">
                  <span
                    aria-hidden
                    className="inline-block h-0.5 w-3"
                    style={{ backgroundColor: colors.inApp }}
                  />
                  <strong className="tabular-nums">
                    {formatCount(point.inApp)}
                  </strong>
                  <span>{labels.inApp}</span>
                </p>
              </div>
            );
          }}
        />
        <Bar
          dataKey="line"
          name={labels.line}
          fill={colors.line}
          maxBarSize={24}
          radius={[4, 4, 0, 0]}
          isAnimationActive={false}
        >
          <LabelList
            position="top"
            fill={ink.text}
            fontSize={11}
            valueAccessor={directLabel}
          />
        </Bar>
        <Bar
          dataKey="inApp"
          name={labels.inApp}
          fill={colors.inApp}
          maxBarSize={24}
          radius={[4, 4, 0, 0]}
          isAnimationActive={false}
        >
          <LabelList
            position="top"
            fill={ink.text}
            fontSize={11}
            valueAccessor={directLabel}
          />
        </Bar>
      </BarChart>
    </ResponsiveContainer>
  );
}
