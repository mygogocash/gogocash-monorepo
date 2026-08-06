"use client";

import type { StuckReservationRow } from "@/types/api";

/**
 * Why a row cannot be cleared, in the operator's words. Both cases mean the same
 * thing — we cannot prove the member never received a link — so clearing could
 * hand out a second one and double-attribute.
 */
function blockedReason(row: StuckReservationRow): string | null {
  if (row.provider_status_code !== null) {
    return `Provider responded (${row.provider_status_code}) — this attempt is not uncertain.`;
  }
  if (row.has_deeplink) {
    return "Link already issued to this member — clearing could produce a second one.";
  }
  return null;
}

export default function StuckReservationsPanel({
  rows,
  onClear,
}: {
  rows: StuckReservationRow[];
  onClear: (reservationIds: string[]) => void;
}) {
  if (rows.length === 0) {
    return (
      <p className="text-sm text-gray-500 dark:text-gray-400">
        No stuck reservations. Members are minting normally.
      </p>
    );
  }

  return (
    <ul className="space-y-3">
      {rows.map((row) => {
        const blocked = blockedReason(row);
        return (
          <li
            key={row.reservation_id}
            className="rounded-lg border border-gray-200 p-3 dark:border-gray-700"
          >
            <div className="text-sm font-medium text-gray-900 dark:text-gray-100">
              Offer {row.offer_id} · merchant {row.merchant_id}
            </div>
            <div className="mt-0.5 text-xs text-gray-500 dark:text-gray-400">
              Blocked for {row.stuck_for_hours} hour(s)
            </div>
            {blocked ? (
              <p className="mt-2 text-xs text-amber-700 dark:text-amber-300">
                {blocked}
              </p>
            ) : null}
            <button
              type="button"
              disabled={!row.clearable}
              onClick={() => onClear([row.reservation_id])}
              className="mt-2 rounded-md bg-brand-500 px-3 py-1.5 text-xs font-medium text-white disabled:cursor-not-allowed disabled:bg-gray-300 dark:disabled:bg-gray-700"
            >
              Clear and allow retry
            </button>
          </li>
        );
      })}
    </ul>
  );
}
