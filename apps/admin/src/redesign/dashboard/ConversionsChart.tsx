import {
  CHART_H,
  CHART_W,
  buildLineChart,
  chartSummary,
  formatCount,
  type DailyPoint,
} from "./dashboardModel";

const TICK_SHIFT = {
  start: "",
  middle: "-translate-x-1/2",
  end: "-translate-x-full",
} as const;

/**
 * "Conversions per day" (board 1A): a line over a soft area, three dashed
 * steps and a dot on the last day. The picture is decorative; the summary is
 * its accessible name.
 */
export default function ConversionsChart({
  points,
  average,
}: {
  points: readonly DailyPoint[];
  average: number;
}) {
  const total = points.reduce((sum, p) => sum + p.count, 0);
  const chart = buildLineChart([...points]);
  const yLabels = [...chart.yTicks].reverse();

  return (
    <section
      aria-labelledby="dashboard-chart-title"
      className="rounded-ggc-2xl border-ggc-line bg-ggc-surface flex flex-col gap-4 border px-6 py-5"
    >
      <div className="flex min-w-0 flex-col gap-0.5">
        <h2
          id="dashboard-chart-title"
          className="text-ggc-card-title text-ggc-ink m-0 font-bold"
        >
          Conversions per day
        </h2>
        <p className="text-ggc-body text-ggc-ink-muted m-0 tabular-nums">
          {total > 0
            ? `${formatCount(average)} a day on average.`
            : "No conversions in this range."}
        </p>
      </div>
      {total > 0 ? (
        <div
          role="img"
          aria-label={chartSummary([...points])}
          className="grid grid-cols-[32px_minmax(0,1fr)] gap-x-2"
        >
          <div
            aria-hidden="true"
            className="text-ggc-caption text-ggc-ink-faint relative h-50 tabular-nums"
          >
            {yLabels.map((tick, index) => (
              <span
                key={tick}
                className="absolute right-0 -translate-y-1/2"
                style={{ top: `${(index / (yLabels.length - 1)) * 100}%` }}
              >
                {formatCount(tick)}
              </span>
            ))}
          </div>
          <div className="relative h-50">
            {[0, 1, 2].map((step) => (
              <span
                key={step}
                aria-hidden="true"
                className="border-ggc-line absolute inset-x-0 border-t border-dashed"
                style={{ top: `${(step / 3) * 100}%` }}
              />
            ))}
            <span
              aria-hidden="true"
              className="border-ggc-line-strong absolute inset-x-0 bottom-0 border-t"
            />
            <svg
              viewBox={`0 0 ${CHART_W} ${CHART_H}`}
              preserveAspectRatio="none"
              aria-hidden="true"
              className="absolute inset-0 h-full w-full overflow-visible"
            >
              <path
                d={chart.area}
                className="fill-ggc-accent-soft"
                fillOpacity={0.8}
              />
              <polyline
                points={chart.line}
                fill="none"
                className="stroke-ggc-accent"
                strokeWidth={2}
                strokeLinejoin="round"
                strokeLinecap="round"
                vectorEffect="non-scaling-stroke"
              />
            </svg>
            {chart.last ? (
              <span
                aria-hidden="true"
                title={chart.last.label}
                className="rounded-ggc-pill bg-ggc-accent-strong ring-ggc-surface absolute -mt-1.25 -ml-1.25 h-2.5 w-2.5 ring-2"
                style={{ left: chart.last.left, top: chart.last.top }}
              />
            ) : null}
          </div>
          <span />
          <div
            aria-hidden="true"
            className="text-ggc-caption text-ggc-ink-faint relative h-6 tabular-nums"
          >
            {chart.xTicks.map((tick) => (
              <span
                key={tick.left}
                className={`absolute top-2 whitespace-nowrap ${TICK_SHIFT[tick.align]}`}
                style={{ left: tick.left }}
              >
                {tick.label}
              </span>
            ))}
          </div>
        </div>
      ) : null}
    </section>
  );
}
