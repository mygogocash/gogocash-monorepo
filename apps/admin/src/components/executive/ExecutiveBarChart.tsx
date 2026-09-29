"use client";

import { useChartLayoutReady } from "@/hooks/useChartLayoutReady";
import dynamic from "next/dynamic";
import React from "react";

type Row = Record<string, string | number>;

type Props = {
  data: Row[];
  dataKey: string;
  xKey: string;
  title: string;
  formatY?: (n: number) => string;
  color?: string;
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
const ExecutiveBarChartPlot = dynamic(() => import("./ExecutiveBarChartPlot"), {
  ssr: false,
  loading: () => <ChartPlaceholder />,
});

export function ExecutiveBarChart({
  data,
  dataKey,
  xKey,
  title,
  formatY = (n) => `${(n / 1000).toFixed(0)}k`,
  color = "#465fff",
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
          <ExecutiveBarChartPlot
            data={data}
            dataKey={dataKey}
            xKey={xKey}
            formatY={formatY}
            color={color}
          />
        )}
      </div>
    </div>
  );
}
