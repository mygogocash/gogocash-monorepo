"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";

import { usePermissions } from "@/hooks/usePermissions";
import {
  getUntaggedOrdersWeekly,
  type UntaggedOrdersReport,
  type UntaggedShopWeek,
} from "@/lib/api/untaggedOrdersApi";
import { formatDate } from "@/lib/dateFormat";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";

function trendLabel(row: UntaggedShopWeek): string {
  if (row.previousCount === 0) return "None the week before";
  const diff = row.count - row.previousCount;
  if (diff > 0) return `Up ${diff} on the week before`;
  if (diff < 0) return `Down ${-diff} on the week before`;
  return "Same as the week before";
}

/**
 * Admin → Conversion Management → Untagged orders (#3130 slice C).
 *
 * Read only. Orders the partner reported with no member tag, counted per shop
 * for each Bangkok ISO week, with the trend against the week before. Counts
 * and shop names only: no order number and no member id, by design. Orders
 * held for review stay on the Unclaimed list (#3108), which this page links to
 * rather than repeating.
 */
export default function UntaggedOrdersWeeklyPanel() {
  const { isHq } = usePermissions();
  const query = useQuery<UntaggedOrdersReport>({
    queryKey: ["conversion", "untagged-orders", "weekly"],
    queryFn: getUntaggedOrdersWeekly,
    enabled: isHq,
  });

  if (!isHq) {
    return (
      <p className="text-head-md-desc text-gray-600 dark:text-gray-400">
        Untagged orders are visible to head-office admins only.
      </p>
    );
  }

  const report = query.data ?? null;
  const loadError = query.error
    ? getApiErrorMessage(query.error, "Couldn't load untagged orders.")
    : null;

  return (
    <div className="space-y-4">
      <div className="text-head-md-desc rounded-xl border border-gray-200 p-4 dark:border-gray-800">
        <p className="text-gray-800 dark:text-gray-300">
          Orders the partner reported with no member tag, so no member was
          credited. Counted per shop for each week, Monday to Sunday, Bangkok
          time. A member recovers their own order with a missing-order claim,
          and a recovered order still counts here; orders held for review are on{" "}
          <Link
            href="/conversion/unclaimed"
            className="text-brand-500 dark:text-brand-400 underline"
          >
            Unclaimed orders
          </Link>
          .
        </p>
        {report ? (
          <p className="mt-2 text-gray-600 dark:text-gray-400">
            {report.threshold
              ? `Alert level: ${report.threshold} untagged orders per shop in one week.`
              : "Alert level: not reported."}{" "}
            Alert email: {report.alertEnabled ? "on" : "off"}.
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
          Loading untagged orders…
        </p>
      ) : null}

      {report ? (
        <div className="overflow-x-auto rounded-xl border border-gray-200 dark:border-gray-800">
          <table className="text-head-md-desc min-w-full text-left">
            <thead className="text-head-sm-desc bg-gray-50 text-gray-600 uppercase dark:bg-white/[0.02]">
              <tr>
                <th className="px-3 py-2">Shop</th>
                <th className="px-3 py-2">Partner</th>
                <th className="px-3 py-2">Untagged orders</th>
                <th className="px-3 py-2">Trend</th>
                <th className="px-3 py-2">Alert</th>
              </tr>
            </thead>
            {report.weeks.map((week) => {
              const rows = report.rows.filter((row) => row.week === week.week);
              const range = `${formatDate(week.startsOn)} – ${formatDate(week.endsOn)}${
                week.inProgress ? " (this week so far)" : ""
              }`;
              return (
                <tbody
                  key={week.week}
                  className="border-t border-gray-100 dark:border-gray-800"
                >
                  <tr className="bg-gray-50 dark:bg-white/[0.02]">
                    <th
                      scope="rowgroup"
                      colSpan={5}
                      className="text-head-sm px-3 py-2 text-gray-800 dark:text-gray-300"
                    >
                      <span>{range}</span>
                      <span className="ml-3 text-gray-600 dark:text-gray-400">
                        {`${week.total} untagged`}
                      </span>
                    </th>
                  </tr>
                  {rows.length === 0 ? (
                    <tr>
                      <td
                        colSpan={5}
                        className="px-3 py-2 text-gray-600 dark:text-gray-400"
                      >
                        No untagged orders.
                      </td>
                    </tr>
                  ) : (
                    rows.map((row) => (
                      <tr
                        key={`${week.week}:${row.network}:${row.offerId}`}
                        className="border-t border-gray-100 dark:border-gray-800"
                      >
                        <td className="px-3 py-2">{row.shop || "—"}</td>
                        <td className="px-3 py-2">{row.network || "—"}</td>
                        <td className="px-3 py-2">{row.count}</td>
                        <td className="px-3 py-2">{trendLabel(row)}</td>
                        <td className="px-3 py-2">
                          {report.threshold && row.count >= report.threshold ? (
                            <span className="text-amber-700 dark:text-amber-600">
                              At or over the alert level
                            </span>
                          ) : (
                            "—"
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              );
            })}
          </table>
        </div>
      ) : null}
    </div>
  );
}
