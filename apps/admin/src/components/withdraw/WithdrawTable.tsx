"use client";

import React, { useState, useEffect, useRef, startTransition } from "react";
import { useApi } from "@/hooks/useApi";
import { formatDateTime } from "@/lib/dateFormat";
import {
  DataWithdrawsList,
  ResponseWithdraws,
  WithdrawQuery,
} from "@/types/api";
import ModalWithdraw from "./ModalWithdraw";
import WithdrawAmountCell from "./WithdrawAmountCell";
import { sumPendingTransfersByCurrency } from "./withdrawAmountBreakdown";
import { formatMoney } from "@/lib/currencyFormat";
import { formatPrice } from "@/utils/helper";
import { useRouter, useSearchParams } from "next/navigation";
import CopyButton from "@/components/ui/CopyButton";
import NoData from "@/components/common/NoData";
import { devError } from "@/lib/devConsole";
import {
  WITHDRAW_STATUS_FILTER_OPTIONS,
  hasInvalidWithdrawStatusParam,
  isSettledWithdrawStatus,
  parseWithdrawStatusFilter,
  withdrawPathWithStatus,
} from "@/lib/withdrawStatusFilter";
import { withdrawWalletLabel } from "@/lib/withdrawRowDisplay";
import {
  hasInvalidMarketParam,
  marketCellLabel,
  parseMarketFilter,
  pathWithMarket,
} from "@/lib/marketFilter";
import { usePermissions } from "@/hooks/usePermissions";
import { useLiveMarketFilterOptions } from "@/hooks/useLiveMarketFilterOptions";
import { canFetchForCountrySet } from "@/lib/rbac";
import type { WithdrawRequestForm } from "./types";
import { ADMIN_TABLE_SCROLL_CLASS } from "@/lib/adminResponsive";
import { AdminListCard } from "@/components/common/AdminListCard";
import { useAdminCardList } from "@/hooks/useAdminCardList";

export default function WithdrawTable() {
  const cardList = useAdminCardList();
  const { loading, error, getWithdraws, clearError } = useApi();
  const { countrySet = "all" } = usePermissions();
  const { options: marketFilterOptions } = useLiveMarketFilterOptions();
  const [openModal, setOpenModal] = useState<DataWithdrawsList | boolean>(
    false,
  );
  const [openActionsId, setOpenActionsId] = useState<string | null>(null);
  const actionsDropdownRef = useRef<HTMLDivElement>(null);
  const router = useRouter();
  const searchParams = useSearchParams();
  const rawStatusParam = searchParams.get("status");
  const statusFromUrl = parseWithdrawStatusFilter(rawStatusParam);
  // #1890 — the market scope lives in the URL for the same reason status does:
  // a filtered view has to be linkable and survive a refresh.
  const rawMarketParam = searchParams.get("market");
  const marketFromUrl = parseMarketFilter(rawMarketParam);
  const [form, setForm] = useState<WithdrawRequestForm>({
    file: null,
    id: "",
    status: "",
  });
  const [lists, setLists] = useState<ResponseWithdraws>();
  const [pendingLists, setPendingLists] = useState<ResponseWithdraws>();
  const [pagination, setPagination] = useState({
    page: 1,
    limit: 10,
    total: 0,
    totalPages: 1,
  });

  const [query, setQuery] = useState<WithdrawQuery>(() => ({
    search: "",
    limit: 10,
    page: 1,
    status: statusFromUrl,
    method: undefined,
    market: marketFromUrl,
  }));

  const METHOD_FILTER_OPTIONS = [
    { value: "", label: "All methods" },
    { value: "bank_transfer", label: "Bank transfer" },
    { value: "web3", label: "Web3 / Crypto" },
  ] as const;

  // Guards: ignore out-of-order responses; debounce free-text search.
  const reqIdRef = useRef(0);
  const searchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  /**
   * The Pending queue is shown in full, unpaged — it is the operator's work
   * list, and it empties as they clear it.
   *
   * 100 because that is the largest page the API will actually serve
   * (`getWithdrawAll` clamps `limit`); asking for more just gets 100 back with
   * `pagination.limit` quietly rewritten, so a bigger number here would only
   * make this file disagree with the server about what it received.
   *
   * Whether rows were dropped is NEVER inferred from this constant — see
   * `pendingTruncated`, which compares what arrived against the server's total.
   */
  const PENDING_QUEUE_LIMIT = 100;

  const fetchOffers = async (newQuery?: WithdrawQuery) => {
    if (!canFetchForCountrySet(countrySet)) {
      setLists({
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
      const response = await getWithdraws({
        ...queryToUse,
        // The handled table is this list minus the queue above it. Only when no
        // exact status is chosen: with one picked, the operator asked for that
        // status specifically and the API ignores the exclusion anyway.
        excludeStatus: queryToUse.status ? undefined : "pending",
      });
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
        devError("Failed to fetch withdraws:", err);
    }
  };

  /**
   * Pending queue — its own request, deliberately NOT sharing `query.status`
   * or `query.page`: this table is pending-by-definition and unpaged. Search,
   * method and market still narrow it, so both tables answer the same question
   * about the same slice of data.
   */
  const pendingReqIdRef = useRef(0);
  const fetchPending = async (newQuery?: WithdrawQuery) => {
    if (!canFetchForCountrySet(countrySet)) {
      setPendingLists({
        data: [],
        pagination: {
          page: 1,
          limit: PENDING_QUEUE_LIMIT,
          total: 0,
          totalPages: 0,
        },
      });
      return;
    }
    const reqId = ++pendingReqIdRef.current;
    try {
      const queryToUse = newQuery || query;
      const response = await getWithdraws({
        search: queryToUse.search,
        method: queryToUse.method,
        market: queryToUse.market,
        status: "pending",
        page: 1,
        limit: PENDING_QUEUE_LIMIT,
      });
      if (reqId !== pendingReqIdRef.current) return;
      setPendingLists(response);
    } catch (err) {
      if (reqId === pendingReqIdRef.current)
        devError("Failed to fetch pending withdraws:", err);
    }
  };

  // Strip unknown ?status= tokens so the address bar matches the filter.
  useEffect(() => {
    if (!hasInvalidWithdrawStatusParam(rawStatusParam)) return;
    router.replace(withdrawPathWithStatus(searchParams, undefined), {
      scroll: false,
    });
  }, [rawStatusParam, router, searchParams]);

  // Same rule for ?market=. `parseMarketFilter` already drops an unlaunched
  // value from the query, but leaving the token in the address bar shows an
  // UNFILTERED table under a URL that claims `?market=SG` — and copying that
  // link hands the claim to the next operator.
  useEffect(() => {
    if (!hasInvalidMarketParam(rawMarketParam)) return;
    router.replace(pathWithMarket("/withdraw", searchParams, undefined), {
      scroll: false,
    });
  }, [rawMarketParam, router, searchParams]);

  // Keep query.status aligned with the URL during render (React-recommended
  // "adjusting state when a prop changes" — avoids setState-in-effect lint).
  const [prevStatusFromUrl, setPrevStatusFromUrl] = useState(statusFromUrl);
  if (statusFromUrl !== prevStatusFromUrl) {
    setPrevStatusFromUrl(statusFromUrl);
    setQuery((prev) => ({ ...prev, page: 1, status: statusFromUrl }));
  }
  const [prevMarketFromUrl, setPrevMarketFromUrl] = useState(marketFromUrl);
  if (marketFromUrl !== prevMarketFromUrl) {
    setPrevMarketFromUrl(marketFromUrl);
    setQuery((prev) => ({ ...prev, page: 1, market: marketFromUrl }));
  }

  // Initial load (status already taken from the URL in useState).
  useEffect(() => {
    startTransition(() => {
      void fetchOffers(query);
      void fetchPending(query);
    });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // URL is the source of truth for status (dashboard deep-links, back/forward,
  // Status dropdown → router.replace). Fetch only here when status changes —
  // never also from handleStatusFilter (avoids dual-fetch / loading flicker).
  const skipStatusFetchOnMount = useRef(true);
  useEffect(() => {
    if (skipStatusFetchOnMount.current) {
      skipStatusFetchOnMount.current = false;
      return;
    }
    startTransition(() => {
      void fetchOffers({
        ...query,
        page: 1,
        status: statusFromUrl,
        market: marketFromUrl,
      });
      void fetchPending({ ...query, market: marketFromUrl });
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- URL filters only
  }, [statusFromUrl, marketFromUrl]);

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
    searchTimerRef.current = setTimeout(() => {
      void fetchOffers(newQuery);
      void fetchPending(newQuery);
    }, 300);
  };

  useEffect(() => {
    return () => {
      if (searchTimerRef.current) clearTimeout(searchTimerRef.current);
    };
  }, []);

  const handleStatusFilter = (value: string) => {
    // URL-only — the statusFromUrl effect syncs query + fetches exactly once.
    router.replace(
      withdrawPathWithStatus(searchParams, parseWithdrawStatusFilter(value)),
      { scroll: false },
    );
  };

  const handleMarketFilter = (value: string) => {
    // URL-only, exactly like status — the marketFromUrl effect syncs query and
    // fetches once. Fetching here too would double-fetch and flicker.
    router.replace(
      pathWithMarket("/withdraw", searchParams, parseMarketFilter(value)),
      { scroll: false },
    );
  };

  const handleMethodFilter = (value: string) => {
    const newQuery: WithdrawQuery = {
      ...query,
      page: 1,
      method: value ? value : undefined,
    };
    setQuery(newQuery);
    void fetchOffers(newQuery);
    void fetchPending(newQuery);
  };

  // Handle pagination
  const handlePageChange = (newPage: number) => {
    const newQuery = { ...query, page: newPage };
    setQuery(newQuery);
    void fetchOffers(newQuery);
  };

  // Format date as dd/mm/yyyy HH:mm:ss
  const formatDate = (dateString: string) => formatDateTime(dateString);

  const hasNextPage = pagination.page < pagination.totalPages;
  const hasPrevPage = pagination.page > 1;

  // The server's total for the pending query, not the rendered row count.
  const pendingCount = pendingLists?.pagination.total ?? 0;
  const pendingShown = pendingLists?.data?.length ?? 0;
  // Compare what ARRIVED against the total, never `pendingShown` against
  // PENDING_QUEUE_LIMIT: the API clamps `limit` server-side, so a request for
  // more rows comes back short with no error. Deriving this from the constant
  // let 100-of-139 rows render while the notice stayed silent — the truncation
  // was invisible precisely because the client trusted its own number.
  const pendingTruncated = pendingCount > pendingShown;
  const pendingTransferSums = sumPendingTransfersByCurrency(
    pendingLists?.data ?? [],
  );

  const statusBadgeClass = (status: string) => {
    const s = (status || "").trim().toLowerCase();
    // #1351: `approved` and `paid` are both settled payouts, and `completed` is
    // the legacy spelling of the same thing. Only `approved` was green here, so
    // a correctly settled mark-paid payout rendered in the gray unknown-status
    // badge, sitting next to green rows — it read to an operator as "something
    // is wrong with this row" when nothing was.
    if (isSettledWithdrawStatus(s))
      return "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200";
    if (s === "pending")
      return "bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200";
    if (s === "awaiting_payout_details")
      return "bg-orange-100 text-orange-800 dark:bg-orange-900/40 dark:text-orange-200";
    if (s === "rejected")
      return "bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-200";
    // Genuinely unrecognised values keep the neutral badge: an unknown status
    // must never borrow the colour of a settled payout.
    return "bg-gray-100 text-gray-800 dark:bg-white/[0.02] dark:text-gray-200";
  };

  // One <table> body, rendered twice: once for the standalone Pending queue
  // and once for everything already handled. A plain render function, NOT a
  // nested component — a component defined here would get a fresh identity on
  // every parent render and remount both tables (losing the open row menu).
  const openWithdrawRow = (list: DataWithdrawsList) => {
    setOpenActionsId(null);
    setOpenModal(list);
    setForm({
      id: list._id,
      file: null,
      status: list.status,
      rejection_reason: "",
      payout_correction_fields: list.payout_correction_fields ?? [],
      payout_correction_note: list.payout_correction_note ?? "",
    });
  };

  const withdrawRowActions = (list: DataWithdrawsList) => (
    <div
      ref={openActionsId === list._id ? actionsDropdownRef : undefined}
      className="relative inline-block"
      onClick={(e) => e.stopPropagation()}
    >
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          setOpenActionsId((id) => (id === list._id ? null : list._id));
        }}
        className="inline-flex min-h-[2rem] items-center justify-center gap-1 rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-sm font-medium text-gray-700 shadow-sm hover:bg-gray-50 dark:border-gray-600 dark:bg-white/[0.03] dark:text-gray-200 dark:hover:bg-gray-700"
        aria-expanded={openActionsId === list._id}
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
      {openActionsId === list._id && (
        <div
          className="absolute top-full right-auto left-0 z-50 mt-1 max-w-[min(18rem,calc(100vw-1.5rem))] min-w-[10rem] rounded-lg border border-gray-200 bg-white py-1 shadow-lg sm:right-0 sm:left-auto sm:max-w-none dark:border-gray-600 dark:bg-white/[0.03]"
          role="menu"
        >
          <button
            type="button"
            role="menuitem"
            onClick={(e) => {
              e.stopPropagation();
              openWithdrawRow(list);
            }}
            className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-gray-700 hover:bg-gray-100 dark:text-gray-200 dark:hover:bg-gray-700"
          >
            {list.status === "pending" ||
            list.status === "awaiting_payout_details"
              ? "Update"
              : "View"}
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={(e) => {
              e.stopPropagation();
              router.push(`/withdraw/${list.user_id?._id}?from=withdraw`);
              setOpenActionsId(null);
            }}
            className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-gray-700 hover:bg-gray-100 dark:text-gray-200 dark:hover:bg-gray-700"
          >
            User withdrawal history
          </button>
        </div>
      )}
    </div>
  );

  const renderRowsCards = (rows: DataWithdrawsList[] | undefined) => (
    <div className="flex flex-col gap-3">
      {rows?.map((list) => (
        <AdminListCard
          key={list._id}
          title={list.user_id?.username || "N/A"}
          subtitle={list.user_id?.email || "N/A"}
          status={
            <span
              className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-semibold capitalize ${statusBadgeClass(list.status)}`}
            >
              {list.status || "—"}
            </span>
          }
          facts={[
            {
              label: "Amount / transfer",
              value: <WithdrawAmountCell row={list} />,
            },
            {
              label: "Method",
              value:
                list.method === "web3"
                  ? list.address || "N/A"
                  : [list.bank_name, list.account_number]
                      .filter(Boolean)
                      .join(" · ") || "N/A",
            },
            { label: "Market", value: marketCellLabel(list.market) },
            {
              label: "Created",
              value: formatDate(list.createdAt.toString()),
            },
          ]}
          onClick={() => openWithdrawRow(list)}
          actions={withdrawRowActions(list)}
        />
      ))}
    </div>
  );

  const renderRowsTable = (
    rows: DataWithdrawsList[] | undefined,
    /**
     * The Pending queue is scanned to DECIDE — who, how much, which account.
     * Currency, ORDER and Conversion IDs are reconciliation detail that belongs
     * to a request already dealt with, so they are dropped there to keep each
     * row short. The handled table keeps them: that is where they are read.
     *
     * Nothing is lost either way — the row opens the full detail view on click.
     */
    {
      showReconciliationDetail = true,
    }: { showReconciliationDetail?: boolean } = {},
  ) => (
    <div className={ADMIN_TABLE_SCROLL_CLASS}>
      <table className="min-w-full divide-y divide-gray-200 dark:divide-gray-700">
        <thead className="bg-gray-50 dark:bg-white/[0.02]">
          <tr>
            <th className="px-6 py-3 text-left text-xs font-medium tracking-wider text-gray-500 uppercase dark:text-gray-400">
              #
            </th>
            {/* Detail = the request itself (rail, age, reconciliation trail).
                Method = the destination (account/wallet + market). Detail leads
                so a row reads request-then-destination; the cells below are
                ordered to match.

                Detail is pinned to a fixed width so the column is identical in
                both tables. Left to size itself it followed its content, and the
                handled table's long "Conversion IDs" line pushed it ~100px wider
                than the queue's — two tables one above the other, misaligned. */}
            <th className="w-56 px-6 py-3 text-left text-xs font-medium tracking-wider text-gray-500 uppercase dark:text-gray-400">
              Detail
            </th>
            <th className="px-6 py-3 text-left text-xs font-medium tracking-wider text-gray-500 uppercase dark:text-gray-400">
              Method
            </th>
            <th className="px-6 py-3 text-left text-xs font-medium tracking-wider text-gray-500 uppercase dark:text-gray-400">
              Amount / transfer
            </th>
            <th className="px-6 py-3 text-left text-xs font-medium tracking-wider text-gray-500 uppercase dark:text-gray-400">
              User
            </th>
            <th className="px-6 py-3 text-left text-xs font-medium tracking-wider text-gray-500 uppercase dark:text-gray-400">
              Status
            </th>
            <th className="px-6 py-3 text-left text-xs font-medium tracking-wider text-gray-500 uppercase dark:text-gray-400">
              Actions
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-gray-200 bg-white dark:divide-gray-700 dark:bg-gray-900">
          {rows?.map((list, index) => (
            <tr
              key={list._id}
              title="Click row for quick view"
              className="cursor-pointer hover:bg-gray-50 dark:hover:bg-gray-800"
              onClick={() => openWithdrawRow(list)}
            >
              <td className="px-6 py-4 whitespace-nowrap">{index + 1}</td>
              {/* DETAIL — everything about the REQUEST rather than its
                  destination: which rail, when it arrived, and (once handled)
                  the reconciliation trail. */}
              <td className="w-56 max-w-56 px-6 py-4 whitespace-nowrap">
                <div className="text-sm text-gray-900 dark:text-gray-100">
                  Method: {list.method || "N/A"}
                </div>
                {showReconciliationDetail && list.currency && (
                  <div className="text-xs text-gray-500 dark:text-gray-400">
                    Currency: {list.currency}
                  </div>
                )}
                {/* Created At stays in both tables: how long someone has been
                    waiting is exactly what the queue is triaged on. */}
                <div className="text-xs text-gray-500 dark:text-gray-400">
                  Created At: {formatDate(list.createdAt.toString())}
                </div>
                {showReconciliationDetail && (
                  <>
                    <div className="text-xs text-gray-500 dark:text-gray-400">
                      ORDER: {withdrawWalletLabel(list?.mycashback_id)}
                    </div>
                    {/* Capped to the COLUMN, not a wider literal: at 300px this
                        line was itself what stretched the column past the
                        queue's.
                        Wraps rather than scrolls — the cell inherits
                        `whitespace-nowrap`, which turned a long id list into a
                        per-cell horizontal scrollbar. Ids you have to drag to
                        read are worse than ids on three lines. */}
                    <div className="max-w-full text-xs break-words whitespace-normal text-gray-500 dark:text-gray-400">
                      {(list.conversion_id?.length ?? 0) > 0
                        ? `Conversion IDs: ${list.conversion_id?.join(", ")}`
                        : "No Conversion IDs"}
                    </div>
                  </>
                )}
              </td>

              {/* METHOD — where the money is going: the destination account (or
                  wallet) and the market it belongs to. Everything an operator
                  checks against the payout itself lives here. */}
              <td className="px-6 py-4 whitespace-nowrap">
                {list.method === "web3" ? (
                  <>
                    <p className="flex flex-wrap items-center gap-1 text-sm text-gray-900 dark:text-gray-100">
                      Address: {list.address || "N/A"}
                      <CopyButton value={list.address?.trim() || "N/A"} />
                    </p>
                    <p className="flex flex-wrap items-center gap-1 text-sm text-gray-900 dark:text-gray-100">
                      Transaction Hash: {list.tx_hash || "N/A"}
                      <CopyButton value={list.tx_hash?.trim() || "N/A"} />
                    </p>
                  </>
                ) : (
                  <>
                    <p className="flex flex-wrap items-center gap-1 text-sm text-gray-900 dark:text-gray-100">
                      Bank Name: {list.bank_name || "N/A"}
                      <CopyButton value={list.bank_name?.trim() || "N/A"} />
                    </p>
                    <p className="flex flex-wrap items-center gap-1 text-sm text-gray-900 dark:text-gray-100">
                      Account Number: {list.account_number || "N/A"}
                      <CopyButton
                        value={list.account_number?.trim() || "N/A"}
                      />
                    </p>
                    <p className="flex flex-wrap items-center gap-1 text-sm text-gray-900 dark:text-gray-100">
                      Account Name: {list.account_name || "N/A"}
                      <CopyButton value={list.account_name?.trim() || "N/A"} />
                    </p>
                  </>
                )}

                {/* Market rides with the destination rather than sitting in its
                    own column: the payout brake is per market, so it is read
                    alongside the account it would pay. */}
                <div className="text-xs text-gray-500 dark:text-gray-400">
                  Market: {marketCellLabel(list.market)}
                </div>
              </td>
              <td className="px-6 py-4 whitespace-nowrap">
                <WithdrawAmountCell row={list} />
              </td>
              <td className="px-6 py-4 whitespace-nowrap">
                <div className="text-sm font-medium text-gray-900 dark:text-gray-100">
                  User: {list.user_id?.username || "N/A"}
                </div>
                <div className="text-sm text-gray-500 dark:text-gray-400">
                  {list.user_id?.email || "N/A"}
                </div>
                <div className="text-sm text-gray-500 dark:text-gray-400">
                  ID: {list.user_id?._id || "N/A"}
                </div>
              </td>
              <td className="px-6 py-4 whitespace-nowrap">
                <span
                  className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-semibold capitalize ${statusBadgeClass(list.status)}`}
                >
                  {list.status || "—"}
                </span>
              </td>
              <td className="relative px-6 py-4 text-sm font-medium whitespace-nowrap">
                {withdrawRowActions(list)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );

  return (
    <div className="rounded-2xl border border-gray-200 bg-white dark:border-gray-800 dark:bg-white/[0.03]">
      {/* Header — title + count, then one “filter & search” card (same scan pattern as Conversion list) */}
      <div className="space-y-5 px-4 py-4 sm:px-6 sm:py-5">
        <div className="flex min-w-0 flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0">
            <h3 className="text-lg font-semibold tracking-tight text-gray-900 dark:text-white">
              Withdrawal requests
            </h3>
            <p className="mt-0.5 text-sm text-gray-500 dark:text-gray-400">
              Status and method narrow the list; search matches text in the rows
              below.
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
              in list
            </span>
          </div>
        </div>

        <section className="rounded-xl border border-l-4 border-gray-200 border-l-gray-400 bg-gray-50/90 p-4 pl-5 dark:border-gray-800 dark:border-l-gray-500 dark:bg-white/[0.02]">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h4 className="text-sm font-semibold text-gray-900 dark:text-white">
                Filter & search
              </h4>
              <p className="mt-0.5 text-xs text-gray-600 dark:text-gray-400">
                Only changes what you see in the table — nothing is saved
                automatically.
              </p>
            </div>
            <span className="rounded-md bg-white px-2 py-0.5 text-[10px] font-bold tracking-wider text-gray-500 uppercase ring-1 ring-gray-200 dark:bg-white/[0.03] dark:text-gray-400 dark:ring-gray-600">
              List
            </span>
          </div>

          {/*
            Four controls over two breakpoints. The `lg` spans are exact
            (3+3+2+4 = 12); the `sm` spans must also land on a multiple of the
            2-column track or the last item wraps and leaves a hole. Search was
            `sm:col-span-2` against a 1-column remainder, so at tablet width the
            Market select sat alone beside an empty cell. Each control now takes
            one `sm` column: [Status | Method] then [Market | Search].
          */}
          <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-12 lg:items-end">
            <div className="sm:col-span-1 lg:col-span-3">
              <label
                htmlFor="withdraw-filter-status"
                className="mb-1.5 block text-xs font-medium text-gray-600 dark:text-gray-300"
              >
                Status
              </label>
              <select
                id="withdraw-filter-status"
                value={query.status ?? ""}
                onChange={(e) => handleStatusFilter(e.target.value)}
                className="shadow-theme-xs h-11 w-full min-w-0 rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm text-gray-800 dark:border-gray-600 dark:bg-gray-900 dark:text-white/90"
              >
                {WITHDRAW_STATUS_FILTER_OPTIONS.map((opt) => (
                  <option key={opt.label} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="sm:col-span-1 lg:col-span-3">
              <label
                htmlFor="withdraw-filter-method"
                className="mb-1.5 block text-xs font-medium text-gray-600 dark:text-gray-300"
              >
                Payout method
              </label>
              <select
                id="withdraw-filter-method"
                value={query.method ?? ""}
                onChange={(e) => handleMethodFilter(e.target.value)}
                className="shadow-theme-xs h-11 w-full min-w-0 rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm text-gray-800 dark:border-gray-600 dark:bg-gray-900 dark:text-white/90"
              >
                {METHOD_FILTER_OPTIONS.map((opt) => (
                  <option key={opt.label} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="sm:col-span-1 lg:col-span-2">
              <label
                htmlFor="withdraw-filter-market"
                className="mb-1.5 block text-xs font-medium text-gray-600 dark:text-gray-300"
              >
                Market
              </label>
              <select
                id="withdraw-filter-market"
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
            <div className="sm:col-span-1 lg:col-span-4">
              <label
                htmlFor="withdraw-search"
                className="mb-1.5 block text-xs font-medium text-gray-600 dark:text-gray-300"
              >
                Search
              </label>
              <input
                id="withdraw-search"
                type="search"
                enterKeyHint="search"
                autoComplete="off"
                value={query.search ?? ""}
                placeholder="User, bank, amount, reference…"
                onChange={(e) => handleSearch(e.target.value)}
                className="shadow-theme-xs focus:ring-brand-500/20 dark:focus:ring-brand-400/30 h-11 w-full min-w-0 rounded-lg border border-gray-200 bg-white px-4 py-2.5 text-base text-gray-800 placeholder:text-gray-400 focus:ring-3 focus:outline-hidden sm:text-sm dark:border-gray-600 dark:bg-gray-900 dark:text-white dark:placeholder:text-gray-500"
              />
            </div>
          </div>
        </section>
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
              Loading...
            </span>
          </div>
        )}

        {!loading && (
          <>
            {/* ── Table 1: the Pending work queue ──────────────────────────
                Standalone and unpaged. Empty is the GOOD state here — it means
                the queue is cleared — so it gets an explicit reassuring message
                rather than the generic "no results" used for a failed search. */}
            <section
              className="mb-8"
              aria-labelledby="withdraw-pending-heading"
            >
              <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
                <div>
                  <h4
                    id="withdraw-pending-heading"
                    className="text-base font-semibold tracking-tight text-gray-900 dark:text-white"
                  >
                    Pending — action needed
                  </h4>
                  {pendingCount > 0 && pendingTransferSums.length > 0 ? (
                    <p className="mt-1 text-sm text-gray-700 dark:text-gray-300">
                      To transfer:{" "}
                      <span className="font-semibold text-gray-900 dark:text-white">
                        {pendingTransferSums
                          .map(({ currency, amount }) =>
                            currency === "UNKNOWN"
                              ? formatPrice(amount)
                              : formatMoney(amount, currency, { decimals: 2 }),
                          )
                          .join(" + ")}
                      </span>
                      {pendingTruncated ? (
                        <span className="text-gray-500 dark:text-gray-400">
                          {" "}
                          (shown rows only)
                        </span>
                      ) : null}
                    </p>
                  ) : null}
                </div>
                <span className="text-xs font-medium tracking-wide text-gray-500 uppercase dark:text-gray-400">
                  {pendingCount} waiting
                </span>
              </div>

              {pendingCount === 0 ? (
                <div className="rounded-xl border border-dashed border-gray-300 bg-gray-50/60 px-4 py-6 text-center text-sm text-gray-500 dark:border-gray-600 dark:bg-white/[0.02] dark:text-gray-400">
                  Nothing waiting — every withdrawal request has been handled.
                </div>
              ) : (
                <>
                  {cardList
                    ? renderRowsCards(pendingLists?.data)
                    : renderRowsTable(pendingLists?.data, {
                        showReconciliationDetail: false,
                      })}
                  {/* Never truncate in silence: an unpaged table that quietly
                      stops short reads as "that's all of them". */}
                  {pendingTruncated && (
                    <p className="mt-3 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:bg-amber-900/30 dark:text-amber-200">
                      Showing the first {pendingShown} of {pendingCount} pending
                      requests. Clear some, or narrow with search, to see the
                      rest.
                    </p>
                  )}
                </>
              )}
            </section>

            {/* ── Table 2: everything already handled ───────────────────────
                The original list, minus the queue above. Keeps the paging. */}
            <section aria-labelledby="withdraw-handled-heading">
              <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
                <h4
                  id="withdraw-handled-heading"
                  className="text-base font-semibold tracking-tight text-gray-900 dark:text-white"
                >
                  {query.status ? "Filtered requests" : "Already handled"}
                </h4>
                <span className="text-xs font-medium tracking-wide text-gray-500 uppercase dark:text-gray-400">
                  {pagination.total} total
                </span>
              </div>
              {cardList
                ? renderRowsCards(lists?.data)
                : renderRowsTable(lists?.data)}
            </section>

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

        <ModalWithdraw
          openModal={openModal}
          setOpenModal={setOpenModal}
          form={form}
          setForm={setForm}
          // BOTH tables, not just the handled one. Approving or rejecting moves
          // a row OUT of the Pending queue, so refreshing only the list the
          // modal was opened from leaves the request sitting in the queue as
          // though nothing happened — the operator's next action would be to
          // handle it a second time.
          fetchData={() => {
            void fetchOffers();
            void fetchPending();
          }}
        />
      </div>
    </div>
  );
}
