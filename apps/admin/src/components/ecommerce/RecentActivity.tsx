"use client";

import { ADMIN_TABLE_SCROLL_CLASS } from "@/lib/adminResponsive";
import {
  Table,
  TableBody,
  TableCell,
  TableHeader,
  TableRow,
} from "../ui/table";
import Badge from "../ui/badge/Badge";
import NoData from "@/components/common/NoData";
import { useApi } from "@/hooks/useApi";
import {
  canonicalConversionStatus,
  isApprovedConversionStatus,
} from "@/lib/conversionStatus";
import { formatDateTime } from "@/lib/dateFormat";
import { isSettledWithdrawStatus } from "@/lib/withdrawStatusFilter";
import { withdrawStatusLabel } from "@/lib/withdrawRowDisplay";
import { canonicalWithdrawStatus } from "@gogocash/contracts";
import type { DataConversion, DataWithdrawsList } from "@/types/api";
import { useSession } from "next-auth/react";
import Link from "next/link";
import { conversionDisplayName } from "@/lib/offerDisplay";
import React, { useEffect, useState, startTransition } from "react";

const LIMIT = 5;

type ActivityItem =
  | { type: "conversion"; data: DataConversion }
  | { type: "withdrawal"; data: DataWithdrawsList };

function formatDate(d: Date | string | undefined): string {
  return formatDateTime(d, { seconds: false });
}

export type ActivityBadgeColor = "success" | "warning" | "error";

/**
 * Conversions and withdrawals have DIFFERENT status vocabularies, so they get one
 * mapper each rather than sharing one.
 *
 * They used to share a single `statusColor` with an inline
 * `s === "approved" || s === "paid"` disjunction, which omitted the legacy
 * `completed` spelling — so a `completed` withdrawal fell through to the rejected
 * colour, presenting a settled payout to an operator as a failure. Widening that
 * shared helper was the wrong fix: it would have made `completed` a recognised
 * CONVERSION status too, which it is not.
 *
 * Splitting lets each branch defer to the authority that already exists for its
 * own vocabulary, so neither restates a status literal and neither can drift:
 * conversions fold `paid` into `approved` (`canonicalConversionStatus`), while
 * withdrawals treat approved/paid/completed as settled
 * (`WITHDRAW_SETTLED_STATUSES`, fenced against the API in
 * `withdraw-status.contract-parity.spec.ts`).
 *
 * Both authorities trim before lowercasing, so a padded `"  PAID  "` from a legacy
 * row still resolves correctly rather than reading as rejected.
 */
export function conversionStatusColor(status: unknown): ActivityBadgeColor {
  if (isApprovedConversionStatus(status)) return "success";
  if (canonicalConversionStatus(status) === "pending") return "warning";
  return "error";
}

export function withdrawalStatusColor(status: unknown): ActivityBadgeColor {
  if (isSettledWithdrawStatus(status)) return "success";
  if (canonicalWithdrawStatus(status) === "pending") return "warning";
  return "error";
}

/**
 * The word a withdrawal row shows. A request the expiry job ended reads
 * "Expired"; every other status keeps its stored word (#3473).
 */
export function withdrawalStatusText(
  data: Pick<DataWithdrawsList, "status" | "rejection_code">,
): string {
  return withdrawStatusLabel(data.status, data.rejection_code) || "—";
}

export default function RecentActivity() {
  const api = useApi();
  const apiRef = React.useRef(api);
  const { status } = useSession();

  React.useEffect(() => {
    apiRef.current = api;
  }, [api]);
  const [activities, setActivities] = useState<ActivityItem[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (status !== "authenticated") {
      startTransition(() => setLoading(false));
      return;
    }
    let cancelled = false;
    startTransition(() => setLoading(true));
    const { getConversion, getWithdraws } = apiRef.current;
    Promise.allSettled([
      getConversion({ limit: LIMIT, page: 1 }).then((r) =>
        (r?.data ?? []).map((c) => ({ type: "conversion" as const, data: c })),
      ),
      getWithdraws({ limit: LIMIT, page: 1 }).then((r) =>
        (r?.data ?? []).map((w) => ({ type: "withdrawal" as const, data: w })),
      ),
    ])
      .then((results) => {
        if (cancelled) return;
        // Partial success: keep whichever source loaded instead of blanking both.
        const convs = results[0].status === "fulfilled" ? results[0].value : [];
        const withdraws =
          results[1].status === "fulfilled" ? results[1].value : [];
        const merged: ActivityItem[] = [];
        const withDate = (a: ActivityItem) => {
          const d =
            a.type === "conversion" ? a.data.createdAt : a.data.createdAt;
          return { a, date: new Date(d ?? 0).getTime() };
        };
        [...convs.map((a) => withDate(a)), ...withdraws.map((a) => withDate(a))]
          .sort((x, y) => y.date - x.date)
          .slice(0, LIMIT)
          .forEach(({ a }) => merged.push(a));
        setActivities(merged);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [status]);

  return (
    <div className="overflow-hidden rounded-2xl border border-gray-200 bg-white px-4 pt-4 pb-3 sm:px-6 dark:border-gray-800 dark:bg-white/[0.03]">
      <div className="mb-4 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h3 className="text-lg font-semibold text-gray-800 dark:text-white/90">
            Recent activity
          </h3>
        </div>

        <div className="flex items-center gap-3">
          <Link
            href="/conversion"
            className="text-theme-sm shadow-theme-xs inline-flex items-center gap-2 rounded-lg border border-gray-300 bg-white px-4 py-2.5 font-medium text-gray-700 hover:bg-gray-50 hover:text-gray-800 dark:border-gray-700 dark:bg-gray-800 dark:text-gray-400 dark:hover:bg-white/[0.03] dark:hover:text-gray-200"
          >
            <svg
              className="fill-white stroke-current dark:fill-gray-800"
              width="20"
              height="20"
              viewBox="0 0 20 20"
              fill="none"
              xmlns="http://www.w3.org/2000/svg"
            >
              <path
                d="M2.29004 5.90393H17.7067"
                stroke=""
                strokeWidth="1.5"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              <path
                d="M17.7075 14.0961H2.29085"
                stroke=""
                strokeWidth="1.5"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              <path
                d="M12.0826 3.33331C13.5024 3.33331 14.6534 4.48431 14.6534 5.90414C14.6534 7.32398 13.5024 8.47498 12.0826 8.47498C10.6627 8.47498 9.51172 7.32398 9.51172 5.90415C9.51172 4.48432 10.6627 3.33331 12.0826 3.33331Z"
                stroke=""
                strokeWidth="1.5"
              />
              <path
                d="M7.91745 11.525C6.49762 11.525 5.34662 12.676 5.34662 14.0959C5.34661 15.5157 6.49762 16.6667 7.91745 16.6667C9.33728 16.6667 10.4883 15.5157 10.4883 14.0959C10.4883 12.676 9.33728 11.525 7.91745 11.525Z"
                stroke=""
                strokeWidth="1.5"
              />
            </svg>
            Filter
          </Link>
          <Link
            href="/conversion"
            className="text-theme-sm shadow-theme-xs inline-flex items-center gap-2 rounded-lg border border-gray-300 bg-white px-4 py-2.5 font-medium text-gray-700 hover:bg-gray-50 hover:text-gray-800 dark:border-gray-700 dark:bg-gray-800 dark:text-gray-400 dark:hover:bg-white/[0.03] dark:hover:text-gray-200"
          >
            See all
          </Link>
        </div>
      </div>
      <div className={ADMIN_TABLE_SCROLL_CLASS}>
        <Table>
          <TableHeader className="border-y border-gray-100 dark:border-gray-800">
            <TableRow>
              <TableCell
                isHeader
                className="text-theme-xs py-3 text-start font-medium text-gray-500 dark:text-gray-400"
              >
                Type
              </TableCell>
              <TableCell
                isHeader
                className="text-theme-xs py-3 text-start font-medium text-gray-500 dark:text-gray-400"
              >
                Activity
              </TableCell>
              <TableCell
                isHeader
                className="text-theme-xs py-3 text-start font-medium text-gray-500 dark:text-gray-400"
              >
                Detail
              </TableCell>
              <TableCell
                isHeader
                className="text-theme-xs py-3 text-start font-medium text-gray-500 dark:text-gray-400"
              >
                Date
              </TableCell>
              <TableCell
                isHeader
                className="text-theme-xs py-3 text-start font-medium text-gray-500 dark:text-gray-400"
              >
                Status
              </TableCell>
            </TableRow>
          </TableHeader>

          <TableBody className="divide-y divide-gray-100 dark:divide-gray-800">
            {loading ? (
              <TableRow>
                <TableCell
                  colSpan={5}
                  className="py-8 text-center text-sm text-gray-500 dark:text-gray-400"
                >
                  Loading…
                </TableCell>
              </TableRow>
            ) : activities.length === 0 ? (
              <TableRow>
                <TableCell colSpan={5} className="px-4 py-6">
                  <NoData>No recent activity</NoData>
                </TableCell>
              </TableRow>
            ) : (
              activities.map((item, idx) =>
                item.type === "conversion" ? (
                  <TableRow key={`c-${item.data.conversion_id}-${idx}`}>
                    <TableCell className="text-theme-sm py-3 text-gray-700 dark:text-gray-300">
                      Conversion
                    </TableCell>
                    <TableCell className="text-theme-sm py-3 font-medium text-gray-800 dark:text-white/90">
                      {conversionDisplayName(item.data)}
                    </TableCell>
                    <TableCell className="text-theme-sm py-3 text-gray-600 dark:text-gray-400">
                      {item.data.payout} {item.data.currency} ·{" "}
                      {item.data.user?.username ?? item.data.user?.email ?? "—"}
                    </TableCell>
                    <TableCell className="text-theme-sm py-3 text-gray-500 dark:text-gray-400">
                      {formatDate(
                        item.data.createdAt ?? item.data.datetime_conversion,
                      )}
                    </TableCell>
                    <TableCell className="py-3">
                      <Badge
                        size="sm"
                        color={conversionStatusColor(
                          item.data.conversion_status,
                        )}
                      >
                        {item.data.conversion_status || "—"}
                      </Badge>
                    </TableCell>
                  </TableRow>
                ) : (
                  <TableRow key={`w-${item.data._id}-${idx}`}>
                    <TableCell className="text-theme-sm py-3 text-gray-700 dark:text-gray-300">
                      Withdrawal
                    </TableCell>
                    <TableCell className="text-theme-sm py-3 font-medium text-gray-800 dark:text-white/90">
                      {item.data.user_id?.username ??
                        item.data.account_name ??
                        item.data._id}
                    </TableCell>
                    <TableCell className="text-theme-sm py-3 text-gray-600 dark:text-gray-400">
                      {item.data.amount_net} {item.data.currency}
                    </TableCell>
                    <TableCell className="text-theme-sm py-3 text-gray-500 dark:text-gray-400">
                      {formatDate(item.data.createdAt)}
                    </TableCell>
                    <TableCell className="py-3">
                      <Badge
                        size="sm"
                        color={withdrawalStatusColor(item.data.status)}
                      >
                        {withdrawalStatusText(item.data)}
                      </Badge>
                    </TableCell>
                  </TableRow>
                ),
              )
            )}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}
