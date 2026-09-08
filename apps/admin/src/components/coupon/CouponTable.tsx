"use client";

import React, { useState } from "react";
import RowActionsMenu from "@/components/ui/table/RowActionsMenu";
import { ConversionQuery } from "@/types/api";
import NoData from "@/components/common/NoData";
import FormCoupon from "./FormCoupon";
import { CouponBrandCell } from "./CouponBrandCell";
import { COUPON_FORM_DEFAULTS, couponDataToForm } from "@/lib/couponForm";
import {
  formatCouponAudienceLabel,
  formatCouponCodeLabel,
  formatCouponDiscount,
  formatCouponMaxCapLabel,
  formatCouponMinSpendLabel,
  getCouponTableStatus,
} from "@/lib/couponStatus";
import { CouponData, CouponRequestForm, ResponseCoupon } from "@/types/coupon";
import SearchBar from "@/components/ui/button/SearchBar";
import ConfirmDialog from "@/components/common/ConfirmDialog";
import { useMutation, useQuery } from "@tanstack/react-query";
import client from "@/lib/axios/client";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { usePermissions } from "@/hooks/usePermissions";
import { formatDate } from "@/lib/dateFormat";
import { ADMIN_TABLE_SCROLL_CLASS } from "@/lib/adminResponsive";
import { AdminListCard } from "@/components/common/AdminListCard";
import { useAdminCardList } from "@/hooks/useAdminCardList";
import { TablePagination } from "@/components/common/TablePagination";

export default function CouponTable() {
  const cardList = useAdminCardList();
  const permissions = usePermissions();
  const canDeleteCoupons =
    permissions.ready && permissions.can("coupon:manage");
  const [openModal, setOpenModal] = useState<boolean | CouponRequestForm>(
    false,
  );
  const [couponToDelete, setCouponToDelete] = useState<CouponData | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [form, setForm] = useState<CouponRequestForm>(COUPON_FORM_DEFAULTS);

  const [query, setQuery] = useState<ConversionQuery>({
    search: "",
    limit: 10,
    page: 1,
    status: "",
  });

  const {
    data: couponData,
    refetch,
    isLoading: isLoadingCoupon,
    error,
    isError,
  } = useQuery<ResponseCoupon>({
    queryKey: [
      "get-coupon",
      query.page,
      query.limit,
      query.search ?? "",
      query.status ?? "",
    ],
    queryFn: () =>
      client
        .get(`/offer/get-coupon`, { params: query })
        .then((res) => res.data),
  });

  // Prefer the backend's own message; otherwise a plain, actionable line —
  // never a raw HTTP status number or status text.
  const errorMessage = getApiErrorMessage(
    error,
    "Couldn't load coupons. Please refresh the page, or contact an administrator if it continues.",
  );

  const handleSearch = (searchValue: string) => {
    setQuery((q) => ({ ...q, search: searchValue, page: 1 }));
  };

  const handlePageChange = (newPage: number) => {
    setQuery((q) => ({ ...q, page: newPage }));
  };

  const page = Number(couponData?.page) || 1;
  const limit = Number(couponData?.limit) || 10;
  const total = couponData?.total ?? 0;
  const totalPages = couponData?.totalPages ?? 1;

  const openCouponQuickView = (list: CouponData) => {
    const dt = couponDataToForm(list);
    setOpenModal(dt);
    setForm(dt);
  };

  const deleteCouponMutation = useMutation({
    mutationFn: (couponId: string) =>
      client
        .delete(`/offer/coupons/${encodeURIComponent(couponId)}`)
        .then((response) => response.data),
    onSuccess: async () => {
      setCouponToDelete(null);
      await refetch();
    },
  });
  const deleteErrorMessage = deleteCouponMutation.error
    ? getApiErrorMessage(
        deleteCouponMutation.error,
        "Couldn't delete this coupon. Please try again.",
      )
    : null;

  const coupons = couponData?.data ?? [];

  return (
    <div className="rounded-2xl border border-gray-200 bg-white dark:border-gray-800 dark:bg-white/[0.03]">
      <FormCoupon
        showOfferField={true}
        fetchData={() => {
          refetch();
        }}
        openModal={openModal}
        setOpenModal={setOpenModal}
        form={form}
        setForm={setForm}
        isLoading={isLoading}
        setIsLoading={setIsLoading}
      />

      {/* Header */}
      <div className="border-b border-gray-100 px-4 py-5 sm:px-6 dark:border-gray-800">
        <div className="flex flex-col gap-6">
          <div className="flex flex-col gap-6 lg:flex-row lg:items-start lg:justify-between lg:gap-10">
            <div className="min-w-0 shrink-0 lg:max-w-md">
              <h3 className="text-base font-medium text-gray-800 dark:text-white/90">
                Coupon History
              </h3>
              <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">
                Total: {total.toLocaleString()} coupons
                {totalPages > 1 ? ` · Page ${page} of ${totalPages}` : ""}
              </p>
              <p className="text-theme-xs mt-1 text-gray-500 dark:text-gray-400">
                Create or search coupons below. Click a row to open the editor.
              </p>
            </div>

            <div className="flex w-full min-w-0 flex-col lg:w-auto lg:shrink-0">
              <button
                type="button"
                onClick={() => {
                  setOpenModal(true);
                  setForm(COUPON_FORM_DEFAULTS);
                }}
                className="bg-brand-500 hover:bg-brand-600 h-11 w-full rounded-lg px-4 text-center text-sm font-medium text-white shadow-sm transition sm:w-auto"
              >
                Create coupon
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <SearchBar
              id="coupons-toolbar-search"
              type="search"
              autoComplete="off"
              placeholder="Search name, code, or offer…"
              value={query.search ?? ""}
              onChange={(e) => handleSearch(e.target.value)}
              className="w-full max-w-full sm:w-[300px]"
            />
          </div>
        </div>
      </div>

      {/* Content */}
      <div className="p-4 sm:p-6 dark:bg-white/[0.02]">
        {isError && error && (
          <div className="mb-4 flex items-center justify-between gap-3 rounded-lg border border-red-300 bg-red-100 p-3 text-red-700 dark:border-red-700 dark:bg-red-900/20 dark:text-red-400">
            <span>{errorMessage}</span>
            <button
              type="button"
              onClick={() => refetch()}
              className="shrink-0 rounded px-2 py-1 text-sm font-medium text-red-800 hover:bg-red-200 dark:text-red-300 dark:hover:bg-red-800/50"
            >
              Retry
            </button>
          </div>
        )}

        {isLoadingCoupon && (
          <div className="flex items-center justify-center py-8">
            <div className="border-t-brand-500 dark:border-t-brand-400 h-8 w-8 animate-spin rounded-full border-2 border-gray-200 dark:border-gray-800"></div>
            <span className="ml-2 text-sm text-gray-600 dark:text-gray-400">
              Loading coupons...
            </span>
          </div>
        )}

        {!isLoadingCoupon && (
          <>
            {coupons.length > 0 && cardList ? (
              <div className="flex flex-col gap-3">
                {coupons.map((list) => {
                  const status = getCouponTableStatus(list);
                  return (
                    <AdminListCard
                      key={list._id}
                      title={list.name}
                      subtitle={formatCouponCodeLabel(list)}
                      status={
                        <span
                          className={`inline-flex rounded-full px-2 py-1 text-xs font-semibold ${status.badgeClass}`}
                        >
                          {status.label}
                        </span>
                      }
                      facts={[
                        {
                          label: "Discount",
                          value: formatCouponDiscount(list),
                        },
                        {
                          label: "Valid period",
                          value: `${formatDate(list.start_date)} – ${formatDate(list.end_date)}`,
                        },
                        {
                          label: "Audience",
                          value: formatCouponAudienceLabel(list),
                        },
                      ]}
                      onClick={() => openCouponQuickView(list)}
                      actions={
                        <RowActionsMenu
                          actions={[
                            {
                              key: "insight",
                              label: "View insight",
                              href: `/coupon/${list._id}/insight`,
                            },
                            {
                              key: "edit",
                              label: "Edit",
                              onSelect: () => openCouponQuickView(list),
                            },
                            {
                              key: "delete",
                              label: "Delete",
                              tone: "destructive" as const,
                              hidden: !canDeleteCoupons,
                              onSelect: () => setCouponToDelete(list),
                            },
                          ]}
                        />
                      }
                    />
                  );
                })}
              </div>
            ) : null}

            {coupons.length > 0 && !cardList ? (
              <div
                className={`-mx-4 w-full sm:mx-0 ${ADMIN_TABLE_SCROLL_CLASS}`}
              >
                <table className="w-full min-w-[1080px] divide-y divide-gray-200 dark:divide-gray-700">
                  <thead className="bg-gray-50 dark:bg-white/[0.02]">
                    <tr>
                      <th className="px-4 py-3 text-left text-xs font-medium tracking-wider text-gray-500 uppercase sm:px-6 dark:text-gray-400">
                        #
                      </th>
                      <th className="px-4 py-3 text-left text-xs font-medium tracking-wider text-gray-500 uppercase sm:px-6 dark:text-gray-400">
                        Brand
                      </th>
                      <th className="px-4 py-3 text-left text-xs font-medium tracking-wider text-gray-500 uppercase sm:px-6 dark:text-gray-400">
                        Coupon
                      </th>
                      <th className="px-4 py-3 text-left text-xs font-medium tracking-wider text-gray-500 uppercase sm:px-6 dark:text-gray-400">
                        Discount
                      </th>
                      <th className="px-4 py-3 text-left text-xs font-medium tracking-wider text-gray-500 uppercase sm:px-6 dark:text-gray-400">
                        Valid period
                      </th>
                      <th className="px-4 py-3 text-left text-xs font-medium tracking-wider text-gray-500 uppercase sm:px-6 dark:text-gray-400">
                        Status
                      </th>
                      <th className="px-4 py-3 text-left text-xs font-medium tracking-wider text-gray-500 uppercase sm:px-6 dark:text-gray-400">
                        Actions
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-200 bg-white dark:divide-gray-700 dark:bg-gray-900">
                    {coupons.map((list, index) => {
                      const status = getCouponTableStatus(list);
                      const rowNumber = (page - 1) * limit + index + 1;

                      return (
                        <tr
                          key={list._id}
                          title="Click row for quick view"
                          className="cursor-pointer hover:bg-gray-50 dark:hover:bg-gray-800"
                          onClick={() => openCouponQuickView(list)}
                        >
                          <td className="px-4 py-3 whitespace-nowrap sm:px-6 sm:py-4">
                            {rowNumber}
                          </td>

                          <td className="min-w-0 px-4 py-3 sm:px-6 sm:py-4">
                            <CouponBrandCell offer={list.offer_id} />
                          </td>

                          <td className="min-w-0 px-4 py-3 sm:px-6 sm:py-4">
                            <div className="min-w-0">
                              <div className="text-sm font-semibold text-gray-900 dark:text-gray-100">
                                {list.name}
                              </div>
                              <div className="text-xs text-gray-500 dark:text-gray-400">
                                {formatCouponCodeLabel(list)}
                              </div>
                              <div className="text-xs text-gray-500 dark:text-gray-400">
                                {formatCouponAudienceLabel(list)}
                              </div>
                            </div>
                          </td>

                          <td className="min-w-0 px-4 py-3 sm:px-6 sm:py-4">
                            <div className="min-w-0">
                              <div className="text-sm font-semibold text-gray-900 dark:text-gray-100">
                                {formatCouponDiscount(list)}
                              </div>
                              <div className="text-xs text-gray-500 dark:text-gray-400">
                                {formatCouponMinSpendLabel(list)}
                              </div>
                              <div className="text-xs text-gray-500 dark:text-gray-400">
                                {formatCouponMaxCapLabel(list)}
                              </div>
                            </div>
                          </td>

                          <td className="px-4 py-3 text-sm whitespace-nowrap text-gray-600 sm:px-6 sm:py-4 dark:text-gray-400">
                            <div>{formatDate(list.start_date)}</div>
                            <div>{formatDate(list.end_date)}</div>
                          </td>

                          <td className="min-w-0 px-4 py-3 sm:px-6 sm:py-4">
                            <span
                              className={`inline-flex rounded-full px-2 py-1 text-xs font-semibold ${status.badgeClass}`}
                            >
                              {status.label}
                            </span>
                          </td>

                          <td className="relative px-4 py-3 text-sm font-medium whitespace-nowrap sm:px-6 sm:py-4">
                            <RowActionsMenu
                              actions={[
                                {
                                  key: "insight",
                                  label: "View insight",
                                  href: `/coupon/${list._id}/insight`,
                                },
                                {
                                  key: "edit",
                                  label: "Edit",
                                  onSelect: () => openCouponQuickView(list),
                                },
                                {
                                  key: "delete",
                                  label: "Delete",
                                  tone: "destructive" as const,
                                  hidden: !canDeleteCoupons,
                                  onSelect: () => setCouponToDelete(list),
                                },
                              ]}
                            />
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            ) : null}

            <TablePagination
              page={page}
              totalPages={totalPages}
              firstShown={(page - 1) * limit + 1}
              lastShown={Math.min(page * limit, total)}
              total={total}
              noun="results"
              onPageChange={handlePageChange}
            />

            {coupons.length === 0 && !isLoadingCoupon && (
              <NoData>No coupons found</NoData>
            )}
          </>
        )}
      </div>
      <ConfirmDialog
        busy={deleteCouponMutation.isPending}
        confirmLabel={
          deleteCouponMutation.isPending ? "Deleting…" : "Delete coupon"
        }
        description={[
          "This removes the coupon from Coupon History and the customer app while preserving its redemption and engagement audit history.",
          deleteErrorMessage,
        ]
          .filter(Boolean)
          .join(" ")}
        isOpen={couponToDelete !== null}
        onCancel={() => {
          if (!deleteCouponMutation.isPending) {
            deleteCouponMutation.reset();
            setCouponToDelete(null);
          }
        }}
        onConfirm={() => {
          if (couponToDelete) {
            deleteCouponMutation.mutate(couponToDelete._id);
          }
        }}
        title={
          couponToDelete
            ? `Delete “${couponToDelete.name}”?`
            : "Delete this coupon?"
        }
        tone="danger"
      />
    </div>
  );
}
