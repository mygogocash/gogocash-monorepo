"use client";

import { useQuery } from "@tanstack/react-query";
import {
  getWalletFreezeLog,
  type WalletFreezeLogRow,
} from "@/lib/api/adminModulesApi";

const NOT_RECORDED = "Not recorded";

/** `dd/mm/yyyy · hh:mm` on the Asia/Bangkok clock (admin redesign date rule). */
export function formatFreezeLogTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return NOT_RECORDED;
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", {
      timeZone: "Asia/Bangkok",
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(date)
      .map((part) => [part.type, part.value]),
  );
  return `${parts.day}/${parts.month}/${parts.year} · ${parts.hour}:${parts.minute}`;
}

const ACTION_LABEL: Record<WalletFreezeLogRow["action"], string> = {
  "wallet.frozen": "Frozen",
  "wallet.unfrozen": "Unfrozen",
};

/**
 * #3479: why this wallet is frozen and who froze it, plus the member's
 * freeze log. Rows written before reasons were recorded read "Not recorded".
 */
export default function WalletFreezeLog({
  userId,
  frozen,
}: {
  userId: string;
  frozen: boolean;
}) {
  const logQ = useQuery({
    queryKey: ["admin", "wallet", "freeze-log", userId],
    queryFn: () => getWalletFreezeLog(userId),
    enabled: Boolean(userId),
  });

  const rows = logQ.data?.data ?? [];
  const latest = rows[0];
  const current =
    frozen && latest?.action === "wallet.frozen"
      ? `Frozen by ${latest.actor_label ?? NOT_RECORDED} · ${latest.reason ?? NOT_RECORDED}`
      : null;

  return (
    <section aria-label="Freeze log" className="mt-4 space-y-2">
      <p className="text-head-sm font-medium text-gray-900 dark:text-white">
        Freeze log
      </p>
      {current && (
        <p className="text-head-sm-desc text-gray-600 dark:text-gray-400">
          {current}
        </p>
      )}
      {logQ.isError ? (
        <p className="text-head-sm-desc text-red-600 dark:text-red-300">
          Could not load the freeze log.
        </p>
      ) : rows.length === 0 ? (
        <p className="text-head-sm-desc text-gray-600 dark:text-gray-400">
          {logQ.isLoading ? "Loading…" : "This wallet has never been frozen."}
        </p>
      ) : (
        <table className="text-head-sm-desc w-full text-left">
          <thead className="text-gray-600 dark:text-gray-400">
            <tr>
              {["Date", "Action", "Reason", "Admin", "Role"].map((label) => (
                <th key={label} className="py-1 pr-2 font-medium">
                  {label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="text-gray-900 dark:text-white">
            {rows.map((row, index) => (
              <tr key={`${row.occurred_at}-${index}`}>
                {[
                  formatFreezeLogTime(row.occurred_at),
                  ACTION_LABEL[row.action] ?? row.action,
                  row.reason ?? NOT_RECORDED,
                  row.actor_label ?? NOT_RECORDED,
                  row.actor_role ?? NOT_RECORDED,
                ].map((cell, cellIndex) => (
                  <td key={cellIndex} className="py-1 pr-2 align-top">
                    {cell}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
