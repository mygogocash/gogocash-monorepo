"use client";

import type { TrendPoint } from "@/data/executive/types";
import { useTheme } from "@/context/ThemeContext";
import React, { useMemo } from "react";
import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

type Props = {
  data: TrendPoint[];
  dual?: boolean;
  valueLabel: string;
  value2Label: string;
  formatY: (n: number) => string;
};

/**
 * The recharts body of ExecutiveLineChart. Kept in its own module so recharts
 * loads with `next/dynamic` only when a chart renders.
 */
export default function ExecutiveLineChartPlot({
  data,
  dual,
  valueLabel,
  value2Label,
  formatY,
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
      <LineChart data={data} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
        <CartesianGrid strokeDasharray="3 3" stroke={chartPalette.grid} />
        <XAxis
          dataKey="label"
          tick={{ fontSize: 11, fill: chartPalette.axis }}
          stroke={chartPalette.axis}
        />
        <YAxis
          tickFormatter={formatY}
          tick={{ fontSize: 11, fill: chartPalette.axis }}
          width={48}
          stroke={chartPalette.axis}
        />
        <Tooltip
          formatter={(value, name) => [
            safeFormat(value),
            typeof name === "string" && name ? name : valueLabel,
          ]}
          contentStyle={{
            borderRadius: 8,
            border: `1px solid ${chartPalette.tooltipBorder}`,
            fontSize: 12,
            backgroundColor: chartPalette.tooltipBg,
            color: chartPalette.tooltipColor,
          }}
          labelStyle={{ color: chartPalette.tooltipColor }}
        />
        <Line
          type="monotone"
          dataKey="value"
          name={valueLabel}
          stroke="#465fff"
          strokeWidth={2}
          dot={false}
        />
        {dual ? (
          <Line
            type="monotone"
            dataKey="value2"
            name={value2Label}
            stroke="#10b981"
            strokeWidth={2}
            dot={false}
          />
        ) : null}
      </LineChart>
    </ResponsiveContainer>
  );
}
