"use client";

import { useTheme } from "@/context/ThemeContext";
import React, { useMemo } from "react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

type Row = Record<string, string | number>;

type Props = {
  data: Row[];
  dataKey: string;
  xKey: string;
  formatY: (n: number) => string;
  color: string;
};

/**
 * The recharts body of ExecutiveBarChart. Kept in its own module so recharts
 * loads with `next/dynamic` only when a chart renders.
 */
export default function ExecutiveBarChartPlot({
  data,
  dataKey,
  xKey,
  formatY,
  color,
}: Props) {
  const { theme: appTheme } = useTheme();
  const isDark = appTheme === "dark";

  const chartPalette = useMemo(() => {
    if (isDark) {
      return {
        grid: "#374151",
        axis: "#9ca3af",
        tooltipBg: "#1d2939",
        tooltipBorder: "#374151",
        tooltipColor: "#f3f4f6",
      };
    }
    return {
      grid: "#e5e7eb",
      axis: "#9ca3af",
      tooltipBg: "#ffffff",
      tooltipBorder: "#e5e7eb",
      tooltipColor: "#111827",
    };
  }, [isDark]);

  const safeFormat = (raw: unknown) => {
    const n = typeof raw === "number" ? raw : Number(raw);
    return Number.isFinite(n) ? formatY(n) : "—";
  };

  return (
    <ResponsiveContainer width="100%" height="100%" debounce={50}>
      <BarChart data={data} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
        <CartesianGrid strokeDasharray="3 3" stroke={chartPalette.grid} />
        <XAxis
          dataKey={xKey}
          tick={{ fontSize: 10, fill: chartPalette.axis }}
          interval={0}
          angle={-12}
          textAnchor="end"
          height={48}
          stroke={chartPalette.axis}
        />
        <YAxis
          tickFormatter={formatY}
          tick={{ fontSize: 11, fill: chartPalette.axis }}
          width={44}
          stroke={chartPalette.axis}
        />
        <Tooltip
          formatter={(v) => [safeFormat(v), dataKey]}
          contentStyle={{
            borderRadius: 8,
            fontSize: 12,
            backgroundColor: chartPalette.tooltipBg,
            border: `1px solid ${chartPalette.tooltipBorder}`,
            color: chartPalette.tooltipColor,
          }}
          labelStyle={{ color: chartPalette.tooltipColor }}
        />
        <Bar dataKey={dataKey} fill={color} radius={[4, 4, 0, 0]} />
      </BarChart>
    </ResponsiveContainer>
  );
}
