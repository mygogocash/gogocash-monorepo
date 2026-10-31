"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { usePermissions } from "@/hooks/usePermissions";
import {
  getShopOrdersWatchRuns,
  type ShopOrdersWatchOutcome,
  type ShopOrdersWatchReport,
  type ShopOrdersWatchRunDetail,
  type ShopOrdersWatchTapReadReason,
  type ShopOrdersWatchVerdict,
} from "@/lib/api/shopOrdersWatchApi";
import { formatDate, formatDateTime } from "@/lib/dateFormat";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";

const VERDICT_LABEL: Readonly<Record<ShopOrdersWatchVerdict, string>> = {
  flagged: "Flagged",
  near_miss: "Near miss",
  ok: "OK",
};

function shopsWord(count: number): string {
  return count === 1 ? "1 shop" : `${count} shops`;
}

/** What a run did, in one sentence. The table row and the run's detail use the same words. */
function outcomeText(run: {
  status: ShopOrdersWatchOutcome;
  flagged: number;
  tapReadReason: ShopOrdersWatchTapReadReason | null;
}): string {
  switch (run.status) {
    case "sent":
      return `Emailed: ${shopsWord(run.flagged)} flagged.`;
    case "dry_run":
      return `Dry run: ${shopsWord(run.flagged)} would have been emailed. Nothing was sent.`;
    case "skipped":
      return "Not emailed: today's email was already sent, or no recipient is set.";
    case "noop":
      return "No shop fell far enough to flag.";
    case "nothing_judged":
      return "No shop had enough taps and orders to judge. Check that taps are still recorded.";
    case "not_enough_history":
      return "Tap records do not reach back 23 days yet.";
    case "taps_unreadable":
      if (run.tapReadReason === "missing_index") {
        return "Tap records could not be read: the tap index is missing (run migrate:tracking-tap-indexes).";
      }
      if (run.tapReadReason === "timeout") {
        return "Tap records could not be read: the read ran out of time.";
      }
      return "Tap records could not be read.";
    case "failed":
      return "The run failed. The worker log has the reason.";
  }
}

function RunDetail({ run }: { run: ShopOrdersWatchRunDetail }) {
  const left = run.shopsLeftOut;
  return (
    <div className="space-y-4">
      <div className="text-head-md-desc rounded-xl border border-gray-200 p-4 dark:border-gray-800">
        <p className="text-gray-800 dark:text-gray-300">
          {`Run of ${formatDate(run.day)} at ${formatDateTime(run.ranAt, { seconds: false })}. Last 7 days: ${run.period}.`}
        </p>
        <p className="mt-2 text-gray-800 dark:text-gray-300">
          {outcomeText(run)}
        </p>
      </div>

      {run.shops.length > 0 ? (
        <div className="overflow-x-auto rounded-xl border border-gray-200 dark:border-gray-800">
          <table
            aria-label="Judged shops"
            className="text-head-md-desc min-w-full text-left"
          >
            <thead className="text-head-sm-desc bg-gray-50 text-gray-600 uppercase dark:bg-white/[0.02]">
              <tr>
                <th className="px-3 py-2">Shop</th>
                <th className="px-3 py-2">Partner</th>
                <th className="px-3 py-2">Verdict</th>
                <th className="px-3 py-2">Taps</th>
                <th className="px-3 py-2">Orders</th>
                <th className="px-3 py-2">Expected</th>
                <th className="px-3 py-2">Orders per tap</th>
                <th className="px-3 py-2">Drop</th>
                <th className="px-3 py-2">Score</th>
              </tr>
            </thead>
            <tbody>
              {run.shops.map((shop) => (
                <tr
                  key={`${shop.partner}:${shop.offerId}`}
                  className="border-t border-gray-100 dark:border-gray-800"
                >
                  <td className="px-3 py-2">{shop.shop}</td>
                  <td className="px-3 py-2">{shop.partner || "—"}</td>
                  <td className="px-3 py-2">
                    {shop.verdict === "flagged" ? (
                      <span className="text-amber-700 dark:text-amber-600">
                        {VERDICT_LABEL.flagged}
                      </span>
                    ) : (
                      VERDICT_LABEL[shop.verdict]
                    )}
                  </td>
                  <td className="px-3 py-2">{shop.recentTaps}</td>
                  <td className="px-3 py-2">{shop.recentOrders}</td>
                  <td className="px-3 py-2">{Math.round(shop.expected)}</td>
                  <td className="px-3 py-2">{`${shop.baselineRate} → ${shop.recentRate}`}</td>
                  <td className="px-3 py-2">{`${Math.round(shop.drop * 100)}%`}</td>
                  <td className="px-3 py-2">{shop.z.toFixed(2)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      {left > 0 ? (
        <p className="text-head-md-desc text-gray-600 dark:text-gray-400">
          {`${left} more judged shop${left === 1 ? " is" : "s are"} not shown.`}
        </p>
      ) : null}
    </div>
  );
}

/**
 * Admin → Conversion Management → Shop orders watch (#3133 F2).
 *
 * Read only. Each morning's run of the watch, saved: its outcome, its counts,
 * and the shops it judged with the orders per tap behind each verdict. Counts
 * and shop names only, by design. Head office only: the API refuses the rest,
 * and this page says so without asking.
 */
export default function ShopOrdersWatchPanel() {
  const { isHq } = usePermissions();
  const [day, setDay] = useState<string | null>(null);
  const query = useQuery<ShopOrdersWatchReport>({
    queryKey: ["conversion", "shop-orders-watch", day ?? "latest"],
    queryFn: () => getShopOrdersWatchRuns(day ?? undefined),
    enabled: isHq,
    placeholderData: keepPreviousData,
  });

  if (!isHq) {
    return (
      <p className="text-head-md-desc text-gray-600 dark:text-gray-400">
        The shop orders watch is for head-office admins only.
      </p>
    );
  }

  const report = query.data ?? null;
  const loadError = query.error
    ? getApiErrorMessage(query.error, "Couldn't load the shop orders watch.")
    : null;
  const run = report?.run ?? null;

  return (
    <div className="space-y-4">
      <div className="text-head-md-desc rounded-xl border border-gray-200 p-4 dark:border-gray-800">
        <p className="text-gray-800 dark:text-gray-300">
          Each morning at 07:30 Bangkok time the watch compares each shop&apos;s
          orders per Shop Now tap in the last 7 days, ending 2 days ago, with
          its own rate in the 14 days before, and flags large, unlikely falls.
          Near misses are listed for tuning.
        </p>
        {report && report.retentionDays > 0 ? (
          <p className="mt-2 text-gray-600 dark:text-gray-400">
            {`Runs are kept for ${report.retentionDays} days.`}
          </p>
        ) : null}
      </div>

      {loadError ? (
        <p className="text-head-md-desc text-red-600" role="alert">
          {loadError}{" "}
          <button
            type="button"
            className="underline"
            onClick={() => void query.refetch()}
          >
            Try again
          </button>
        </p>
      ) : null}
      {!report && !loadError ? (
        <p className="text-head-md-desc text-gray-600">
          Loading the shop orders watch…
        </p>
      ) : null}

      {report && report.runs.length > 0 ? (
        <div className="overflow-x-auto rounded-xl border border-gray-200 dark:border-gray-800">
          <table
            aria-label="Runs"
            className="text-head-md-desc min-w-full text-left"
          >
            <thead className="text-head-sm-desc bg-gray-50 text-gray-600 uppercase dark:bg-white/[0.02]">
              <tr>
                <th className="px-3 py-2">Day</th>
                <th className="px-3 py-2">Mode</th>
                <th className="px-3 py-2">Outcome</th>
                <th className="px-3 py-2">Judged</th>
                <th className="px-3 py-2">Flagged</th>
                <th className="px-3 py-2">Near misses</th>
              </tr>
            </thead>
            <tbody>
              {report.runs.map((item) => (
                <tr
                  key={item.day}
                  className="border-t border-gray-100 dark:border-gray-800"
                >
                  <td className="px-3 py-2">
                    <button
                      type="button"
                      className="underline"
                      aria-pressed={run?.day === item.day}
                      onClick={() => setDay(item.day)}
                    >
                      {formatDate(item.day)}
                    </button>
                  </td>
                  <td className="px-3 py-2">
                    {item.mode === "apply" ? "On (emails)" : "Dry run"}
                  </td>
                  <td className="px-3 py-2">{outcomeText(item)}</td>
                  <td className="px-3 py-2">{item.judged}</td>
                  <td className="px-3 py-2">{item.flagged}</td>
                  <td className="px-3 py-2">{item.nearMisses}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}

      {report && !run ? (
        <p className="text-head-md-desc text-gray-600 dark:text-gray-400">
          {day ? `No run on ${formatDate(day)}.` : "No run recorded yet."}
        </p>
      ) : null}
      {run ? <RunDetail run={run} /> : null}
    </div>
  );
}
