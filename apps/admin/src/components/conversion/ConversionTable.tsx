"use client";

import React, { useState, useEffect, useRef } from "react";
import toast from "react-hot-toast";
import { useRouter, useSearchParams } from "next/navigation";
import { useApi } from "@/hooks/useApi";
import { formatDateTime } from "@/lib/dateFormat";
import { formatMoney } from "@/lib/currencyFormat";
import {
  ConversionQuery,
  DataConversion,
  ResponseConversion,
  WithdrawQuery,
} from "@/types/api";
import client from "@/lib/axios/client";
import { Modal } from "@/components/ui/modal";
import NoData from "@/components/common/NoData";
import { devError } from "@/lib/devConsole";
import {
  canonicalConversionStatus,
  isReleasableOriginalConversionStatus,
} from "@/lib/conversionStatus";
import {
  hasInvalidMarketParam,
  marketCellLabel,
  parseMarketFilter,
  pathWithMarket,
} from "@/lib/marketFilter";
import { usePermissions } from "@/hooks/usePermissions";
import { useLiveMarketFilterOptions } from "@/hooks/useLiveMarketFilterOptions";
import { canFetchForCountrySet } from "@/lib/rbac";
import { formatIngestFxRate, hasIngestFxPin } from "@/lib/conversionIngestFx";
import { ADMIN_TABLE_SCROLL_CLASS } from "@/lib/adminResponsive";
import { AdminListCard } from "@/components/common/AdminListCard";
import { useAdminCardList } from "@/hooks/useAdminCardList";

export default function ConversionTable() {
  const cardList = useAdminCardList();
  const router = useRouter();
  const searchParams = useSearchParams();
  const { loading, error, getConversion, clearError } = useApi();
  const { countrySet = "all" } = usePermissions();
  const { options: marketFilterOptions } = useLiveMarketFilterOptions();

  const [lists, setLists] = useState<ResponseConversion>();
  const [conversionId, setConversionId] = useState<string>("");
  const [updatingStatusId, setUpdatingStatusId] = useState<number | null>(null);
  const [openActionsId, setOpenActionsId] = useState<string | null>(null);
  const [viewConversion, setViewConversion] = useState<DataConversion | null>(
    null,
  );
  const actionsDropdownRef = useRef<HTMLDivElement>(null);

  // Retained as the display vocabulary after the status <select> was removed
  // (see the table cell below). Still the single place a stored status is
  // turned into operator-facing text.
  const STATUS_OPTIONS = [
    { value: "pending", label: "Pending" },
    { value: "approved", label: "Approved" },
    { value: "rejected", label: "Rejected" },
    { value: "paid", label: "Paid" },
    { value: "yet to consume", label: "Yet to consumed" },
    { value: "invalid", label: "Invalid" },
  ];

  /**
   * Operator-facing text for a stored status.
   *
   * Canonicalises first so a legacy "paid"/"Paid" row reads "Approved" rather
   * than falling through. An UNKNOWN status is shown verbatim rather than
   * blanked — `quarantined` is a real stored value that no option covers, and
   * hiding it is how 362 of them stayed invisible.
   */
  const conversionStatusLabel = (status: string | undefined | null): string => {
    if (!status) return "—";
    const canonical = canonicalConversionStatus(status);
    return (
      STATUS_OPTIONS.find((opt) => opt.value === canonical)?.label ?? status
    );
  };

  const [pagination, setPagination] = useState({
    page: 1,
    limit: 10,
    total: 0,
    totalPages: 1,
  });

  // #1890 — the market scope lives in the URL so a filtered ledger view is
  // linkable and survives a refresh, matching the withdrawals list.
  const rawMarketParam = searchParams.get("market");
  const marketFromUrl = parseMarketFilter(rawMarketParam);

  const [query, setQuery] = useState<ConversionQuery>(() => ({
    search: searchParams.get("search") ?? "",
    limit: 10,
    page: 1,
    status: "",
    key: "aff_sub1",
    market: marketFromUrl,
  }));

  // Guards: ignore out-of-order responses; debounce free-text search.
  const reqIdRef = useRef(0);
  const searchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Fetch offers
  const fetchOffers = async (newQuery?: WithdrawQuery) => {
    if (!canFetchForCountrySet(countrySet)) {
      setLists({
        status: "ok",
        message: "",
        data: [],
        pagination: {
          page: 1,
          limit: query.limit ?? 10,
          total: 0,
          totalPages: 0,
        },
      });
      setPagination({
        page: 1,
        limit: query.limit ?? 10,
        total: 0,
        totalPages: 0,
      });
      return;
    }
    const reqId = ++reqIdRef.current;
    try {
      const queryToUse = newQuery || query;
      const response = await getConversion(queryToUse);
      if (reqId !== reqIdRef.current) return; // a newer request superseded this
      setLists(response);
      setPagination({
        page: response.pagination.page,
        limit: response.pagination.limit,
        total: response.pagination.total,
        totalPages: response.pagination.totalPages,
      });
    } catch (err) {
      if (reqId === reqIdRef.current)
        devError("Failed to fetch conversions:", err);
    }
  };

  // Initial load: ?search= from URL is baked into initial query state above.
  useEffect(() => {
    queueMicrotask(() => {
      void fetchOffers(query);
    });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Strip an unlaunched ?market= so the address bar matches what is shown —
  // an unfiltered ledger under a URL claiming `?market=SG` is a lie that
  // survives being copied to the next operator.
  useEffect(() => {
    if (!hasInvalidMarketParam(rawMarketParam)) return;
    router.replace(pathWithMarket("/conversion", searchParams, undefined), {
      scroll: false,
    });
  }, [rawMarketParam, router, searchParams]);

  // Keep query.market aligned with the URL during render (React's "adjust
  // state when a prop changes" — avoids a setState-in-effect lint failure).
  const [prevMarketFromUrl, setPrevMarketFromUrl] = useState(marketFromUrl);
  if (marketFromUrl !== prevMarketFromUrl) {
    setPrevMarketFromUrl(marketFromUrl);
    setQuery((prev) => ({ ...prev, page: 1, market: marketFromUrl }));
  }

  // The URL owns the market, so the fetch lives here and NOT in the change
  // handler — doing both double-fetches and flickers the table.
  const skipMarketFetchOnMount = useRef(true);
  useEffect(() => {
    if (skipMarketFetchOnMount.current) {
      skipMarketFetchOnMount.current = false;
      return;
    }
    void fetchOffers({ ...query, page: 1, market: marketFromUrl });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- URL filter only
  }, [marketFromUrl]);

  useEffect(() => {
    if (!openActionsId) return;
    const handleClick = (e: MouseEvent) => {
      if (
        actionsDropdownRef.current &&
        !actionsDropdownRef.current.contains(e.target as Node)
      )
        setOpenActionsId(null);
    };
    document.addEventListener("click", handleClick, true);
    return () => document.removeEventListener("click", handleClick, true);
  }, [openActionsId]);

  // Handle search (debounced; latest response wins via reqIdRef)
  const handleSearch = (searchValue: string) => {
    const newQuery = { ...query, search: searchValue, page: 1 };
    setQuery(newQuery);
    if (searchTimerRef.current) clearTimeout(searchTimerRef.current);
    searchTimerRef.current = setTimeout(() => fetchOffers(newQuery), 300);
  };

  useEffect(() => {
    return () => {
      if (searchTimerRef.current) clearTimeout(searchTimerRef.current);
    };
  }, []);

  const handleFilterStatus = (status: string) => {
    const newQuery = { ...query, status, page: 1 };
    setQuery(newQuery);
    fetchOffers(newQuery);
  };

  const handleFilterKey = (key: string) => {
    const newQuery = { ...query, key, page: 1 };
    setQuery(newQuery);
    fetchOffers(newQuery);
  };

  const handleMarketFilter = (value: string) => {
    // URL-only — the marketFromUrl effect syncs the query and fetches once.
    router.replace(
      pathWithMarket("/conversion", searchParams, parseMarketFilter(value)),
      { scroll: false },
    );
  };

  // Handle pagination
  const handlePageChange = (newPage: number) => {
    const newQuery = { ...query, page: newPage };
    setQuery(newQuery);
    fetchOffers(newQuery);
  };

  // Format date as dd/mm/yyyy HH:mm:ss
  const formatDate = (dateString: string) => formatDateTime(dateString);

  // Format price as "<amount> <CODE>" (suffix code, 2 decimals)
  const formatPrice = (price?: number, currency?: string) =>
    formatMoney(price, currency || "USD", { decimals: 2 });

  const hasNextPage = pagination.page < pagination.totalPages;
  const hasPrevPage = pagination.page > 1;

  const handleUpdateConversion = async () => {
    if (!conversionId) {
      alert("Please enter a conversion ID");
      return;
    }
    try {
      const response = await client.patch(
        `/admin/update-conversion/${conversionId}`,
        {},
      );
      if (response.status === 200) {
        alert("Conversion updated successfully");
        fetchOffers();
      }
    } catch (err) {
      devError("Failed to update conversion:", err);
    }
  };

  /**
   * Re-fetch one conversion from the affiliate network.
   *
   * This is what PATCH /admin/update-conversion/:id has always done — the
   * handler takes no @Body(), so the { conversion_status } this used to send
   * was discarded. Named and labelled for the real behaviour now; no body is
   * sent, so nothing can look like it is being set.
   */
  /**
   * Release an `unmatched_attribution` quarantine after review (#1874).
   *
   * NOT the control the comment below warns about. That one claimed to SET a
   * status and silently ran a provider re-pull. This calls a dedicated
   * endpoint that restores the status the row already carried BEFORE the
   * attribution guard quarantined it (`raw.original_conversion_status`) — an
   * operator cannot choose the outcome, only whether to release.
   *
   * The server refuses anything it should not move: a different quarantine
   * reason, a row already released, and — the case this exists to respect —
   * an original status the network had rejected, reversed, cancelled or
   * declined. A refusal returns 200 with `released: false` and a reason, so
   * the operator is told which rule applied rather than seeing a generic
   * failure.
   */
  const handleReleaseQuarantine = async (conversionId: number) => {
    setUpdatingStatusId(conversionId);
    try {
      const { data } = await client.post(
        "/admin/release-quarantined-conversion",
        { conversion_id: String(conversionId) },
      );
      if (data?.released === true) {
        toast.success(
          `Released — status restored to ${conversionStatusLabel(
            data.restored_status,
          )}.`,
        );
      } else {
        // Surface the exact rule. `original_status_not_releasable` means the
        // network had already rejected this conversion; releasing it would
        // resurrect a rejected row into a payable state.
        toast.error(`Not released: ${data?.reason ?? "refused"}`);
      }
      fetchOffers();
    } catch (err) {
      devError("Failed to release quarantined conversion:", err);
      toast.error("Release failed. The conversion was not changed.");
    } finally {
      setUpdatingStatusId(null);
    }
  };

  const handleResyncFromProvider = async (conversionId: number) => {
    setUpdatingStatusId(conversionId);
    try {
      await client.patch(`/admin/update-conversion/${conversionId}`);
      fetchOffers();
    } catch (err) {
      devError("Failed to re-sync conversion from provider:", err);
    } finally {
      setUpdatingStatusId(null);
    }
  };
  return (
    <div className="min-w-0 overflow-hidden rounded-2xl border border-gray-200 bg-white dark:border-gray-800 dark:bg-white/[0.03]">
      {/* View conversion & user data modal */}
      <Modal
        isOpen={!!viewConversion}
        onClose={() => setViewConversion(null)}
        isFullscreen
        // Owner, 2026-09-05: keeps the menu bar and the header on screen.
        fillsContentArea
        showCloseButton={false}
        className="p-0"
      >
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden p-5 sm:p-6 md:p-8">
          <div className="mb-4 flex w-full shrink-0 flex-wrap items-center justify-between gap-3 border-b border-gray-200 pb-4 dark:border-gray-800">
            <div className="min-w-0">
              <h4 className="text-base font-semibold text-gray-900 dark:text-white">
                Conversion & user data
              </h4>
            </div>
            <div className="flex shrink-0 items-center gap-3">
              <button
                type="button"
                onClick={() => setViewConversion(null)}
                className="rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 dark:border-gray-600 dark:bg-white/[0.03] dark:text-gray-200 dark:hover:bg-gray-700"
              >
                Close
              </button>
            </div>
          </div>
          {viewConversion && (
            <div className="mt-4 min-h-0 flex-1 space-y-4 overflow-y-auto pb-4">
              <section className="rounded-lg border border-gray-200 bg-gray-50/80 p-3 dark:border-gray-600 dark:bg-white/[0.02]">
                <h5 className="text-xs font-semibold tracking-wide text-gray-500 uppercase dark:text-gray-400">
                  Conversion
                </h5>
                <dl className="mt-2 space-y-1.5 text-sm">
                  <div className="flex justify-between gap-4">
                    <dt className="text-gray-500 dark:text-gray-400">ID</dt>
                    <dd className="font-medium text-gray-900 dark:text-gray-100">
                      {viewConversion.conversion_id}
                    </dd>
                  </div>
                  <div className="flex justify-between gap-4">
                    <dt className="text-gray-500 dark:text-gray-400">Offer</dt>
                    <dd className="font-medium text-gray-900 dark:text-gray-100">
                      {viewConversion.offer_name}
                    </dd>
                  </div>
                  <div className="flex justify-between gap-4">
                    <dt className="text-gray-500 dark:text-gray-400">
                      Sale amount
                    </dt>
                    <dd className="font-medium text-gray-900 dark:text-gray-100">
                      {formatPrice(
                        Number(viewConversion.sale_amount),
                        viewConversion.currency,
                      )}
                    </dd>
                  </div>
                  <div className="flex justify-between gap-4">
                    <dt className="text-gray-500 dark:text-gray-400">Payout</dt>
                    <dd className="font-medium text-gray-900 dark:text-gray-100">
                      {formatPrice(
                        Number(viewConversion.payout),
                        viewConversion.currency,
                      )}
                    </dd>
                  </div>
                  <div className="flex justify-between gap-4">
                    <dt className="text-gray-500 dark:text-gray-400">Status</dt>
                    <dd className="font-medium text-gray-900 capitalize dark:text-gray-100">
                      {viewConversion.conversion_status}
                    </dd>
                  </div>
                  <div className="flex justify-between gap-4">
                    <dt className="text-gray-500 dark:text-gray-400">Date</dt>
                    <dd className="font-medium text-gray-900 dark:text-gray-100">
                      {formatDate(
                        viewConversion.datetime_conversion?.toString(),
                      )}
                    </dd>
                  </div>
                  <div className="flex justify-between gap-4">
                    <dt className="text-gray-500 dark:text-gray-400">Market</dt>
                    <dd className="font-medium text-gray-900 dark:text-gray-100">
                      {marketCellLabel(viewConversion.market)}
                    </dd>
                  </div>
                  {hasIngestFxPin(viewConversion) ? (
                    <div className="border-t border-gray-200 pt-2 dark:border-gray-600">
                      <dt className="text-xs text-gray-500 dark:text-gray-400">
                        Ingest FX
                      </dt>
                      <dd className="mt-1 space-y-1 text-sm text-gray-900 dark:text-gray-100">
                        {viewConversion.original_currency?.trim() ? (
                          <div className="flex justify-between gap-4">
                            <span className="text-gray-500 dark:text-gray-400">
                              Original currency
                            </span>
                            <span className="font-medium">
                              {viewConversion.original_currency.trim()}
                            </span>
                          </div>
                        ) : null}
                        {formatIngestFxRate(viewConversion.ingest_fx_rate) ? (
                          <div className="flex justify-between gap-4">
                            <span className="text-gray-500 dark:text-gray-400">
                              Rate to USD
                            </span>
                            <span className="font-medium">
                              {formatIngestFxRate(
                                viewConversion.ingest_fx_rate,
                              )}
                            </span>
                          </div>
                        ) : null}
                        {viewConversion.original_payout != null ? (
                          <div className="flex justify-between gap-4">
                            <span className="text-gray-500 dark:text-gray-400">
                              Original payout
                            </span>
                            <span className="font-medium">
                              {formatPrice(
                                Number(viewConversion.original_payout),
                                viewConversion.original_currency || "USD",
                              )}
                            </span>
                          </div>
                        ) : null}
                        {viewConversion.ingest_fx_at ? (
                          <div className="flex justify-between gap-4">
                            <span className="text-gray-500 dark:text-gray-400">
                              Pinned at
                            </span>
                            <span className="font-medium">
                              {formatDate(String(viewConversion.ingest_fx_at))}
                            </span>
                          </div>
                        ) : null}
                      </dd>
                    </div>
                  ) : null}
                  {(viewConversion.adv_sub1 || viewConversion.adv_sub2) && (
                    <div className="border-t border-gray-200 pt-2 dark:border-gray-600">
                      <dt className="text-xs text-gray-500 dark:text-gray-400">
                        Detail (adv_sub)
                      </dt>
                      <dd className="mt-1 text-xs text-gray-700 dark:text-gray-300">
                        {[
                          viewConversion.adv_sub1,
                          viewConversion.adv_sub2,
                          viewConversion.adv_sub3,
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </dd>
                    </div>
                  )}
                  {viewConversion.remark && (
                    <div className="border-t border-gray-200 pt-2 dark:border-gray-600">
                      <dt className="text-xs text-gray-500 dark:text-gray-400">
                        Remark
                      </dt>
                      <dd className="mt-1 text-sm text-gray-700 dark:text-gray-300">
                        {viewConversion.remark}
                      </dd>
                    </div>
                  )}
                </dl>
              </section>
              <section className="rounded-lg border border-gray-200 bg-gray-50/80 p-3 dark:border-gray-600 dark:bg-white/[0.02]">
                <h5 className="text-xs font-semibold tracking-wide text-gray-500 uppercase dark:text-gray-400">
                  User
                </h5>
                <dl className="mt-2 space-y-1.5 text-sm">
                  <div className="flex justify-between gap-4">
                    <dt className="text-gray-500 dark:text-gray-400">
                      User ID
                    </dt>
                    <dd className="font-medium break-all text-gray-900 dark:text-gray-100">
                      {viewConversion.aff_sub1 ??
                        viewConversion.user?._id ??
                        "—"}
                    </dd>
                  </div>
                  <div className="flex justify-between gap-4">
                    <dt className="text-gray-500 dark:text-gray-400">
                      Username
                    </dt>
                    <dd className="font-medium text-gray-900 dark:text-gray-100">
                      {viewConversion.user?.username ?? "—"}
                    </dd>
                  </div>
                  <div className="flex justify-between gap-4">
                    <dt className="text-gray-500 dark:text-gray-400">Email</dt>
                    <dd className="font-medium break-all text-gray-900 dark:text-gray-100">
                      {viewConversion.user?.email ?? "—"}
                    </dd>
                  </div>
                  {viewConversion.user?.address && (
                    <div className="flex justify-between gap-4">
                      <dt className="text-gray-500 dark:text-gray-400">
                        Address
                      </dt>
                      <dd className="text-xs font-medium break-all text-gray-900 dark:text-gray-100">
                        {viewConversion.user.address}
                      </dd>
                    </div>
                  )}
                </dl>
                {(viewConversion.aff_sub1 ?? viewConversion.user?._id) && (
                  <div className="mt-3 border-t border-gray-200 pt-3 dark:border-gray-600">
                    <button
                      type="button"
                      onClick={() => {
                        const userId =
                          viewConversion.aff_sub1 ??
                          viewConversion.user?._id ??
                          "";
                        setViewConversion(null);
                        router.push(
                          `/users?search=${encodeURIComponent(userId)}`,
                        );
                      }}
                      className="border-brand-500 bg-brand-500 hover:bg-brand-600 dark:border-brand-500 dark:bg-brand-500 dark:hover:bg-brand-600 inline-flex items-center gap-2 rounded-lg border px-3 py-1.5 text-sm font-medium text-white"
                    >
                      <svg
                        className="h-4 w-4 shrink-0"
                        fill="none"
                        stroke="currentColor"
                        viewBox="0 0 24 24"
                        aria-hidden
                      >
                        <path
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          strokeWidth={2}
                          d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z"
                        />
                      </svg>
                      View user info
                    </button>
                  </div>
                )}
              </section>
            </div>
          )}
        </div>
      </Modal>

      {/* Header + tools — two jobs: filter table vs sync from partner */}
      <div className="space-y-5 px-4 py-4 sm:px-6 sm:py-5">
        <div className="flex min-w-0 flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0">
            <h3 className="text-lg font-semibold tracking-tight text-gray-900 dark:text-white">
              Conversion list
            </h3>
            <p className="mt-0.5 text-sm text-gray-500 dark:text-gray-400">
              Left: shrink the table. Right: pull fresh data for specific IDs.
            </p>
          </div>
          <div
            className="flex shrink-0 items-baseline gap-2 rounded-xl border border-gray-200 bg-gray-50 px-4 py-2.5 dark:border-gray-800 dark:bg-white/[0.02]"
            title="Rows matching current filters"
          >
            <span className="text-2xl font-semibold text-gray-900 tabular-nums dark:text-white">
              {pagination.total}
            </span>
            <span className="text-xs font-medium tracking-wide text-gray-500 uppercase dark:text-gray-400">
              rows
            </span>
          </div>
        </div>

        <div className="grid min-w-0 gap-4 lg:grid-cols-2">
          {/* A — Filter (only affects the list below) */}
          <section className="rounded-xl border border-l-4 border-gray-200 border-l-gray-400 bg-gray-50/90 p-4 pl-5 dark:border-gray-800 dark:border-l-gray-500 dark:bg-white/[0.02]">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <h4 className="text-sm font-semibold text-gray-900 dark:text-white">
                  Filter
                </h4>
                <p className="mt-0.5 text-xs text-gray-600 dark:text-gray-400">
                  Narrows the table only — nothing is saved until you use sync
                  on the right.
                </p>
              </div>
              <span className="rounded-md bg-white px-2 py-0.5 text-[10px] font-bold tracking-wider text-gray-500 uppercase ring-1 ring-gray-200 dark:bg-white/[0.03] dark:text-gray-400 dark:ring-gray-600">
                List
              </span>
            </div>

            <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 sm:items-end lg:grid-cols-12">
              <div className="sm:col-span-1 lg:col-span-3">
                <label
                  htmlFor="conversion-search-key"
                  className="mb-1.5 block text-xs font-medium text-gray-600 dark:text-gray-300"
                >
                  Column
                </label>
                <select
                  id="conversion-search-key"
                  onChange={(e) => handleFilterKey(e.target.value)}
                  value={query.key}
                  className="shadow-theme-xs h-11 w-full min-w-0 rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm text-gray-800 dark:border-gray-600 dark:bg-gray-900 dark:text-white/90"
                >
                  <option value="aff_sub1">User Id</option>
                  <option value="conversion_id">Conversion Id</option>
                  <option value="adv_sub1">Order Id 1</option>
                  <option value="adv_sub2">Order Id 2</option>
                  <option value="adv_sub3">Order Id 3</option>
                  <option value="adv_sub4">Order Id 4</option>
                </select>
              </div>
              <div className="sm:col-span-1 lg:col-span-5">
                <label
                  htmlFor="conversion-search-value"
                  className="mb-1.5 block text-xs font-medium text-gray-600 dark:text-gray-300"
                >
                  Contains
                </label>
                <input
                  id="conversion-search-value"
                  type="search"
                  enterKeyHint="search"
                  autoComplete="off"
                  placeholder="Type to filter…"
                  value={query.search}
                  onChange={(e) => handleSearch(e.target.value)}
                  className="shadow-theme-xs focus:ring-brand-500/20 dark:focus:ring-brand-400/30 h-11 w-full min-w-0 rounded-lg border border-gray-200 bg-white px-4 py-2.5 text-base text-gray-800 placeholder:text-gray-400 focus:ring-3 focus:outline-hidden sm:text-sm dark:border-gray-600 dark:bg-gray-900 dark:text-white dark:placeholder:text-gray-500"
                />
              </div>
              {/*
                Four controls now. `lg` spans stay exact (3+5+2+2 = 12) and
                each takes one `sm` column so the 2-column tablet track fills
                as [Column | Contains] then [Status | Market] with no hole.
              */}
              <div className="sm:col-span-1 lg:col-span-2">
                <label
                  htmlFor="conversion-status-filter"
                  className="mb-1.5 block text-xs font-medium text-gray-600 dark:text-gray-300"
                >
                  Status
                </label>
                <select
                  id="conversion-status-filter"
                  value={query.status ?? ""}
                  onChange={(e) => handleFilterStatus(e.target.value)}
                  className="shadow-theme-xs h-11 w-full rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm text-gray-800 dark:border-gray-600 dark:bg-gray-900 dark:text-white/90"
                >
                  <option value="">All statuses</option>
                  <option value="approved">Approved</option>
                  <option value="pending">Pending</option>
                  <option value="rejected">Rejected</option>
                  <option value="paid">Paid</option>
                  <option value="yet to consume">Yet to consumed</option>
                  <option value="invalid">Invalid</option>
                </select>
              </div>
              <div className="sm:col-span-1 lg:col-span-2">
                <label
                  htmlFor="conversion-filter-market"
                  className="mb-1.5 block text-xs font-medium text-gray-600 dark:text-gray-300"
                >
                  Market
                </label>
                <select
                  id="conversion-filter-market"
                  value={query.market ?? ""}
                  onChange={(e) => handleMarketFilter(e.target.value)}
                  className="shadow-theme-xs h-11 w-full min-w-0 rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm text-gray-800 dark:border-gray-600 dark:bg-gray-900 dark:text-white/90"
                >
                  {marketFilterOptions.map((opt) => (
                    <option key={opt.label} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </section>

          {/* B — Partner sync (API action, separate from filtering) */}
          <section className="border-brand-200/80 border-l-brand-500 bg-brand-50/60 dark:border-brand-800/60 dark:border-l-brand-400 dark:bg-brand-950/25 rounded-xl border border-l-4 p-4 pl-5">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <h4 className="text-brand-950 dark:text-brand-50 text-sm font-semibold">
                  Partner sync
                </h4>
                <p className="text-brand-900/85 dark:text-brand-100/85 mt-0.5 text-xs">
                  Calls the affiliate API for these conversion IDs. Multiple
                  IDs: separate with{" "}
                  <kbd className="border-brand-300/80 dark:border-brand-700 rounded border bg-white/80 px-1 font-mono text-[10px] dark:bg-gray-900">
                    |
                  </kbd>{" "}
                  · e.g.{" "}
                  <span className="text-brand-950 dark:text-brand-100 font-mono text-[11px]">
                    670041412|671101377
                  </span>
                </p>
              </div>
              <span className="bg-brand-500 rounded-md px-2 py-0.5 text-[10px] font-bold tracking-wider text-white uppercase">
                Action
              </span>
            </div>
            <div className="mt-4 flex flex-col gap-2 sm:flex-row sm:items-stretch">
              <input
                id="conversion-bulk-update-id"
                type="text"
                aria-label="Conversion id or ids"
                placeholder="670041412 or 670041412|671101377"
                value={conversionId}
                onChange={(e) => setConversionId(e.target.value)}
                className="shadow-theme-xs focus:ring-brand-500/25 h-11 min-h-[44px] w-full min-w-0 flex-1 rounded-lg border border-gray-200 bg-white px-4 py-2.5 text-base text-gray-800 placeholder:text-gray-400 focus:ring-3 focus:outline-hidden sm:text-sm dark:border-gray-600 dark:bg-gray-900 dark:text-white dark:placeholder:text-gray-500"
              />
              <button
                type="button"
                onClick={handleUpdateConversion}
                className="border-brand-500 bg-brand-500 hover:bg-brand-600 dark:border-brand-500 dark:bg-brand-500 dark:hover:bg-brand-600 h-11 min-h-[44px] shrink-0 rounded-lg border px-5 text-sm font-semibold text-white"
              >
                Sync now
              </button>
            </div>
          </section>
        </div>
      </div>
      {/* Content */}
      <div className="border-t border-gray-100 p-4 sm:p-6 dark:border-gray-800 dark:bg-white/[0.02]">
        {error && (
          <div className="mb-4 rounded-lg border border-red-300 bg-red-100 p-3 text-red-700 dark:border-red-700 dark:bg-red-900/20 dark:text-red-400">
            {error}
            <button
              onClick={clearError}
              className="ml-2 text-red-800 hover:text-red-900 dark:text-red-400 dark:hover:text-red-300"
            >
              ×
            </button>
          </div>
        )}

        {loading && (
          <div className="flex items-center justify-center py-8">
            <div className="border-t-brand-500 dark:border-t-brand-400 h-8 w-8 animate-spin rounded-full border-2 border-gray-200 dark:border-gray-800"></div>
            <span className="ml-2 text-sm text-gray-600 dark:text-gray-400">
              Loading offers...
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
                      <span className="text-sm text-gray-800 dark:text-gray-200">
                        {conversionStatusLabel(list.conversion_status)}
                      </span>
                    }
                    facts={[
                      {
                        label: "Payout",
                        value: formatPrice(Number(list.payout), list.currency),
                      },
                      {
                        label: "User",
                        value:
                          list?.aff_sub1 ||
                          list?.user?.username ||
                          list?.user?.email ||
                          "N/A",
                      },
                      {
                        label: "Market",
                        value: marketCellLabel(list.market),
                      },
                    ]}
                    onClick={() => {
                      setOpenActionsId(null);
                      setViewConversion(list);
                    }}
                    actions={
                      <div
                        ref={
                          openActionsId === String(list.conversion_id)
                            ? actionsDropdownRef
                            : undefined
                        }
                        className="relative inline-block"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            const id = String(list.conversion_id);
                            setOpenActionsId((prev) =>
                              prev === id ? null : id,
                            );
                          }}
                          className="inline-flex min-h-[2rem] items-center justify-center gap-1 rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-sm font-medium text-gray-700 shadow-sm hover:bg-gray-50 dark:border-gray-600 dark:bg-white/[0.03] dark:text-gray-200 dark:hover:bg-gray-700"
                          aria-expanded={
                            openActionsId === String(list.conversion_id)
                          }
                          aria-haspopup="true"
                        >
                          Actions
                        </button>
                        {openActionsId === String(list.conversion_id) && (
                          <div
                            className="absolute top-full right-0 z-50 mt-1 max-w-[min(18rem,calc(100vw-1.5rem))] min-w-[10rem] rounded-lg border border-gray-200 bg-white py-1 shadow-lg dark:border-gray-600 dark:bg-white/[0.03]"
                            role="menu"
                          >
                            <button
                              type="button"
                              role="menuitem"
                              onClick={(e) => {
                                e.stopPropagation();
                                setViewConversion(list);
                                setOpenActionsId(null);
                              }}
                              className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-gray-700 hover:bg-gray-100 dark:text-gray-200 dark:hover:bg-gray-700"
                            >
                              View
                            </button>
                            <button
                              type="button"
                              role="menuitem"
                              className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-red-600 hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-900/20"
                            >
                              Delete
                            </button>
                          </div>
                        )}
                      </div>
                    }
                  />
                ))}
              </div>
            ) : null}
            {/* Offers Table */}
            {!cardList ? (
              <div className={ADMIN_TABLE_SCROLL_CLASS}>
                <table className="min-w-full divide-y divide-gray-200 dark:divide-gray-700">
                  <thead className="bg-gray-50 dark:bg-white/[0.02]">
                    <tr>
                      <th className="px-6 py-3 text-left text-xs font-medium tracking-wider text-gray-500 uppercase dark:text-gray-400">
                        #
                      </th>
                      <th className="px-6 py-3 text-left text-xs font-medium tracking-wider text-gray-500 uppercase dark:text-gray-400">
                        ShopName
                      </th>
                      <th className="px-6 py-3 text-left text-xs font-medium tracking-wider text-gray-500 uppercase dark:text-gray-400">
                        Amount
                      </th>
                      <th className="px-6 py-3 text-left text-xs font-medium tracking-wider text-gray-500 uppercase dark:text-gray-400">
                        User
                      </th>
                      <th className="px-6 py-3 text-left text-xs font-medium tracking-wider text-gray-500 uppercase dark:text-gray-400">
                        Detail
                      </th>
                      <th className="px-6 py-3 text-left text-xs font-medium tracking-wider text-gray-500 uppercase dark:text-gray-400">
                        Market
                      </th>
                      <th className="px-6 py-3 text-left text-xs font-medium tracking-wider text-gray-500 uppercase dark:text-gray-400">
                        Status
                      </th>
                      <th className="px-6 py-3 text-left text-xs font-medium tracking-wider text-gray-500 uppercase dark:text-gray-400">
                        Action
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-200 bg-white dark:divide-gray-700 dark:bg-gray-900">
                    {lists?.data?.map((list, index) => (
                      <tr
                        key={list.conversion_id}
                        title="Click row for quick view"
                        className="cursor-pointer hover:bg-gray-50 dark:hover:bg-gray-800"
                        onClick={() => {
                          setOpenActionsId(null);
                          setViewConversion(list);
                        }}
                      >
                        <td className="px-6 py-4 whitespace-nowrap">
                          {index + 1}
                        </td>
                        <td className="px-6 py-4 whitespace-nowrap">
                          <div className="text-sm font-medium text-gray-900 dark:text-gray-100">
                            {list.offer_name} ({list.conversion_id})
                          </div>
                          <div className="text-xs text-gray-500 dark:text-gray-400">
                            <p>
                              date:{" "}
                              {formatDate(list.datetime_conversion?.toString())}
                            </p>
                            <p>
                              created: {formatDate(list.createdAt?.toString())}
                            </p>
                            <p>
                              updated: {formatDate(list.updatedAt?.toString())}
                            </p>
                          </div>
                        </td>
                        <td className="px-6 py-4 whitespace-nowrap">
                          <div className="text-sm font-medium text-gray-900 dark:text-gray-100">
                            sale_amount:{" "}
                            {formatPrice(
                              Number(list.sale_amount),
                              list.currency,
                            )}{" "}
                          </div>
                          <div className="text-sm font-medium text-gray-900 dark:text-gray-100">
                            payout:{" "}
                            {formatPrice(Number(list.payout), list.currency)}
                          </div>
                        </td>
                        <td className="px-6 py-4 whitespace-nowrap">
                          <div className="text-sm font-medium text-gray-900 dark:text-gray-100">
                            {list?.aff_sub1 ||
                              list?.user?.username ||
                              list?.user?.email ||
                              "N/A"}
                          </div>
                        </td>
                        <td className="px-6 py-4 whitespace-nowrap">
                          <div className="text-sm font-medium text-gray-900 dark:text-gray-100">
                            {list.adv_sub1} <br /> {list.adv_sub2} <br />{" "}
                            {list.adv_sub3}
                          </div>
                          <div className="text-xs text-gray-500 dark:text-gray-400">
                            {list.adv_sub4} <br /> {list.adv_sub5}
                          </div>
                        </td>
                        <td className="px-6 py-4 text-sm whitespace-nowrap text-gray-900 dark:text-gray-100">
                          {marketCellLabel(list.market)}
                        </td>
                        {/*
                        This was a status <select>. It did not set the status.

                        `handleStatusChange` PATCHes { conversion_status } to
                        /admin/update-conversion/:id, but that handler takes no
                        @Body() (admin.controller.ts) — the body is discarded and
                        the endpoint runs `syncConversionByConversionId`, a
                        provider re-pull. The API README names it correctly: a
                        "manual conversion sync trigger".

                        So picking "Approved" showed a spinner, refreshed the
                        list, and left the row exactly as the provider reported
                        it — while reading to the operator as a completed
                        approval. On a row quarantined for attribution the
                        re-pull re-quarantines it, so the control was at its most
                        convincing precisely where it was most wrong.

                        Deliberately NOT fixed by making the endpoint honour the
                        body: a member's balance is an aggregation over rows with
                        status approved/paid, so that would turn this dropdown
                        into a pay-a-member control. Whether an operator may
                        approve an unattributed conversion — and thus pay
                        cashback the network never credited us for — is a
                        money-path decision, not a missing decorator.
                      */}
                        <td className="px-6 py-4 whitespace-nowrap">
                          <span className="text-sm text-gray-800 dark:text-gray-200">
                            {conversionStatusLabel(list.conversion_status)}
                          </span>
                          {/*
                          Release control, shown ONLY on a row this endpoint can
                          act on: quarantined for unmatched_attribution, the
                          recorded original is approved/pending, and no reviewed
                          refusal is already stamped (#1874 leftover 10).
                          Rendering it on every row would invite clicking it on
                          quarantines raised for other threats, which the server
                          refuses anyway — but a control that mostly refuses
                          teaches operators to ignore its result.

                          It restores the status the row carried BEFORE the
                          guard fired; the operator chooses whether, never what.
                          `isReleasableOriginalConversionStatus` is duplicated
                          in @/lib/conversionStatus — admin must not import the
                          API package. Honesty test pins both sides.
                        */}
                          {list.conversion_status === "quarantined" &&
                          list.flag_reason === "unmatched_attribution" &&
                          isReleasableOriginalConversionStatus(
                            list.original_conversion_status,
                          ) &&
                          !list.release_refused_reason ? (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                void handleReleaseQuarantine(
                                  list.conversion_id,
                                );
                              }}
                              onMouseDown={(e) => e.stopPropagation()}
                              disabled={updatingStatusId === list.conversion_id}
                              title={
                                list.original_conversion_status
                                  ? `Release this attribution quarantine. Restores the status the network originally reported: ${conversionStatusLabel(
                                      list.original_conversion_status,
                                    )}. Refused if that status was rejected, reversed, cancelled or declined.`
                                  : "Release this attribution quarantine, restoring the status the network originally reported. Refused if that status was rejected, reversed, cancelled or declined."
                              }
                              className="border-warning-300 text-warning-700 hover:bg-warning-50 dark:border-warning-600 dark:text-warning-400 dark:hover:bg-warning-900/20 ml-3 rounded-lg border px-2 py-1 text-xs disabled:opacity-50"
                            >
                              {/*
                              Name the outcome on the control itself. "Release"
                              alone hides that two thirds of the #1874 backlog
                              restore to `approved` — payable immediately —
                              rather than to `pending`.
                            */}
                              {list.original_conversion_status
                                ? `Release → ${conversionStatusLabel(
                                    list.original_conversion_status,
                                  )}`
                                : "Release"}
                            </button>
                          ) : null}
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              void handleResyncFromProvider(list.conversion_id);
                            }}
                            onMouseDown={(e) => e.stopPropagation()}
                            disabled={updatingStatusId === list.conversion_id}
                            title="Re-fetch this conversion from the affiliate network. Does not change the status directly."
                            className="ml-3 rounded-lg border border-gray-200 px-2 py-1 text-xs text-gray-600 hover:bg-gray-50 disabled:opacity-50 dark:border-gray-600 dark:text-gray-300 dark:hover:bg-gray-800"
                          >
                            Re-sync
                          </button>
                          {updatingStatusId === list.conversion_id && (
                            <span className="border-t-brand-500 dark:border-t-brand-400 ml-2 inline-block h-4 w-4 animate-spin rounded-full border-2 border-gray-300 dark:border-gray-600" />
                          )}
                        </td>
                        <td className="relative px-6 py-4 text-sm font-medium whitespace-nowrap">
                          <div
                            ref={
                              openActionsId === String(list.conversion_id)
                                ? actionsDropdownRef
                                : undefined
                            }
                            className="relative inline-block"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                const id = String(list.conversion_id);
                                setOpenActionsId((prev) =>
                                  prev === id ? null : id,
                                );
                              }}
                              className="inline-flex min-h-[2rem] items-center justify-center gap-1 rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-sm font-medium text-gray-700 shadow-sm hover:bg-gray-50 dark:border-gray-600 dark:bg-white/[0.03] dark:text-gray-200 dark:hover:bg-gray-700"
                              aria-expanded={
                                openActionsId === String(list.conversion_id)
                              }
                              aria-haspopup="true"
                            >
                              Actions
                              <svg
                                className="h-4 w-4 shrink-0 text-gray-500 dark:text-gray-400"
                                fill="none"
                                viewBox="0 0 24 24"
                                stroke="currentColor"
                                aria-hidden
                              >
                                <path
                                  strokeLinecap="round"
                                  strokeLinejoin="round"
                                  strokeWidth={2}
                                  d="M19 9l-7 7-7-7"
                                />
                              </svg>
                            </button>
                            {openActionsId === String(list.conversion_id) && (
                              <div
                                className="absolute top-full right-auto left-0 z-50 mt-1 max-w-[min(18rem,calc(100vw-1.5rem))] min-w-[10rem] rounded-lg border border-gray-200 bg-white py-1 shadow-lg sm:right-0 sm:left-auto sm:max-w-none dark:border-gray-600 dark:bg-white/[0.03]"
                                role="menu"
                              >
                                <button
                                  type="button"
                                  role="menuitem"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setViewConversion(list);
                                    setOpenActionsId(null);
                                  }}
                                  className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-gray-700 hover:bg-gray-100 dark:text-gray-200 dark:hover:bg-gray-700"
                                >
                                  View
                                </button>
                                <button
                                  type="button"
                                  role="menuitem"
                                  className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-red-600 hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-900/20"
                                >
                                  Delete
                                </button>
                              </div>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}

            {/* Tags display for debugging */}
            {Number(lists?.pagination.total) > 0 && lists && (
              <div className="mt-4 rounded-lg bg-gray-50 p-3 dark:bg-white/[0.02]">
                <div className="text-xs text-gray-600 dark:text-gray-400">
                  {/* Sample tags: {offers.} */}
                </div>
              </div>
            )}

            {/* Pagination */}
            {pagination.totalPages > 1 && (
              <div className="mt-6 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="text-sm text-gray-500 dark:text-gray-400">
                  Showing {(pagination.page - 1) * pagination.limit + 1} to{" "}
                  {Math.min(
                    pagination.page * pagination.limit,
                    pagination.total,
                  )}{" "}
                  of {pagination.total} results
                </div>
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <button
                    onClick={() => handlePageChange(pagination.page - 1)}
                    disabled={!hasPrevPage}
                    className="rounded border border-gray-300 px-3 py-1.5 text-sm text-gray-700 hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-50 dark:border-gray-600 dark:bg-white/[0.03] dark:text-gray-300 dark:hover:bg-gray-700 dark:disabled:opacity-40"
                  >
                    Previous
                  </button>
                  <span className="px-3 py-1.5 text-sm text-gray-600 dark:text-gray-400">
                    Page {pagination.page} of {pagination.totalPages}
                  </span>
                  <button
                    onClick={() => handlePageChange(pagination.page + 1)}
                    disabled={!hasNextPage}
                    className="rounded border border-gray-300 px-3 py-1.5 text-sm text-gray-700 hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-50 dark:border-gray-600 dark:bg-white/[0.03] dark:text-gray-300 dark:hover:bg-gray-700 dark:disabled:opacity-40"
                  >
                    Next
                  </button>
                </div>
              </div>
            )}

            {Number(lists?.pagination.total) === 0 && !loading && (
              <NoData>No offers found</NoData>
            )}
          </>
        )}
      </div>
    </div>
  );
}
