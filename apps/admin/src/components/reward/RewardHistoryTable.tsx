"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";

import NoData from "@/components/common/NoData";
import { ADMIN_TABLE_SCROLL_CLASS } from "@/lib/adminResponsive";
import { formatMoney } from "@/lib/currencyFormat";
import { formatDateTime } from "@/lib/dateFormat";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import {
  getRewardHistory,
  type RewardHistoryRow,
} from "@/lib/api/adminModulesApi";

const PAGE_SIZE = 20;

const KIND_LABEL: Record<
  NonNullable<RewardHistoryRow["reward_kind"]>,
  string
> = {
  prize: "Prize",
  giveaway: "Giveaway",
  compensation: "Compensation",
};

const COLUMNS = [
  "Paid date",
  "Member",
  "Type",
  "Reference",
  "Amount",
  "Given by",
  "Reason",
] as const;

/**
 * #3483: the Rewards and compensation history, from the server. Every
 * admin's grants from every browser — reward records, old "Add extra
 * cashback" credits and old reward conversions — newest first. Replaces the
 * browser-only localStorage table.
 */
export function RewardHistoryTable({
  refreshToken = 0,
}: {
  refreshToken?: number;
}) {
  const [page, setPage] = useState(1);
  const historyQ = useQuery({
    queryKey: ["admin", "rewards", "history", page, refreshToken],
    queryFn: () => getRewardHistory({ page, limit: PAGE_SIZE }),
  });
  const rows = historyQ.data?.data ?? [];
  const totalPages = historyQ.data?.meta.totalPages ?? 0;

  return (
    <div className="border-t border-gray-100 px-6 py-6 dark:border-gray-800">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-head-md font-medium text-gray-800 dark:text-white/90">
            Given rewards
          </h3>
          <p className="text-head-sm-desc mt-1 text-gray-600 dark:text-gray-400">
            Every reward and compensation given by any admin, newest first.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void historyQ.refetch()}
          className="text-head-sm text-brand-700 dark:text-brand-400 font-medium hover:underline"
        >
          Refresh
        </button>
      </div>

      {historyQ.isError ? (
        <p className="text-head-sm text-red-600 dark:text-red-300">
          {getApiErrorMessage(historyQ.error, "Could not load given rewards.")}
        </p>
      ) : rows.length === 0 ? (
        <NoData>
          {historyQ.isLoading ? "Loading…" : "No rewards have been given yet."}
        </NoData>
      ) : (
        <div
          className={`${ADMIN_TABLE_SCROLL_CLASS} rounded-xl border border-gray-200 dark:border-gray-800`}
        >
          <table className="min-w-full divide-y divide-gray-200 dark:divide-gray-700">
            <thead className="bg-gray-50 dark:bg-white/[0.02]">
              <tr>
                {COLUMNS.map((label) => (
                  <th
                    key={label}
                    className="text-head-sm-desc px-4 py-3 text-left font-semibold tracking-wide text-gray-600 uppercase dark:text-gray-400"
                  >
                    {label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100 bg-white dark:divide-gray-800 dark:bg-transparent">
              {rows.map((row) => (
                <tr key={`${row.source}:${row.source_id}`}>
                  {[
                    row.given_at ? formatDateTime(row.given_at) : "—",
                    row.username ?? row.user_id ?? "—",
                    row.reward_kind ? KIND_LABEL[row.reward_kind] : "—",
                    row.reference ?? "—",
                    formatMoney(row.amount, row.currency),
                    row.given_by ?? "Not recorded",
                    row.reason ?? "—",
                  ].map((cell, index) => (
                    <td
                      key={COLUMNS[index]}
                      className="text-head-sm px-4 py-3 text-gray-800 dark:text-gray-300"
                    >
                      {cell}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {totalPages > 1 ? (
        <div className="text-head-sm mt-3 flex items-center gap-3 text-gray-600 dark:text-gray-400">
          <button
            type="button"
            disabled={page <= 1}
            onClick={() => setPage((value) => Math.max(1, value - 1))}
            className="text-brand-700 dark:text-brand-400 font-medium hover:underline disabled:opacity-45"
          >
            Previous
          </button>
          <span>
            Page {page} of {totalPages}
          </span>
          <button
            type="button"
            disabled={page >= totalPages}
            onClick={() => setPage((value) => value + 1)}
            className="text-brand-700 dark:text-brand-400 font-medium hover:underline disabled:opacity-45"
          >
            Next
          </button>
        </div>
      ) : null}
    </div>
  );
}
