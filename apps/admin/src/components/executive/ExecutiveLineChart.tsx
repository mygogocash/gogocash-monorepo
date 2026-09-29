"use client";

import type { TrendPoint } from "@/data/executive/types";
import { useChartLayoutReady } from "@/hooks/useChartLayoutReady";
import dynamic from "next/dynamic";
import React from "react";

type Props = {
  data: TrendPoint[];
  title: string;
  /** second series uses value2 on each point */
  dual?: boolean;
  valueLabel?: string;
  value2Label?: string;
  formatY?: (n: number) => string;
};

function ChartPlaceholder() {
  return (
    <div
      className="flex h-full w-full items-center justify-center rounded-lg bg-gray-50 text-xs text-gray-400 dark:bg-gray-800/80 dark:text-gray-500"
      aria-hidden
    >
      Loading chart…
    </div>
  );
}

// recharts loads client-side, on demand, into the sized box below.
const ExecutiveLineChartPlot = dynamic(
  () => import("./ExecutiveLineChartPlot"),
  {
    ssr: false,
    loading: () => <ChartPlaceholder />,
  },
);

export function ExecutiveLineChart({
  data,
  title,
  dual,
  valueLabel = "Value",
  value2Label = "Series B",
  formatY = (n) =>
    n >= 1_000_000
      ? `${(n / 1_000_000).toFixed(1)}M`
      : `${(n / 1000).toFixed(0)}k`,
}: Props) {
  const chartReady = useChartLayoutReady();

  return (
    <div className="rounded-xl border border-gray-200/90 bg-white p-4 shadow-sm dark:border-gray-800 dark:bg-gray-900/60">
      <h3 className="text-sm font-semibold text-gray-900 dark:text-white">
        {title}
      </h3>
      <div className="mt-4 h-56 w-full min-w-[200px]">
        {!chartReady ? (
          <ChartPlaceholder />
        ) : (
          <ExecutiveLineChartPlot
            data={data}
            dual={dual}
            valueLabel={valueLabel}
            value2Label={value2Label}
            formatY={formatY}
          />
        )}
      </div>
    </div>
  );
}
