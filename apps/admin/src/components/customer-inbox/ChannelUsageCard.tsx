"use client";

/**
 * Channel cost card at the top of the Customer inbox (plan §11, slice S7).
 *
 * Reads `GET /admin/channel-usage`: LINE vs in-app volume per Asia/Bangkok
 * month and the API's estimated LINE cost. Product truth rules:
 *
 * - Every number comes from the server. The card adds counts and derives one
 *   ratio (in-app share), and never fills a missing value with 0.
 * - LINE's own count exists only when a daily quota snapshot ran that month.
 *   Without one the card says "Not connected" rather than showing 0 or a guess.
 *   A snapshot with no target limit reads "No monthly limit set", because LINE
 *   is connected and simply has no limit.
 * - The cost is an estimate, never a bill. `basis: "overage_est"` means the plan
 *   fee is unknown, so the amount is labelled "overage estimate" and never
 *   presented as the monthly cost. A null amount shows no THB at all, only the
 *   missing inputs.
 */

import { useEffect, useMemo, useState, type ReactNode } from "react";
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

import Badge from "@/components/ui/badge/Badge";
import { ControlButton } from "@/components/ui/control/Control";
import { surface } from "@/components/ui/control/controlTokens";
import { useTheme } from "@/context/ThemeContext";
import { useChartLayoutReady } from "@/hooks/useChartLayoutReady";
import {
  fetchChannelUsage,
  type ChannelUsageMonth,
  type ChannelUsageReport,
} from "@/lib/channelUsageApi";
import { formatMoney } from "@/lib/currencyFormat";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";

type LoadState =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; report: ChannelUsageReport };

const COUNT = new Intl.NumberFormat("en-US");
const MONTH_LONG = new Intl.DateTimeFormat("en-US", {
  month: "long",
  year: "numeric",
  timeZone: "UTC",
});
const MONTH_SHORT = new Intl.DateTimeFormat("en-US", {
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});
const BANGKOK_TIME = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Bangkok",
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

/** What each `est_line_cost.missing` code needs, for the operator. */
const MISSING_INPUT_COPY: Record<string, string> = {
  overage_price: "overage price per message (LINE_EXTRA_MESSAGE_PRICE_SATANG)",
  plan_fee: "monthly plan fee (LINE_PLAN_FEE_SATANG)",
  quota_consumed: "LINE quota snapshot for this month",
  free_quota:
    "free message quota (LINE_PLAN_FREE_QUOTA, or a target limit set in LINE)",
};

/**
 * Categorical slots 1 and 2 of the dataviz reference palette, stepped per mode
 * and validated as a pair against the admin card surfaces (#ffffff light,
 * gray-900 + white/3% dark): all six checks pass in both modes.
 */
const SERIES_COLORS = {
  light: { line: "#2a78d6", inApp: "#eb6834" },
  dark: { line: "#3987e5", inApp: "#d95926" },
} as const;

const SERIES_LABELS = {
  line: "LINE billable",
  inApp: "In-app sent",
} as const;

function formatCount(value: number): string {
  return COUNT.format(value);
}

function monthDate(key: string): Date {
  const [year, month] = key.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, 1));
}

function formatBangkokTime(iso: string): string {
  const parts = Object.fromEntries(
    BANGKOK_TIME.formatToParts(new Date(iso)).map((part) => [
      part.type,
      part.value,
    ]),
  );
  return `${parts.day}/${parts.month}/${parts.year} ${parts.hour}:${parts.minute} ICT`;
}

function formatThb(satang: number): string {
  return formatMoney(satang / 100, "THB", { decimals: 2 });
}

function plural(value: number, one: string, many: string): string {
  return `${formatCount(value)} ${value === 1 ? one : many}`;
}

/** In-app messages GoGoCash sent to members: support replies + update items. */
function inAppSent(row: ChannelUsageMonth): number {
  return (
    row.in_app.staff_replies +
    row.in_app.auto_replies +
    row.updates.items_delivered
  );
}

/** "1,234 / 5,000", "1,234", or null when LINE has not been read this month. */
function formatLineCount(line: ChannelUsageMonth["line"]): string | null {
  if (line.quota_consumed === null) return null;
  const consumed = formatCount(line.quota_consumed);
  return line.quota_limit === null
    ? consumed
    : `${consumed} / ${formatCount(line.quota_limit)}`;
}

/** Share rounded honestly: never "0%" for a non-zero part, never "100%" for less. */
function formatShare(part: number, whole: number): string {
  const percent = (part / whole) * 100;
  if (percent > 0 && percent < 1) return "<1%";
  if (percent > 99 && percent < 100) return ">99%";
  return `${Math.round(percent)}%`;
}

function describeMissing(missing: readonly string[]): string {
  return missing.map((code) => MISSING_INPUT_COPY[code] ?? code).join("; ");
}

function hasActivity(row: ChannelUsageMonth): boolean {
  return (
    row.line.quota_consumed !== null ||
    row.line.inbox_push_sent +
      row.line.reply_ack_sent +
      row.line.inbound +
      row.messenger.sent +
      row.messenger.inbound +
      row.in_app.member_messages +
      inAppSent(row) >
      0
  );
}

const LABEL = "text-head-sm font-medium text-gray-600 dark:text-gray-400";
const VALUE =
  "mt-1 text-head-lg font-semibold text-gray-900 tabular-nums dark:text-white";
const VALUE_MUTED =
  "mt-1 text-head-md font-semibold text-gray-600 dark:text-gray-400";
const HINT = "mt-1 text-head-sm-desc text-gray-600 dark:text-gray-400";

function Tile({
  label,
  value,
  muted = false,
  badge,
  hint,
}: {
  label: string;
  value: string;
  /** True when `value` is a state ("Not connected"), not a measurement. */
  muted?: boolean;
  badge?: ReactNode;
  hint: string;
}) {
  return (
    <div data-tile className={`${surface("inset")} p-3`}>
      <dt className={LABEL}>{label}</dt>
      <dd className="flex flex-wrap items-center gap-2">
        <span className={muted ? VALUE_MUTED : VALUE}>{value}</span>
        {badge}
      </dd>
      <dd className={HINT}>{hint}</dd>
    </div>
  );
}

function LineTile({ line }: { line: ChannelUsageMonth["line"] }) {
  const value = formatLineCount(line);
  if (value === null) {
    return (
      <Tile
        label="LINE billable messages"
        value="Not connected"
        muted
        hint="No LINE quota snapshot this month, so LINE's own count is unknown."
      />
    );
  }
  const asOf = line.snapshot_at
    ? ` As of ${formatBangkokTime(line.snapshot_at)}.`
    : "";
  return (
    <Tile
      label="LINE billable messages"
      value={value}
      hint={
        line.quota_limit === null
          ? `Counted by LINE. No monthly limit set in LINE.${asOf}`
          : `Counted by LINE, against the monthly limit.${asOf}`
      }
    />
  );
}

function CostTile({
  estimate,
}: {
  estimate: ChannelUsageMonth["est_line_cost"];
}) {
  if (estimate.amount_satang === null) {
    return (
      <Tile
        label="Est. LINE cost"
        value="No estimate"
        muted
        hint={
          estimate.missing.length > 0
            ? `Missing: ${describeMissing(estimate.missing)}.`
            : "The API returned no estimate for this month."
        }
      />
    );
  }
  if (estimate.basis === "overage_est") {
    return (
      <Tile
        label="Est. LINE cost"
        value={formatThb(estimate.amount_satang)}
        badge={
          <Badge size="sm" color="warning">
            overage estimate
          </Badge>
        }
        hint="The monthly plan fee is not set (LINE_PLAN_FEE_SATANG), so this is the overage part only, not the monthly cost. Not a bill."
      />
    );
  }
  return (
    <Tile
      label="Est. LINE cost"
      value={formatThb(estimate.amount_satang)}
      badge={
        <Badge size="sm" color="light">
          est
        </Badge>
      }
      hint="From LINE's count, the free quota, the overage price and the plan fee. Not a bill."
    />
  );
}

function ShareTile({ row }: { row: ChannelUsageMonth }) {
  const inApp = inAppSent(row);
  const line = row.line.quota_consumed;
  if (line === null) {
    return (
      <Tile
        label="In-app share"
        value="Unavailable"
        muted
        hint="Needs the LINE quota snapshot to compare with LINE's count."
      />
    );
  }
  if (inApp + line === 0) {
    return (
      <Tile
        label="In-app share"
        value="Unavailable"
        muted
        hint="No messages sent to members this month yet."
      />
    );
  }
  return (
    <Tile
      label="In-app share"
      value={formatShare(inApp, inApp + line)}
      hint="In-app support replies and updates, out of those plus LINE billable messages."
    />
  );
}

type TrendPoint = { month: string; line: number | null; inApp: number };

function ChannelUsageTrend({
  points,
  isDark,
}: {
  points: TrendPoint[];
  isDark: boolean;
}) {
  const chartReady = useChartLayoutReady();
  const colors = isDark ? SERIES_COLORS.dark : SERIES_COLORS.light;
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
    <div className="h-56 w-full min-w-0">
      {!chartReady ? (
        <div
          className="text-head-sm-desc flex h-full w-full items-center justify-center rounded-lg bg-gray-50 text-gray-400 dark:bg-white/[0.02] dark:text-gray-600"
          aria-hidden
        >
          Loading chart…
        </div>
      ) : (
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
                      <span>{SERIES_LABELS.line}</span>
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
                      <span>{SERIES_LABELS.inApp}</span>
                    </p>
                  </div>
                );
              }}
            />
            <Bar
              dataKey="line"
              name={SERIES_LABELS.line}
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
              name={SERIES_LABELS.inApp}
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
      )}
    </div>
  );
}

function UsageTable({ months }: { months: ChannelUsageMonth[] }) {
  const th =
    "px-3 py-2 text-left text-head-sm font-medium whitespace-nowrap text-gray-600 dark:text-gray-400";
  const td =
    "px-3 py-2 text-head-md-desc whitespace-nowrap text-gray-800 tabular-nums dark:text-gray-300";
  return (
    <div className="min-w-0 overflow-x-auto">
      <table className="w-full min-w-[40rem] border-collapse">
        <caption className="sr-only">
          LINE and in-app messages by month (Asia/Bangkok), oldest first
        </caption>
        <thead>
          <tr className="border-b border-gray-200 dark:border-gray-800">
            <th scope="col" className={th}>
              Month
            </th>
            <th scope="col" className={th}>
              LINE billable
            </th>
            <th scope="col" className={th}>
              Inbox pushes
            </th>
            <th scope="col" className={th}>
              Reply-acks
            </th>
            <th scope="col" className={th}>
              In-app support
            </th>
            <th scope="col" className={th}>
              Updates delivered
            </th>
            <th scope="col" className={th}>
              Est. LINE cost
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-gray-100 dark:divide-gray-800">
          {months.map((row) => {
            const lineCount = formatLineCount(row.line);
            const estimate = row.est_line_cost;
            return (
              <tr key={row.month}>
                <th scope="row" className={th}>
                  {MONTH_SHORT.format(monthDate(row.month))}
                </th>
                <td className={td}>{lineCount ?? "Not connected"}</td>
                <td className={td}>{formatCount(row.line.inbox_push_sent)}</td>
                <td className={td}>{formatCount(row.line.reply_ack_sent)}</td>
                <td className={td}>
                  {formatCount(
                    row.in_app.staff_replies + row.in_app.auto_replies,
                  )}
                </td>
                <td className={td}>
                  {formatCount(row.updates.items_delivered)}
                </td>
                <td className={td}>
                  {estimate.amount_satang === null
                    ? "No estimate"
                    : `${formatThb(estimate.amount_satang)} ${
                        estimate.basis === "overage_est"
                          ? "overage estimate"
                          : "est"
                      }`}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function ReadyBody({
  report,
  isDark,
}: {
  report: ChannelUsageReport;
  isDark: boolean;
}) {
  const oldestFirst = useMemo(
    () => [...report.months].reverse(),
    [report.months],
  );
  const points = useMemo<TrendPoint[]>(
    () =>
      oldestFirst.map((row) => ({
        month: MONTH_SHORT.format(monthDate(row.month)),
        line: row.line.quota_consumed,
        inApp: inAppSent(row),
      })),
    [oldestFirst],
  );

  const current = report.months[0];
  if (!current) {
    return (
      <p className="text-head-md-desc mt-4 text-gray-600 dark:text-gray-400">
        No channel usage recorded yet. Counts appear here once LINE, Messenger
        or in-app messages are sent.
      </p>
    );
  }

  const anyActivity = report.months.some(hasActivity);
  const colors = isDark ? SERIES_COLORS.dark : SERIES_COLORS.light;

  return (
    <>
      <p className="text-head-sm-desc mt-1 text-gray-600 dark:text-gray-400">
        This month: {MONTH_LONG.format(monthDate(current.month))}
      </p>

      {current.line.quota_consumed === null ? (
        <div
          role="note"
          aria-label="LINE quota not connected"
          className={`${surface("inset")} mt-4 p-3`}
        >
          <p className="text-head-sm font-medium text-amber-700 dark:text-amber-600">
            LINE quota not connected
          </p>
          <p className={HINT}>
            LINE&apos;s own message count and the cost estimate need the daily
            LINE quota snapshot (CHANNEL_USAGE_SNAPSHOT_ENABLED=1 with
            CRON_ENABLED). Inbox pushes, reply-acks and in-app counts below come
            from our own records.
          </p>
        </div>
      ) : null}

      <dl className="mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <LineTile line={current.line} />
        <Tile
          label="Inbox pushes (paid)"
          value={formatCount(current.line.inbox_push_sent)}
          hint="Staff replies sent to LINE through the paid Push API."
        />
        <Tile
          label="LINE reply-acks"
          value={formatCount(current.line.reply_ack_sent)}
          hint="Sent with LINE's reply token instead of a paid push."
        />
        <CostTile estimate={current.est_line_cost} />
        <Tile
          label="In-app support messages"
          value={formatCount(
            current.in_app.staff_replies + current.in_app.auto_replies,
          )}
          hint={`${plural(current.in_app.staff_replies, "staff reply", "staff replies")} · ${plural(current.in_app.auto_replies, "auto-reply", "auto-replies")} · ${formatCount(current.in_app.member_messages)} from members`}
        />
        <Tile
          label="In-app updates delivered"
          value={formatCount(current.updates.items_delivered)}
          hint={`${plural(current.updates.campaigns_sent, "campaign", "campaigns")} · ${plural(current.updates.push_sent, "push nudge", "push nudges")}`}
        />
        <ShareTile row={current} />
      </dl>

      <figure
        aria-labelledby="channel-usage-trend-title"
        className="mt-6 min-w-0"
      >
        <figcaption className="flex flex-wrap items-center justify-between gap-2">
          <span
            id="channel-usage-trend-title"
            className="text-head-sm font-medium text-gray-800 dark:text-gray-300"
          >
            LINE vs in-app messages by month
          </span>
          <ul
            aria-label="Legend"
            className="text-head-sm-desc flex flex-wrap gap-4 text-gray-600 dark:text-gray-400"
          >
            <li className="flex items-center gap-1.5">
              <span
                aria-hidden
                className="inline-block h-2.5 w-2.5 rounded-sm"
                style={{ backgroundColor: colors.line }}
              />
              {SERIES_LABELS.line} (LINE&apos;s count)
            </li>
            <li className="flex items-center gap-1.5">
              <span
                aria-hidden
                className="inline-block h-2.5 w-2.5 rounded-sm"
                style={{ backgroundColor: colors.inApp }}
              />
              {SERIES_LABELS.inApp} (support replies + updates)
            </li>
          </ul>
        </figcaption>
        <div className="mt-3">
          {anyActivity ? (
            <ChannelUsageTrend points={points} isDark={isDark} />
          ) : (
            <p className="text-head-md-desc text-gray-600 dark:text-gray-400">
              No messages recorded in these months yet.
            </p>
          )}
        </div>
        <p className={HINT}>
          LINE counts are as of each month&apos;s latest daily snapshot. Months
          without a snapshot have no LINE bar; they are missing, not zero.
        </p>
      </figure>

      <div className="mt-4">
        <UsageTable months={oldestFirst} />
      </div>
    </>
  );
}

export default function ChannelUsageCard() {
  const { theme } = useTheme();
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<LoadState>({ status: "loading" });

  // Same async-IIFE-with-cancel-flag shape as CustomerInboxPanel: setState
  // only runs after the await, never synchronously inside the effect.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const report = await fetchChannelUsage();
        if (!cancelled) setState({ status: "ready", report });
      } catch (err: unknown) {
        if (!cancelled) {
          setState({ status: "error", message: getApiErrorMessage(err) });
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [attempt]);

  function retry() {
    setState({ status: "loading" });
    setAttempt((value) => value + 1);
  }

  return (
    <section
      aria-labelledby="channel-usage-title"
      aria-busy={state.status === "loading"}
      className={`${surface("card")} p-4 sm:p-5`}
    >
      <h2
        id="channel-usage-title"
        className="text-head-md font-semibold text-gray-900 dark:text-white"
      >
        Channel cost
      </h2>
      <p className="text-head-md-desc mt-1 text-gray-600 dark:text-gray-400">
        Messages per Asia/Bangkok month. LINE counts pushes and broadcasts
        toward the plan; in-app messages have no per-message fee.
      </p>

      {state.status === "loading" ? (
        <div className="mt-4" role="status">
          <p className="text-head-md-desc text-gray-600 dark:text-gray-400">
            Loading channel usage…
          </p>
          <div
            aria-hidden
            className="mt-3 grid animate-pulse gap-3 sm:grid-cols-2 xl:grid-cols-4"
          >
            {[0, 1, 2, 3].map((key) => (
              <div
                key={key}
                className="h-20 rounded-xl bg-gray-100 dark:bg-white/[0.02]"
              />
            ))}
          </div>
        </div>
      ) : null}

      {state.status === "error" ? (
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <p
            className="text-head-md-desc text-red-600 dark:text-red-300"
            role="alert"
          >
            Couldn&apos;t load channel usage. {state.message}
          </p>
          <ControlButton role="secondary" size="S" onClick={retry}>
            Retry
          </ControlButton>
        </div>
      ) : null}

      {state.status === "ready" ? (
        <ReadyBody report={state.report} isDark={theme === "dark"} />
      ) : null}
    </section>
  );
}
