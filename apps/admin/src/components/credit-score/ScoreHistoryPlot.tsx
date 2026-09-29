"use client";

import { formatMonthYear } from "@/lib/dateFormat";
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
  data: { date: string; score: number }[];
};

/**
 * The recharts body of the credit-score history chart. Kept in its own module
 * so recharts loads with `next/dynamic` only when a history renders.
 */
export default function ScoreHistoryPlot({ data }: Props) {
  return (
    <ResponsiveContainer width="100%" height="100%">
      <LineChart data={data} margin={{ top: 5, right: 24, bottom: 0, left: 0 }}>
        <CartesianGrid
          strokeDasharray="3 3"
          className="stroke-gray-200 dark:stroke-gray-700"
        />
        <XAxis
          dataKey="date"
          tick={{ fontSize: 10 }}
          interval={0}
          tickFormatter={(d) => formatMonthYear(d)}
        />
        <YAxis tick={{ fontSize: 10 }} />
        <Tooltip
          labelFormatter={(d) =>
            formatMonthYear(
              typeof d === "string" ||
                typeof d === "number" ||
                d instanceof Date
                ? d
                : undefined,
            )
          }
        />
        <Line
          type="monotone"
          dataKey="score"
          stroke="#7c3aed"
          strokeWidth={2}
          dot={false}
        />
      </LineChart>
    </ResponsiveContainer>
  );
}
