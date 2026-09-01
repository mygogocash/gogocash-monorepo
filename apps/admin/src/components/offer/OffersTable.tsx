"use client";

import React, { useState, useEffect, useRef, useMemo } from "react";
import NoData from "@/components/common/NoData";
import { RemoteOrBlobImage } from "@/components/common/RemoteOrBlobImage";
import { SUPPORT_BUTTON_CLASS } from "@/components/ui/button/SupportButton";
import {
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { apiClient } from "@/lib/api";
import { appLinks } from "@/lib/appLinks";
import { isUpsizeActiveNow } from "@/lib/upsizeStatus";
import { fetchOffersList, offersListQueryKey } from "@/lib/query/offersQueries";
import { Offer, OfferRequestForm, OffersQuery } from "@/types/api";
import { emptyOfferRequestForm, offerToEditForm } from "@/lib/offerEditForm";
import { pathImage } from "@/utils/helper";
import {
  offerNeedsSquareLogo,
  resolveAdminOfferLogoPath,
} from "@/lib/offerDisplay";
import { getOfferAvailabilityDisplay } from "@/lib/offerAvailabilityDisplay";
import { devError } from "@/lib/devConsole";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import ConfirmDialog from "@/components/common/ConfirmDialog";
import FormOffer from "./FormOffer";
import { useRouter, useSearchParams } from "next/navigation";
import toast from "react-hot-toast";
import SearchBar from "@/components/ui/button/SearchBar";
import { ADMIN_TABLE_SCROLL_CLASS } from "@/lib/adminResponsive";
import { AdminListCard } from "@/components/common/AdminListCard";
import { useAdminCardList } from "@/hooks/useAdminCardList";
import { TablePagination } from "@/components/common/TablePagination";
import SortByDropdown from "@/components/ui/button/SortByDropdown";
import MintabilityBadge from "./MintabilityBadge";
import TrackingHopBadge from "./TrackingHopBadge";
import { OFFER_THUMB_SIZES } from "./offerMedia";
import { usePermissions } from "@/hooks/usePermissions";
import { useLiveMarketFilterOptions } from "@/hooks/useLiveMarketFilterOptions";
import { OFFERS_COUNTRY_FILTER_OPTIONS } from "@/lib/offerCountries";
import { filterCountryOptions } from "@/lib/rbac/geoScope";
import {
  hasInvalidMarketParam,
  parseMarketFilter,
  pathWithMarket,
} from "@/lib/marketFilter";
import {
  OFFER_STATUS_FILTER_OPTIONS,
  hasInvalidOfferStatusParam,
  parseOfferStatusFilter,
  pathWithOfferStatus,
} from "@/lib/offerStatusFilter";

export function offerVisibilityStatusLabel(
  disabled: boolean,
): "Hidden" | "Live" {
  return disabled ? "Hidden" : "Live";
}

/**
 * Brand-grouping key — same logic as the customer-side `dedupeOffersByBrand`.
 * `merchant_id` is the strongest grouping signal (one merchant id across markets); falls
 * back to `lookup_value` with the country suffix stripped (e.g. `apple_th` → `apple`).
 */
function brandGroupKey(offer: Offer): string {
  if (offer.merchant_id && offer.merchant_id > 0)
    return `mid:${offer.merchant_id}`;
  if (offer.lookup_value) {
    const stem = String(offer.lookup_value).replace(/_[a-z]{2}$/i, "");
    if (stem) return `lv:${stem}`;
  }
  return `id:${offer._id}`;
}

/** Display name for a brand group — strips trailing `(TH)` / `- TH` style suffixes. */
function brandGroupDisplayName(offer: Offer): string {
  const name = (offer.offer_name || "").trim();
  // Drop common country suffix patterns; admins write them inconsistently.
  return (
    name
      .replace(/\s*[-–—]\s*(TH|SG|ID|MY|PH|VN|US|UK|GB)\b.*$/i, "")
      .replace(/\s*\((TH|SG|ID|MY|PH|VN|US|UK|GB)\)\s*$/i, "")
      .trim() || name
  );
}

interface OffersTableProps {
  /** Inline editor state, lifted to the parent so the page breadcrumb can close it. */
  openModal: Offer | boolean;
  setOpenModal: React.Dispatch<React.SetStateAction<Offer | boolean>>;
}

export default function OffersTable({
  openModal,
  setOpenModal,
}: OffersTableProps) {
  const cardList = useAdminCardList();
  const [openActionsId, setOpenActionsId] = useState<string | null>(null);
  const [offerToDelete, setOfferToDelete] = useState<{
    _id: string;
    name: string;
  } | null>(null);
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const actionsDropdownRef = useRef<HTMLDivElement>(null);
  // "Now" captured once at mount — drives the live "Upsize" status tag.
  const [nowMs] = useState(() => Date.now());
  const [isLoading, setIsLoading] = useState(false);
  const { countrySet = "all" } = usePermissions();
  const countryFilterOptions = filterCountryOptions(
    OFFERS_COUNTRY_FILTER_OPTIONS,
    countrySet,
  );
  const { options: marketFilterOptions } = useLiveMarketFilterOptions();
  const router = useRouter();
  const [form, setForm] = useState<OfferRequestForm>(emptyOfferRequestForm());
  const queryClient = useQueryClient();
  const searchParams = useSearchParams();
  // #1890 — launch-market scope in the URL so a filtered catalogue view is
  // linkable. Unlike users/withdrawals/conversions this is a REQUEST param
  // only: an offer document has no `market`, so there is nothing to render
  // per row (see `OffersTable.marketFilter.test.tsx`).
  const rawMarketParam = searchParams.get("market");
  const marketFromUrl = parseMarketFilter(rawMarketParam);
  // #2263 — curation status in the URL for the same reason the market is: the
  // offers ops-alert names the brands awaiting review and needs somewhere to
  // send the reader that already shows only those.
  const rawStatusParam = searchParams.get("status");
  const statusFromUrl = parseOfferStatusFilter(rawStatusParam);
  const [query, setQuery] = useState<OffersQuery>({
    search: "",
    limit: 10,
    page: 1,
    country: "",
    market: marketFromUrl,
    status: statusFromUrl,
  });

  // Strip an unlaunched ?market= so the address bar matches what is shown.
  useEffect(() => {
    if (!hasInvalidMarketParam(rawMarketParam)) return;
    router.replace(pathWithMarket("/brands", searchParams, undefined), {
      scroll: false,
    });
  }, [rawMarketParam, router, searchParams]);

  // Same for an unknown ?status=: a URL that claims a filter while the table
  // shows everything is worse than no filter, and it is shareable.
  useEffect(() => {
    if (!hasInvalidOfferStatusParam(rawStatusParam)) return;
    router.replace(pathWithOfferStatus("/brands", searchParams, undefined), {
      scroll: false,
    });
  }, [rawStatusParam, router, searchParams]);

  // Keep query.market aligned with the URL during render. No manual refetch
  // is needed here: `market` is part of the TanStack query key, so changing it
  // is itself the cache miss that triggers the request.
  const [prevMarketFromUrl, setPrevMarketFromUrl] = useState(marketFromUrl);
  if (marketFromUrl !== prevMarketFromUrl) {
    setPrevMarketFromUrl(marketFromUrl);
    setQuery((prev) => ({ ...prev, page: 1, market: marketFromUrl }));
  }

  const handleMarketFilter = (value: string) => {
    // URL-only; the render-time sync above moves it into `query`.
    router.replace(
      pathWithMarket("/brands", searchParams, parseMarketFilter(value)),
      { scroll: false },
    );
  };

  // `status` is part of the TanStack key too, so the render-time sync is the
  // whole refetch story here as well.
  const [prevStatusFromUrl, setPrevStatusFromUrl] = useState(statusFromUrl);
  if (statusFromUrl !== prevStatusFromUrl) {
    setPrevStatusFromUrl(statusFromUrl);
    setQuery((prev) => ({ ...prev, page: 1, status: statusFromUrl }));
  }

  const handleStatusFilter = (value: string) => {
    router.replace(
      pathWithOfferStatus(
        "/brands",
        searchParams,
        parseOfferStatusFilter(value),
      ),
      { scroll: false },
    );
  };

  const listQueryKey = useMemo(() => offersListQueryKey(query), [query]);

  const {
    data: offersResponse,
    isLoading: offersLoading,
    error: offersError,
  } = useQuery({
    queryKey: listQueryKey,
    queryFn: () => fetchOffersList(query),
    placeholderData: keepPreviousData,
    staleTime: 30_000,
  });

  const offers = useMemo(() => offersResponse?.data ?? [], [offersResponse]);

  /**
   * View mode: "flat" lists every offer row independently (current behavior); "grouped" buckets
   * country variants of the same brand under a collapsible parent row so admins see "Apple" once
   * with a TH · SG · ID summary instead of three unrelated rows.
   */
  const [viewMode, setViewMode] = useState<"flat" | "grouped">("flat");
  const [expandedBrandKeys, setExpandedBrandKeys] = useState<Set<string>>(
    new Set(),
  );

  const brandGroups = useMemo(() => {
    const map = new Map<
      string,
      {
        key: string;
        name: string;
        variants: Offer[];
        isAnyGlobal: boolean;
        globalFallbackCountry: string | null;
        availabilityClarification: string | null;
      }
    >();
    const order: string[] = [];
    for (const o of offers) {
      const key = brandGroupKey(o);
      if (!map.has(key)) {
        map.set(key, {
          key,
          name: brandGroupDisplayName(o),
          variants: [],
          isAnyGlobal: false,
          globalFallbackCountry: null,
          availabilityClarification: null,
        });
        order.push(key);
      }
      const g = map.get(key)!;
      g.variants.push(o);
      const availability = getOfferAvailabilityDisplay(o);
      if (availability.isGlobal) {
        g.isAnyGlobal = true;
        g.globalFallbackCountry ??= availability.fallbackCountry;
      }
      g.availabilityClarification ??= availability.clarification;
    }
    return order.map((k) => map.get(k)!);
  }, [offers]);

  const toggleBrandExpand = (key: string) => {
    setExpandedBrandKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const expandAllBrands = () =>
    setExpandedBrandKeys(new Set(brandGroups.map((g) => g.key)));
  const collapseAllBrands = () => setExpandedBrandKeys(new Set());
  const pagination = useMemo(
    () =>
      offersResponse
        ? {
            page: offersResponse.page,
            limit: offersResponse.limit,
            total: offersResponse.total,
            totalPages: offersResponse.totalPages,
          }
        : { page: 1, limit: 10, total: 0, totalPages: 1 },
    [offersResponse],
  );

  const invalidateOffersList = () => {
    void queryClient.invalidateQueries({ queryKey: ["offers", "list"] });
  };

  const deleteOfferMutation = useMutation({
    mutationFn: (offerId: string) => apiClient.deleteOffer(offerId),
    onSuccess: invalidateOffersList,
    onError: (err) => devError("Failed to delete offer:", err),
  });

  const updateListMutation = useMutation({
    mutationFn: () => apiClient.updateListOffer(),
    onSuccess: invalidateOffersList,
    onError: (err) => devError("Failed to update offer list:", err),
  });

  const listErrorMessage =
    offersError instanceof Error
      ? offersError.message
      : offersError
        ? String(offersError)
        : null;

  // Close actions dropdown when clicking outside
  useEffect(() => {
    if (!openActionsId) return;
    const handlePointerDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (
        actionsDropdownRef.current &&
        !actionsDropdownRef.current.contains(target)
      ) {
        setOpenActionsId(null);
      }
    };
    document.addEventListener("pointerdown", handlePointerDown);
    return () => document.removeEventListener("pointerdown", handlePointerDown);
  }, [openActionsId]);

  const openDeleteConfirm = (offer: Offer) => {
    setOfferToDelete({
      _id: offer._id,
      name: offer.offer_name_display || offer.offer_name,
    });
    setDeleteConfirmOpen(true);
  };

  const handleConfirmDeleteOffer = async () => {
    if (!offerToDelete) return;
    try {
      await deleteOfferMutation.mutateAsync(offerToDelete._id);
      toast.success(`Deleted “${offerToDelete.name}”.`);
      setDeleteConfirmOpen(false);
      setOfferToDelete(null);
    } catch (err) {
      devError("Failed to delete offer:", err);
      toast.error(getApiErrorMessage(err, "Could not delete offer."));
    }
  };

  const handleSearch = (searchValue: string) => {
    setQuery((q) => ({ ...q, search: searchValue, page: 1 }));
  };

  const handlePageChange = (newPage: number) => {
    setQuery((q) => ({ ...q, page: newPage }));
  };

  const openEditOfferModal = (offer: Offer) => {
    setForm(offerToEditForm(offer));
    setOpenModal(offer);
  };

  // Inline editor: when an offer is open, render the editor in the page content
  // area (under the AppHeader + AppSidebar) instead of a full-screen overlay.
  // Content-fit (no fixed height) so the card grows with its content and the
  // page scrolls — same as the pending-review page and other detail pages.
  if (openModal) {
    return (
      <FormOffer
        fetchOffers={invalidateOffersList}
        openModal={openModal}
        setOpenModal={setOpenModal}
        form={form}
        setForm={setForm}
        isLoading={isLoading}
        setIsLoading={setIsLoading}
      />
    );
  }

  return (
    <div className="rounded-2xl border border-gray-200 bg-white dark:border-gray-800 dark:bg-white/[0.03]">
      {/* Header */}
      <div className="border-b border-gray-100 px-4 py-5 sm:px-6 dark:border-gray-800">
        <div className="flex flex-col gap-6">
          <div className="flex flex-col gap-6 lg:flex-row lg:items-start lg:justify-between lg:gap-10">
            <div className="min-w-0 shrink-0 lg:max-w-md">
              <h3 className="text-base font-medium text-gray-800 dark:text-white/90">
                Brands
              </h3>
              <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">
                Total: {pagination.total.toLocaleString()} brands
                {pagination.totalPages > 1
                  ? ` · Page ${pagination.page} of ${pagination.totalPages}`
                  : ""}
              </p>
              <p className="text-theme-xs mt-1 text-gray-500 dark:text-gray-400">
                Add a new merchant line or filter the table below. Sync pulls
                the latest list from the feed.
              </p>
            </div>

            <div className="flex w-full min-w-0 flex-col lg:w-auto lg:shrink-0">
              {/* Actions consolidated into one primary-styled dropdown. */}
              <div className="relative inline-flex w-full sm:w-auto">
                <select
                  aria-label="Brand actions"
                  value=""
                  disabled={updateListMutation.isPending}
                  onChange={(e) => {
                    const v = e.currentTarget.value;
                    e.currentTarget.value = "";
                    if (v === "create") router.push("/brands/create-brand");
                    else if (v === "sync") updateListMutation.mutate();
                  }}
                  className="bg-brand-500 hover:bg-brand-600 disabled:bg-brand-300 h-11 w-full cursor-pointer appearance-none rounded-lg px-4 pr-10 text-center text-sm font-medium text-white shadow-sm transition disabled:cursor-not-allowed sm:w-auto"
                >
                  <option value="" disabled hidden>
                    {updateListMutation.isPending ? "Syncing…" : "New Brand"}
                  </option>
                  <option
                    value="create"
                    className="bg-white text-gray-800 dark:bg-gray-900 dark:text-white/90"
                  >
                    Create brand
                  </option>
                  <option
                    value="sync"
                    className="bg-white text-gray-800 dark:bg-gray-900 dark:text-white/90"
                  >
                    Sync brand list
                  </option>
                </select>
                <svg
                  className="pointer-events-none absolute top-1/2 right-3 size-4 -translate-y-1/2 text-white"
                  viewBox="0 0 20 20"
                  fill="currentColor"
                  aria-hidden
                >
                  <path
                    fillRule="evenodd"
                    d="M5.23 7.21a.75.75 0 0 1 1.06.02L10 11.17l3.71-3.94a.75.75 0 1 1 1.08 1.04l-4.25 4.5a.75.75 0 0 1-1.08 0l-4.25-4.5a.75.75 0 0 1 .02-1.06Z"
                    clipRule="evenodd"
                  />
                </svg>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <SearchBar
              id="brands-toolbar-search"
              type="search"
              autoComplete="off"
              placeholder="Search name, partner, or offer ID…"
              value={query.search}
              onChange={(e) => handleSearch(e.target.value)}
              className="w-full max-w-full sm:w-[300px]"
            />
            <SortByDropdown
              id="brands-toolbar-country"
              aria-label="Country"
              value={query.country ?? ""}
              onChange={(e) =>
                setQuery((q) => ({ ...q, country: e.target.value, page: 1 }))
              }
            >
              <option value="">All countries</option>
              {countryFilterOptions.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </SortByDropdown>
            {/*
              Sits beside the country browse rather than replacing it: country
              is the catalogue dimension the customer app also uses, market is
              the operator console scope, and the API ANDs the two.
            */}
            <SortByDropdown
              id="brands-toolbar-market"
              aria-label="Market"
              value={query.market ?? ""}
              onChange={(e) => handleMarketFilter(e.target.value)}
            >
              {marketFilterOptions.map((opt) => (
                <option key={opt.label} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </SortByDropdown>
            {/*
              Curation status, beside the market scope. Both are request params
              the API applies server-side, so the two AND together.
            */}
            <SortByDropdown
              id="brands-toolbar-status"
              aria-label="Review status"
              value={query.status ?? ""}
              onChange={(e) => handleStatusFilter(e.target.value)}
            >
              {OFFER_STATUS_FILTER_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </SortByDropdown>
            <SortByDropdown
              aria-label="View mode"
              title="Group country variants of the same brand under one expandable row"
              value={viewMode}
              onChange={(e) =>
                setViewMode(e.target.value === "grouped" ? "grouped" : "flat")
              }
            >
              <option value="flat">Flat view</option>
              <option value="grouped">Grouped by brand</option>
            </SortByDropdown>
          </div>
          {/* Grouped view: brand count + expand/collapse all (only when grouped). */}
          {viewMode === "grouped" && (
            <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
              <span
                className="text-gray-500 dark:text-gray-400"
                title="Variants are grouped within the current page; a brand whose variants span pages may appear on more than one page."
              >
                {brandGroups.length} brand
                {brandGroups.length === 1 ? "" : "s"} · {offers.length} variant
                {offers.length === 1 ? "" : "s"} on this page
              </span>
              <button
                type="button"
                onClick={expandAllBrands}
                className="rounded border border-gray-300 bg-white px-2 py-1 font-medium text-gray-700 hover:bg-gray-50 dark:border-gray-600 dark:bg-white/[0.03] dark:text-gray-300 dark:hover:bg-gray-700"
              >
                Expand all
              </button>
              <button
                type="button"
                onClick={collapseAllBrands}
                className="rounded border border-gray-300 bg-white px-2 py-1 font-medium text-gray-700 hover:bg-gray-50 dark:border-gray-600 dark:bg-white/[0.03] dark:text-gray-300 dark:hover:bg-gray-700"
              >
                Collapse all
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Content */}
      <div className="p-4 sm:p-6 dark:bg-white/[0.02]">
        {listErrorMessage ? (
          <div className="mb-4 rounded-lg border border-red-300 bg-red-100 p-3 text-red-700 dark:border-red-700 dark:bg-red-900/20 dark:text-red-400">
            {listErrorMessage}
            <button
              type="button"
              onClick={() =>
                queryClient.resetQueries({ queryKey: listQueryKey })
              }
              className="ml-2 text-red-800 hover:text-red-900 dark:text-red-400 dark:hover:text-red-300"
            >
              ×
            </button>
          </div>
        ) : null}

        {offersLoading && (
          <div className="flex items-center justify-center py-8">
            <div className="border-t-brand-500 dark:border-t-brand-400 h-8 w-8 animate-spin rounded-full border-2 border-gray-200 dark:border-gray-800"></div>
            <span className="ml-2 text-sm text-gray-600 dark:text-gray-400">
              Loading brands...
            </span>
          </div>
        )}

        {!offersLoading && (
          <>
            {/* Brands table — hidden when no results match the filters; NoData shows instead. */}
            {offers.length > 0 && cardList ? (
              <div className="flex flex-col gap-3">
                {offers.map((offer) => {
                  const availability = getOfferAvailabilityDisplay(offer);
                  return (
                    <AdminListCard
                      key={offer._id}
                      title={offer.offer_name_display || offer.offer_name}
                      subtitle={offer.categories || "Uncategorized"}
                      status={
                        <span
                          className={`inline-flex rounded-full px-2 py-1 text-xs font-semibold ${
                            offer.disabled
                              ? "bg-red-100 text-red-800 dark:bg-red-900 dark:text-red-200"
                              : "bg-green-100 text-green-800 dark:bg-green-900 dark:text-green-200"
                          }`}
                        >
                          {offerVisibilityStatusLabel(offer.disabled)}
                        </span>
                      }
                      facts={[
                        {
                          label: "Max %",
                          value:
                            offer.commission_store != null
                              ? `${offer.commission_store}%`
                              : "—",
                        },
                        {
                          label: "Country",
                          value: availability.configuredCountry,
                        },
                        {
                          label: "Mintable",
                          value: (
                            <span className="flex flex-col items-start gap-1">
                              <MintabilityBadge
                                mintability={offer.mintability}
                              />
                              {offer.source === "involve" ? (
                                <TrackingHopBadge
                                  hopClass={
                                    offer.tracking_hop_class ?? "never_probed"
                                  }
                                  offerId={offer.offer_id}
                                />
                              ) : null}
                            </span>
                          ),
                        },
                      ]}
                      onClick={() => openEditOfferModal(offer)}
                      actions={
                        <div
                          ref={
                            openActionsId === offer._id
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
                              setOpenActionsId((id) =>
                                id === offer._id ? null : offer._id,
                              );
                            }}
                            className={`${SUPPORT_BUTTON_CLASS} gap-1`}
                            aria-expanded={openActionsId === offer._id}
                            aria-haspopup="true"
                          >
                            Actions
                          </button>
                          {openActionsId === offer._id && (
                            <div
                              className="absolute top-full right-0 z-50 mt-1 max-w-[min(18rem,calc(100vw-1.5rem))] min-w-[10rem] rounded-lg border border-gray-200 bg-white py-1 shadow-lg dark:border-gray-600 dark:bg-white/[0.03]"
                              role="menu"
                            >
                              <button
                                type="button"
                                role="menuitem"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  openEditOfferModal(offer);
                                  setOpenActionsId(null);
                                }}
                                className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-gray-700 hover:bg-gray-100 dark:text-gray-200 dark:hover:bg-gray-700"
                              >
                                Edit
                              </button>
                              <button
                                type="button"
                                role="menuitem"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  const q = encodeURIComponent(
                                    offer.offer_name ||
                                      String(offer.offer_id ?? offer._id),
                                  );
                                  router.push(`/conversion?search=${q}`);
                                  setOpenActionsId(null);
                                }}
                                className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-gray-700 hover:bg-gray-100 dark:text-gray-200 dark:hover:bg-gray-700"
                              >
                                View conversions
                              </button>
                              <a
                                href={appLinks.offer(offer._id)}
                                target="_blank"
                                rel="noopener noreferrer"
                                role="menuitem"
                                onClick={() => setOpenActionsId(null)}
                                className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-gray-700 hover:bg-gray-100 dark:text-gray-200 dark:hover:bg-gray-700"
                              >
                                Open in App ↗
                              </a>
                              <button
                                type="button"
                                role="menuitem"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  openDeleteConfirm(offer);
                                  setOpenActionsId(null);
                                }}
                                className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-red-600 hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-900/20"
                              >
                                Delete
                              </button>
                            </div>
                          )}
                        </div>
                      }
                    />
                  );
                })}
              </div>
            ) : null}

            {offers.length > 0 && !cardList ? (
              <div
                className={`-mx-4 w-full sm:mx-0 ${ADMIN_TABLE_SCROLL_CLASS}`}
              >
                <table className="w-full min-w-[920px] divide-y divide-gray-200 dark:divide-gray-700">
                  <thead className="bg-gray-50 dark:bg-white/[0.02]">
                    <tr>
                      <th className="px-4 py-3 text-left text-xs font-medium tracking-wider text-gray-500 uppercase sm:px-6 dark:text-gray-400">
                        #
                      </th>
                      <th className="px-4 py-3 text-left text-xs font-medium tracking-wider text-gray-500 uppercase sm:px-6 dark:text-gray-400">
                        Offer
                      </th>
                      <th className="px-4 py-3 text-left text-xs font-medium tracking-wider text-gray-500 uppercase sm:px-6 dark:text-gray-400">
                        Status
                      </th>
                      <th className="px-4 py-3 text-left text-xs font-medium tracking-wider text-gray-500 uppercase sm:px-6 dark:text-gray-400">
                        Max %
                      </th>
                      <th className="px-4 py-3 text-left text-xs font-medium tracking-wider text-gray-500 uppercase sm:px-6 dark:text-gray-400">
                        Max Cap
                      </th>
                      <th className="px-4 py-3 text-left text-xs font-medium tracking-wider text-gray-500 uppercase sm:px-6 dark:text-gray-400">
                        Availability / country
                      </th>
                      <th className="px-4 py-3 text-left text-xs font-medium tracking-wider text-gray-500 uppercase sm:px-6 dark:text-gray-400">
                        Mintable
                      </th>
                      <th className="px-4 py-3 text-left text-xs font-medium tracking-wider text-gray-500 uppercase sm:px-6 dark:text-gray-400">
                        Actions
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-200 bg-white dark:divide-gray-700 dark:bg-gray-900">
                    {offers.map((offer, index) => {
                      const logoDesktopSrc = pathImage(
                        resolveAdminOfferLogoPath(offer),
                      );
                      const availability = getOfferAvailabilityDisplay(offer);
                      const has = (s: string) =>
                        typeof s === "string" && s.length > 0;
                      const rowNumber =
                        (pagination.page - 1) * pagination.limit + index + 1;
                      // In grouped mode, emit a brand header before the FIRST variant of each brand,
                      // and hide subsequent variants when the brand is collapsed.
                      const groupKey = brandGroupKey(offer);
                      const group = brandGroups.find((g) => g.key === groupKey);
                      const isFirstOfGroup =
                        viewMode === "grouped" &&
                        group !== undefined &&
                        group.variants[0]?._id === offer._id;
                      const isExpanded = expandedBrandKeys.has(groupKey);
                      // Collapsed brand groups show only their header row; expanding reveals every variant.
                      const hideVariantRow =
                        viewMode === "grouped" && !isExpanded;
                      return (
                        <React.Fragment key={offer._id}>
                          {isFirstOfGroup && group ? (
                            <tr
                              key={`brand-header-${group.key}`}
                              className="bg-gray-50 hover:bg-gray-100 dark:bg-white/[0.02] dark:hover:bg-gray-800"
                            >
                              <td colSpan={8} className="px-4 py-3 sm:px-6">
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    toggleBrandExpand(group.key);
                                  }}
                                  className="flex w-full items-center justify-between gap-3 text-left"
                                >
                                  <span className="flex flex-wrap items-center gap-2">
                                    <span
                                      aria-hidden
                                      className="inline-block w-4 text-gray-500 dark:text-gray-400"
                                    >
                                      {isExpanded ? "▾" : "▸"}
                                    </span>
                                    <span className="text-sm font-semibold text-gray-900 dark:text-gray-100">
                                      {group.name}
                                    </span>
                                    {group.isAnyGlobal && (
                                      <span
                                        className="bg-brand-50 text-brand-700 dark:bg-brand-500/15 dark:text-brand-300 inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-semibold tracking-wide uppercase"
                                        title={`Visible worldwide; default/fallback: ${group.globalFallbackCountry ?? "Not configured"}`}
                                      >
                                        Global
                                      </span>
                                    )}
                                    {group.isAnyGlobal && (
                                      <span className="text-xs font-medium text-gray-600 dark:text-gray-300">
                                        Default/fallback:{" "}
                                        {group.globalFallbackCountry ??
                                          "Not configured"}
                                      </span>
                                    )}
                                    {group.availabilityClarification ? (
                                      <span className="text-xs font-medium text-amber-700 dark:text-amber-300">
                                        {group.availabilityClarification}
                                      </span>
                                    ) : null}
                                    <span className="text-xs text-gray-500 dark:text-gray-400">
                                      {group.variants.length}{" "}
                                      {group.variants.length === 1
                                        ? "country"
                                        : "countries"}
                                    </span>
                                  </span>
                                  <span className="flex flex-wrap items-center gap-1 text-xs text-gray-500 dark:text-gray-400">
                                    {group.variants.map((v) => {
                                      const list = (v.countries || "")
                                        .split(",")
                                        .map((c) => c.trim())
                                        .filter(Boolean);
                                      return list.map((c) => (
                                        <span
                                          key={`${v._id}-${c}`}
                                          className="rounded border border-gray-200 bg-white px-1.5 py-0.5 dark:border-gray-600 dark:bg-gray-900"
                                        >
                                          {c}
                                        </span>
                                      ));
                                    })}
                                  </span>
                                </button>
                              </td>
                            </tr>
                          ) : null}
                          {hideVariantRow ? null : (
                            <tr
                              className={`cursor-pointer hover:bg-gray-50 dark:hover:bg-gray-800 ${
                                viewMode === "grouped"
                                  ? "bg-white dark:bg-white/[0.03]"
                                  : ""
                              }`}
                              onClick={() => {
                                openEditOfferModal(offer);
                              }}
                            >
                              {/* No. */}
                              <td className="px-4 py-3 whitespace-nowrap sm:px-6 sm:py-4">
                                {rowNumber}
                              </td>
                              {/* Logo / Offer name / Category */}
                              <td className="min-w-0 px-4 py-3 sm:px-6 sm:py-4">
                                <div className="flex items-center gap-3">
                                  <div className="h-10 w-10 flex-shrink-0 sm:h-12 sm:w-12">
                                    {has(logoDesktopSrc) ? (
                                      <RemoteOrBlobImage
                                        // `contain`, not `cover`: the customer
                                        // tile letterboxes (BrandLogoTile uses
                                        // contentFit="contain"), and cropping
                                        // here made a non-square asset look
                                        // like a clean square logo in admin
                                        // while shipping letterboxed in the
                                        // app — QA passed on a view the member
                                        // never sees.
                                        className="h-10 w-10 rounded-lg object-contain sm:h-12 sm:w-12"
                                        src={logoDesktopSrc}
                                        alt={offer.offer_name}
                                        width={48}
                                        height={48}
                                        sizes={OFFER_THUMB_SIZES}
                                      />
                                    ) : (
                                      <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-gray-200 text-xs text-gray-500 sm:h-12 sm:w-12 dark:bg-gray-600 dark:text-gray-400">
                                        —
                                      </div>
                                    )}
                                  </div>
                                  <div className="min-w-0">
                                    <div className="flex flex-wrap items-center gap-1.5">
                                      <span className="text-sm font-semibold text-gray-900 dark:text-gray-100">
                                        {offer.offer_name_display ||
                                          offer.offer_name}
                                      </span>
                                      {/*
                                        Without a square upload the customer
                                        card silently falls back to the
                                        affiliate feed's art, which is rarely
                                        square. Nothing else in admin shows
                                        that — a Banner alone makes the offer
                                        look complete.
                                      */}
                                      {offerNeedsSquareLogo(offer) && (
                                        <span
                                          className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-medium text-amber-700 dark:bg-amber-500/15 dark:text-amber-400"
                                          title="No square Logo uploaded — brand cards fall back to the affiliate network's stock art, which is usually not square."
                                        >
                                          No square logo
                                        </span>
                                      )}
                                      {/*
                                        #1835 — no "no merchant domains" pill
                                        here on purpose. #1837 landed the same
                                        signal in the Mintability column below,
                                        as "Needs merchant domains", derived
                                        SERVER-side from product_authority. Two
                                        badges for one condition trained the eye
                                        to skip both, and a second client-side
                                        predicate could drift from the mint's
                                        own rule.

                                        The shared predicate still backs the
                                        inline hint in FormOffer, which is the
                                        surface where the field is fixed.
                                      */}
                                      {availability.isGlobal && (
                                        <span
                                          className="bg-brand-50 text-brand-700 dark:bg-brand-500/15 dark:text-brand-300 inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-semibold tracking-wide uppercase"
                                          title={`Visible to customers in every country (default/fallback: ${availability.fallbackCountry})`}
                                        >
                                          Global
                                        </span>
                                      )}
                                    </div>
                                    <div className="text-xs text-gray-500 dark:text-gray-400">
                                      {offer.categories || "Uncategorized"}
                                    </div>
                                  </div>
                                </div>
                              </td>
                              {/* Status */}
                              <td className="min-w-0 px-4 py-3 sm:px-6 sm:py-4">
                                <div className="flex flex-col items-start gap-1">
                                  <span
                                    className={`inline-flex rounded-full px-2 py-1 text-xs font-semibold ${
                                      offer.disabled
                                        ? "bg-red-100 text-red-800 dark:bg-red-900 dark:text-red-200"
                                        : "bg-green-100 text-green-800 dark:bg-green-900 dark:text-green-200"
                                    }`}
                                  >
                                    {offerVisibilityStatusLabel(offer.disabled)}
                                  </span>
                                  {isUpsizeActiveNow(offer, nowMs) && (
                                    <span
                                      className="bg-brand-50 text-brand-700 dark:bg-brand-500/15 dark:text-brand-300 inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-semibold tracking-wide uppercase"
                                      title="Upsize event is live right now"
                                    >
                                      Upsize
                                    </span>
                                  )}
                                </div>
                              </td>
                              {/* Max Commission (% after 30% fee) */}
                              <td className="px-4 py-3 text-sm whitespace-nowrap text-gray-900 sm:px-6 sm:py-4 dark:text-gray-100">
                                {offer.commission_store != null
                                  ? `${offer.commission_store}%`
                                  : "—"}
                              </td>
                              {/* Max cap + Currency */}
                              <td className="px-4 py-3 whitespace-nowrap sm:px-6 sm:py-4">
                                <div className="text-sm font-medium text-gray-900 dark:text-gray-100">
                                  {offer.max_cap != null
                                    ? offer.max_cap.toLocaleString()
                                    : "—"}
                                </div>
                                <div className="text-xs text-gray-500 dark:text-gray-400">
                                  {offer.currency || "—"}
                                </div>
                              </td>
                              {/* Country */}
                              <td className="min-w-0 px-4 py-3 sm:px-6 sm:py-4">
                                <div className="max-w-[140px] text-sm break-words text-gray-900 dark:text-gray-100">
                                  {availability.configuredCountry}
                                </div>
                                <div className="mt-0.5 max-w-[180px] text-xs text-gray-500 dark:text-gray-400">
                                  {availability.tableContextLabel}
                                </div>
                                {availability.clarification ? (
                                  <div className="mt-1 max-w-[180px] text-xs font-medium text-amber-700 dark:text-amber-300">
                                    {availability.clarification}
                                  </div>
                                ) : null}
                              </td>
                              <td className="px-4 py-3 sm:px-6 sm:py-4">
                                <div className="flex flex-col items-start gap-1">
                                  <MintabilityBadge
                                    mintability={offer.mintability}
                                  />
                                  {offer.source === "involve" ? (
                                    <TrackingHopBadge
                                      hopClass={
                                        offer.tracking_hop_class ??
                                        "never_probed"
                                      }
                                      offerId={offer.offer_id}
                                    />
                                  ) : null}
                                </div>
                              </td>
                              <td className="relative px-4 py-3 text-sm font-medium whitespace-nowrap sm:px-6 sm:py-4">
                                <div
                                  ref={
                                    openActionsId === offer._id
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
                                      setOpenActionsId((id) =>
                                        id === offer._id ? null : offer._id,
                                      );
                                    }}
                                    className={`${SUPPORT_BUTTON_CLASS} gap-1`}
                                    aria-expanded={openActionsId === offer._id}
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
                                  {openActionsId === offer._id && (
                                    <div
                                      className="absolute top-full right-auto left-0 z-50 mt-1 max-w-[min(18rem,calc(100vw-1.5rem))] min-w-[10rem] rounded-lg border border-gray-200 bg-white py-1 shadow-lg sm:right-0 sm:left-auto sm:max-w-none dark:border-gray-600 dark:bg-white/[0.03]"
                                      role="menu"
                                    >
                                      <button
                                        type="button"
                                        role="menuitem"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          openEditOfferModal(offer);
                                          setOpenActionsId(null);
                                        }}
                                        className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-gray-700 hover:bg-gray-100 dark:text-gray-200 dark:hover:bg-gray-700"
                                      >
                                        Edit
                                      </button>
                                      <button
                                        type="button"
                                        role="menuitem"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          const q = encodeURIComponent(
                                            offer.offer_name ||
                                              String(
                                                offer.offer_id ?? offer._id,
                                              ),
                                          );
                                          router.push(
                                            `/conversion?search=${q}`,
                                          );
                                          setOpenActionsId(null);
                                        }}
                                        className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-gray-700 hover:bg-gray-100 dark:text-gray-200 dark:hover:bg-gray-700"
                                      >
                                        View conversions
                                      </button>
                                      <a
                                        href={appLinks.offer(offer._id)}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        role="menuitem"
                                        onClick={() => setOpenActionsId(null)}
                                        className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-gray-700 hover:bg-gray-100 dark:text-gray-200 dark:hover:bg-gray-700"
                                      >
                                        Open in App ↗
                                      </a>
                                      <button
                                        type="button"
                                        role="menuitem"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          openDeleteConfirm(offer);
                                          setOpenActionsId(null);
                                        }}
                                        className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-red-600 hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-900/20"
                                      >
                                        Delete
                                      </button>
                                    </div>
                                  )}
                                </div>
                              </td>
                            </tr>
                          )}
                        </React.Fragment>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            ) : null}

            <TablePagination
              page={pagination.page}
              totalPages={pagination.totalPages}
              firstShown={(pagination.page - 1) * pagination.limit + 1}
              lastShown={Math.min(
                pagination.page * pagination.limit,
                pagination.total,
              )}
              total={pagination.total}
              noun="results"
              onPageChange={handlePageChange}
            />

            {offers.length === 0 && !offersLoading && (
              <NoData>No brands found</NoData>
            )}
          </>
        )}
      </div>
      <ConfirmDialog
        busy={deleteOfferMutation.isPending}
        confirmLabel="Permanently delete"
        description="This permanently removes the brand from the admin list and customer app. This cannot be undone. Historical conversions are kept."
        typedConfirmation="DELETE"
        isOpen={deleteConfirmOpen}
        onCancel={() => {
          if (!deleteOfferMutation.isPending) {
            setDeleteConfirmOpen(false);
            setOfferToDelete(null);
          }
        }}
        onConfirm={() => {
          void handleConfirmDeleteOffer();
        }}
        title={
          offerToDelete
            ? `Delete “${offerToDelete.name}”?`
            : "Delete this offer?"
        }
        tone="danger"
      />
    </div>
  );
}
