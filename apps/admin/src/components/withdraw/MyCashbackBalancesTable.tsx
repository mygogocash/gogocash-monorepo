"use client";

import { ADMIN_TABLE_SCROLL_CLASS } from "@/lib/adminResponsive";
import NoData from "@/components/common/NoData";
import type { Balance } from "@/types/user";
import { formatDateTime, type DateInput } from "@/lib/dateFormat";

function fmtDateTime(v: unknown): string {
  if (v == null || v === "") return "—";
  return formatDateTime(v as DateInput);
}

export type MyCashbackBalancesTableProps = {
  balances: readonly Balance[] | null | undefined;
  /** Empty-state copy when there are no balance rows. */
  emptyMessage?: string;
};

/**
 * Shared MyCashback balances table chrome used by Withdraw Benefits
 * (`MyCashbackProfileSection`) and the Users View MyCashback modal so the two
 * surfaces cannot drift.
 */
export default function MyCashbackBalancesTable({
  balances,
  emptyMessage = "No balance rows",
}: MyCashbackBalancesTableProps) {
  if (!balances?.length) {
    return <NoData>{emptyMessage}</NoData>;
  }

  return (
    <div
      className={`${ADMIN_TABLE_SCROLL_CLASS} rounded-lg border border-gray-200 dark:border-gray-800`}
    >
      <table className="text-head-sm min-w-full">
        <thead className="text-head-sm-desc bg-gray-50 text-left font-medium text-gray-600 dark:bg-white/[0.02] dark:text-gray-400">
          <tr>
            <th className="px-3 py-2">Amount</th>
            <th className="px-3 py-2">Currency</th>
            <th className="px-3 py-2">Country</th>
            <th className="px-3 py-2">Last updated</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-gray-100 dark:divide-gray-800">
          {balances.map((b) => (
            <tr key={b._id} className="bg-white dark:bg-white/[0.03]">
              <td className="px-3 py-2 font-mono tabular-nums">{b.amount}</td>
              <td className="px-3 py-2">{b.currency}</td>
              <td className="px-3 py-2">
                {"countryCode" in b && b.countryCode ? b.countryCode : "—"}
              </td>
              <td className="px-3 py-2 whitespace-nowrap">
                {fmtDateTime(b.lastUpdated)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
