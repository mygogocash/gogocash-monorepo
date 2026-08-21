"use client";

import React, { useEffect, useState } from "react";
import { useApi } from "@/hooks/useApi";
import { formatDateTime } from "@/lib/dateFormat";
import { formatMoney } from "@/lib/currencyFormat";
import { ConversionQuery, ResponseConversion } from "@/types/api";
import NoData from "@/components/common/NoData";
import { devError } from "@/lib/devConsole";
import {
  canonicalConversionStatus,
  isApprovedConversionStatus,
} from "@/lib/conversionStatus";
import { ADMIN_TABLE_SCROLL_CLASS } from "@/lib/adminResponsive";
import { AdminListCard } from "@/components/common/AdminListCard";
import { useAdminCardList } from "@/hooks/useAdminCardList";

export default function CreatedConversionTable() {
  const cardList = useAdminCardList();
  const { loading, error, getCreatedConversions, clearError } = useApi();
  const [lists, setLists] = useState<ResponseConversion>();
  const [pagination, setPagination] = useState({
    page: 1,
    limit: 10,
    total: 0,
    totalPages: 1,
  });
  const [query] = useState<ConversionQuery>({ limit: 10, page: 1 });

  const fetchList = async (page = 1) => {
    try {
      const res = await getCreatedConversions({
        ...query,
        page,
        limit: query.limit ?? 10,
      });
      setLists(res);
      setPagination({
        page: res.pagination.page,
        limit: res.pagination.limit,
        total: res.pagination.total,
        totalPages: res.pagination.totalPages,
      });
    } catch (err) {
      devError("Failed to fetch created conversions:", err);
    }
  };

  useEffect(() => {
    queueMicrotask(() => {
      void fetchList();
    });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const formatDate = (dateString?: string) =>
    formatDateTime(dateString, { fallback: "N/A" });

  const formatPrice = (price?: number, currency?: string) =>
    formatMoney(price, currency || "USD", { decimals: 2 });

  const hasNextPage = pagination.page < pagination.totalPages;
  const hasPrevPage = pagination.page > 1;

  return (
    <div className="min-w-0 overflow-hidden rounded-2xl border border-gray-200 bg-white dark:border-gray-800 dark:bg-white/[0.03]">
      <div className="flex flex-col gap-4 px-4 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-6 sm:py-5">
        <div className="min-w-0">
          <h3 className="text-base font-medium text-gray-800 dark:text-white/90">
            Created Conversion
          </h3>
          <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">
            Admin-created conversions and legacy Quest rewards. Review details
            here; status is informational and cannot be changed from this view.
          </p>
        </div>
        <p className="text-sm text-gray-600 dark:text-gray-400">
          Total: {pagination.total}
        </p>
      </div>
      <div className="border-t border-gray-100 p-4 sm:p-6 dark:border-gray-700 dark:bg-white/[0.02]">
        {error && (
          <div className="mb-4 flex items-center justify-between rounded-lg border border-red-300 bg-red-100 p-3 text-red-700 dark:border-red-700 dark:bg-red-900/20 dark:text-red-400">
            {error}
            <button
              onClick={clearError}
              className="text-red-800 hover:text-red-900 dark:text-red-400 dark:hover:text-red-300"
            >
              ×
            </button>
          </div>
        )}
        {loading && (
          <div className="flex items-center justify-center py-8">
            <div className="border-t-brand-500 dark:border-t-brand-400 h-8 w-8 animate-spin rounded-full border-2 border-gray-200 dark:border-gray-700" />
            <span className="ml-2 text-sm text-gray-600 dark:text-gray-400">
              Loading…
            </span>
          </div>
        )}
        {!loading && (
          <>
            {cardList && (lists?.data?.length ?? 0) > 0 ? (
              <div className="flex flex-col gap-3">
                {lists?.data?.map((list) => (
                  <AdminListCard
                    key={list.conversion_id}
                    title={`${list.offer_name} (${list.conversion_id})`}
                    status={
                      <span
                        className={`inline-flex rounded-full px-2.5 py-1 text-xs font-semibold capitalize ${
                          isApprovedConversionStatus(list.conversion_status)
                            ? "bg-green-100 text-green-800 dark:bg-green-900/30 dark:text-green-200"
                            : canonicalConversionStatus(
                                  list.conversion_status,
                                ) === "pending"
                              ? "bg-amber-100 text-amber-800 dark:bg-amber-900/30 dark:text-amber-200"
                              : canonicalConversionStatus(
                                    list.conversion_status,
                                  ) === "rejected"
                                ? "bg-red-100 text-red-800 dark:bg-red-900/30 dark:text-red-200"
                                : "bg-gray-100 text-gray-800 dark:bg-gray-700 dark:text-gray-200"
                        }`}
                      >
                        {list.conversion_status}
                      </span>
                    }
                    facts={[
                      {
                        label: "Amount",
                        value: `payout ${formatPrice(Number(list.payout), list.currency)}`,
                      },
                      {
                        label: "User",
                        value:
                          list.aff_sub1 ??
                          list.user?.username ??
                          list.user?.email ??
                          "N/A",
                      },
                      {
                        label: "Date",
                        value: formatDate(String(list.datetime_conversion)),
                      },
                    ]}
                  />
                ))}
              </div>
            ) : null}
            {!cardList ? (
              <div className={ADMIN_TABLE_SCROLL_CLASS}>
                <table className="min-w-full divide-y divide-gray-200 dark:divide-gray-700">
                  <thead className="bg-gray-50 dark:bg-gray-800">
                    <tr>
                      {[
                        "#",
                        "Offer",
                        "Amount",
                        "User",
                        "Detail",
                        "Remark",
                        "Status",
                      ].map((heading) => (
                        <th
                          key={heading}
                          className="px-6 py-3 text-left text-xs font-medium tracking-wider text-gray-500 uppercase dark:text-gray-400"
                        >
                          {heading}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-200 bg-white dark:divide-gray-700 dark:bg-gray-900">
                    {lists?.data?.map((list, index) => (
                      <tr
                        key={list.conversion_id}
                        className="hover:bg-gray-50 dark:hover:bg-gray-800"
                      >
                        <td className="px-6 py-4 whitespace-nowrap">
                          {index + 1}
                        </td>
                        <td className="px-6 py-4 whitespace-nowrap">
                          <div className="text-sm font-medium text-gray-900 dark:text-gray-100">
                            {list.offer_name} ({list.conversion_id})
                          </div>
                          <div className="text-xs text-gray-500 dark:text-gray-400">
                            date: {formatDate(String(list.datetime_conversion))}
                            <br />
                            updated: {formatDate(String(list.updatedAt))}
                          </div>
                        </td>
                        <td className="px-6 py-4 whitespace-nowrap">
                          <div className="text-sm text-gray-900 dark:text-gray-100">
                            sale:{" "}
                            {formatPrice(
                              Number(list.sale_amount),
                              list.currency,
                            )}
                          </div>
                          <div className="text-sm text-gray-900 dark:text-gray-100">
                            payout:{" "}
                            {formatPrice(Number(list.payout), list.currency)}
                          </div>
                        </td>
                        <td className="px-6 py-4 text-sm whitespace-nowrap text-gray-900 dark:text-gray-100">
                          {list.aff_sub1 ??
                            list.user?.username ??
                            list.user?.email ??
                            "N/A"}
                        </td>
                        <td className="px-6 py-4 text-sm whitespace-nowrap text-gray-900 dark:text-gray-100">
                          {list.adv_sub1} / {list.adv_sub2}
                        </td>
                        <td className="max-w-[12rem] px-6 py-4 text-sm text-gray-900 dark:text-gray-100">
                          {list.affiliate_remarks ?? list.remark ?? "—"}
                        </td>
                        <td className="px-6 py-4 whitespace-nowrap">
                          <span
                            className={`inline-flex rounded-full px-2.5 py-1 text-xs font-semibold capitalize ${
                              isApprovedConversionStatus(list.conversion_status)
                                ? "bg-green-100 text-green-800 dark:bg-green-900/30 dark:text-green-200"
                                : canonicalConversionStatus(
                                      list.conversion_status,
                                    ) === "pending"
                                  ? "bg-amber-100 text-amber-800 dark:bg-amber-900/30 dark:text-amber-200"
                                  : canonicalConversionStatus(
                                        list.conversion_status,
                                      ) === "rejected"
                                    ? "bg-red-100 text-red-800 dark:bg-red-900/30 dark:text-red-200"
                                    : "bg-gray-100 text-gray-800 dark:bg-gray-700 dark:text-gray-200"
                            }`}
                          >
                            {list.conversion_status}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}
            {pagination.totalPages > 1 && (
              <div className="mt-6 flex items-center justify-between">
                <div className="text-sm text-gray-500 dark:text-gray-400">
                  Showing {(pagination.page - 1) * pagination.limit + 1} to{" "}
                  {Math.min(
                    pagination.page * pagination.limit,
                    pagination.total,
                  )}{" "}
                  of {pagination.total}
                </div>
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <button
                    type="button"
                    onClick={() => fetchList(pagination.page - 1)}
                    disabled={!hasPrevPage}
                    className="rounded border border-gray-300 px-3 py-1.5 text-sm text-gray-700 hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-50 dark:border-gray-600 dark:bg-gray-800/50 dark:text-gray-300 dark:hover:bg-gray-700 dark:disabled:opacity-40"
                  >
                    Previous
                  </button>
                  <span className="px-3 py-1.5 text-sm text-gray-600 dark:text-gray-400">
                    Page {pagination.page} of {pagination.totalPages}
                  </span>
                  <button
                    type="button"
                    onClick={() => fetchList(pagination.page + 1)}
                    disabled={!hasNextPage}
                    className="rounded border border-gray-300 px-3 py-1.5 text-sm text-gray-700 hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-50 dark:border-gray-600 dark:bg-gray-800/50 dark:text-gray-300 dark:hover:bg-gray-700 dark:disabled:opacity-40"
                  >
                    Next
                  </button>
                </div>
              </div>
            )}
            {Number(lists?.pagination?.total) === 0 && !loading && (
              <NoData>
                No created conversions yet. Add one from the Add conversion
                page.
              </NoData>
            )}
          </>
        )}
      </div>
    </div>
  );
}
