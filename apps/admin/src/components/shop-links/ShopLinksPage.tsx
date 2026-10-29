"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";
import {
  keepPreviousData,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";

import { TablePagination } from "@/components/common/TablePagination";
import Badge from "@/components/ui/badge/Badge";
import SearchBar from "@/components/ui/button/SearchBar";
import SortByDropdown from "@/components/ui/button/SortByDropdown";
import { ControlButton } from "@/components/ui/control/Control";
import { usePermissions } from "@/hooks/usePermissions";
import { apiClient } from "@/lib/api";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { isSuperadminApiRole } from "@/lib/rbac/roles";
import type {
  ShopLink,
  ShopLinksQuery,
  ShopMarketplace,
  XtraImportResult,
} from "@/types/shopLinks";

import ShopLinkEditor from "./ShopLinkEditor";
import XtraImportPanel from "./XtraImportPanel";
import {
  MARKETPLACES,
  countryName,
  formatShopRate,
  marketplaceLabel,
  shopCountries,
  shopOrdersLabel,
  shopsHref,
  xtraWindowLabel,
} from "./shopLinkDisplay";

const PAGE_SIZE = 20;

type Editing = { mode: "new" } | { mode: "edit"; shop: ShopLink } | null;

function asMarketplace(value: string | null): ShopMarketplace | "" {
  return value === "shopee" || value === "lazada" ? value : "";
}

/**
 * #2835 — Shops page: shops inside Shopee / Lazada, each with its own shop
 * link. Filtered by brand and country from the URL, so the brand page's
 * "View all" lands on the right list.
 */
export default function ShopLinksPage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const queryClient = useQueryClient();
  const { apiRole, countrySet = "all" } = usePermissions();
  const canEdit = isSuperadminApiRole(apiRole);
  const countries = shopCountries(countrySet);

  const [marketplace, setMarketplace] = useState<ShopMarketplace | "">(() =>
    asMarketplace(searchParams.get("marketplace")),
  );
  const fromUrl = searchParams.get("country")?.toUpperCase() ?? "";
  const [country, setCountry] = useState<string>(
    countries.includes(fromUrl) ? fromUrl : "",
  );
  const [search, setSearch] = useState("");
  const [enabled, setEnabled] = useState<"" | "true" | "false">("");
  const [page, setPage] = useState(1);
  const [editing, setEditing] = useState<Editing>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);

  const query: ShopLinksQuery = {
    page,
    limit: PAGE_SIZE,
    ...(marketplace ? { marketplace } : {}),
    ...(country ? { country } : {}),
    ...(search.trim() ? { search: search.trim() } : {}),
    ...(enabled ? { enabled } : {}),
  };

  const { data, isPending, isError, error } = useQuery({
    queryKey: ["shop-links", "list", query],
    queryFn: () => apiClient.getShopLinks(query),
    placeholderData: keepPreviousData,
  });

  const syncUrl = (m: ShopMarketplace | "", c: string) => {
    router.replace(shopsHref(m || undefined, c || undefined), {
      scroll: false,
    });
  };

  const saved = (shop: ShopLink) => {
    setNotice(
      editing?.mode === "new"
        ? `Added ${shop.shop_name}.`
        : `Saved ${shop.shop_name}.`,
    );
    setEditing(null);
    void queryClient.invalidateQueries({ queryKey: ["shop-links", "list"] });
  };

  const imported = (result: XtraImportResult) => {
    setNotice(
      `Imported from Xtra for ${countryName(result.country)}: ${result.created} added (off), ${result.updated} updated, ${result.skipped} skipped.`,
    );
    setImporting(false);
    void queryClient.invalidateQueries({ queryKey: ["shop-links", "list"] });
  };

  const rows = data?.data ?? [];
  const scopeLabel = [
    marketplace ? marketplaceLabel(marketplace) : "Shopee and Lazada",
    country ? countryName(country) : "every country",
  ].join(" · ");

  return (
    <div className="space-y-6">
      {editing ? (
        <ShopLinkEditor
          key={editing.mode === "edit" ? editing.shop.id : "new"}
          shop={editing.mode === "edit" ? editing.shop : undefined}
          countries={countries}
          defaultMarketplace={marketplace || "shopee"}
          defaultCountry={country || countries[0] || "TH"}
          onSaved={saved}
          onCancel={() => setEditing(null)}
        />
      ) : null}
      {importing && canEdit ? (
        <XtraImportPanel
          countries={countries}
          defaultCountry={country || countries[0] || "TH"}
          onImported={imported}
          onClose={() => setImporting(false)}
        />
      ) : null}

      <div className="rounded-2xl border border-gray-200 bg-white dark:border-gray-800 dark:bg-white/[0.03]">
        <div className="border-b border-gray-200 px-4 py-5 sm:px-6 dark:border-gray-800">
          <div className="flex flex-col gap-5">
            <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
              <div className="min-w-0">
                <h3 className="text-head-md font-medium text-gray-800 dark:text-white">
                  Shops
                </h3>
                <p
                  data-shops-summary
                  className="text-head-md-desc mt-1 text-gray-600 dark:text-gray-400"
                >
                  {scopeLabel}: {(data?.total ?? 0).toLocaleString()}{" "}
                  {data?.total === 1 ? "shop" : "shops"} ·{" "}
                  {(data?.on ?? 0).toLocaleString()} on
                </p>
                <p className="text-head-sm-desc mt-1 text-gray-600 dark:text-gray-400">
                  Shops inside Shopee or Lazada, each with a link that opens the
                  shop itself. An order placed through it earns the direct
                  commission instead of the indirect one. Shop links do not show
                  in the app yet.
                </p>
                <p
                  data-shops-orders-note
                  className="text-head-sm-desc mt-1 text-gray-600 dark:text-gray-400"
                >
                  Orders, 30 days: Shopee TH orders placed in the shop through
                  GoGoCash, any status, and how many Shopee counted as ordered
                  in the same shop. A dash means the orders of this link cannot
                  be counted yet: only a Shopee TH link with a shop number
                  (shopee.co.th/shop/123456) is counted.
                </p>
              </div>
              {canEdit ? (
                <div className="flex flex-wrap gap-2">
                  <ControlButton
                    role="secondary"
                    onClick={() => {
                      setNotice(null);
                      setImporting(true);
                    }}
                  >
                    Import from Xtra
                  </ControlButton>
                  <ControlButton
                    role="primary"
                    onClick={() => {
                      setNotice(null);
                      setEditing({ mode: "new" });
                    }}
                  >
                    New shop
                  </ControlButton>
                </div>
              ) : null}
            </div>

            {notice ? (
              <p
                role="status"
                className="text-head-sm bg-success-50 text-success-600 dark:bg-success-500/15 dark:text-success-600 rounded-lg px-3 py-2"
              >
                {notice}
              </p>
            ) : null}

            <div className="flex flex-wrap items-center gap-2">
              <SortByDropdown
                aria-label="Brand"
                value={marketplace}
                onChange={(e) => {
                  const next = asMarketplace(e.target.value);
                  setMarketplace(next);
                  setPage(1);
                  syncUrl(next, country);
                }}
              >
                <option value="">All brands</option>
                {MARKETPLACES.map((m) => (
                  <option key={m.code} value={m.code}>
                    {m.label}
                  </option>
                ))}
              </SortByDropdown>
              <SortByDropdown
                aria-label="Country"
                value={country}
                onChange={(e) => {
                  setCountry(e.target.value);
                  setPage(1);
                  syncUrl(marketplace, e.target.value);
                }}
              >
                <option value="">All countries</option>
                {countries.map((c) => (
                  <option key={c} value={c}>
                    {countryName(c)}
                  </option>
                ))}
              </SortByDropdown>
              <SortByDropdown
                aria-label="On or off"
                value={enabled}
                onChange={(e) => {
                  setEnabled(e.target.value as "" | "true" | "false");
                  setPage(1);
                }}
              >
                <option value="">On and off</option>
                <option value="true">On</option>
                <option value="false">Off</option>
              </SortByDropdown>
              <SearchBar
                id="shop-links-search"
                type="search"
                autoComplete="off"
                placeholder="Search shop name"
                aria-label="Search shop name"
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setPage(1);
                }}
                className="sm:w-[260px]"
              />
            </div>
          </div>
        </div>

        {isError ? (
          <p className="text-head-sm px-6 py-8 text-red-600 dark:text-red-300">
            {getApiErrorMessage(
              error,
              "The shops could not be loaded. Try again in a moment.",
            )}
          </p>
        ) : isPending && !data ? (
          <p className="text-head-sm px-6 py-8 text-gray-600 dark:text-gray-400">
            Loading shops…
          </p>
        ) : rows.length === 0 ? (
          <p className="text-head-sm px-6 py-8 text-gray-600 dark:text-gray-400">
            No shops match these filters yet.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[980px] divide-y divide-gray-200 dark:divide-gray-800">
              <thead className="bg-gray-50 dark:bg-white/[0.02]">
                <tr>
                  {[
                    "Shop",
                    "Brand",
                    "Programme",
                    "Cashback",
                    "Xtra dates",
                    "Orders, 30 days",
                    "Status",
                    "Actions",
                  ].map((h) => (
                    <th
                      key={h}
                      className="text-head-sm-desc px-4 py-3 text-left font-medium tracking-wider text-gray-600 uppercase sm:px-6 dark:text-gray-400"
                    >
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-200 dark:divide-gray-800">
                {rows.map((shop) => (
                  <tr key={shop.id}>
                    <td className="px-4 py-3 sm:px-6">
                      <p
                        data-shop-name
                        className="text-head-sm font-medium text-gray-900 dark:text-white"
                      >
                        {shop.shop_name}
                      </p>
                      <a
                        href={shop.shop_url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-head-sm-desc text-brand-500 dark:text-brand-400 break-all underline underline-offset-2"
                      >
                        {shop.shop_url.replace(/^https:\/\//, "")}
                      </a>
                      {shop.source === "involve_xtra" ? (
                        <div className="mt-1">
                          <Badge size="sm" color="info">
                            From Commissions Xtra
                          </Badge>
                        </div>
                      ) : null}
                    </td>
                    <td className="text-head-sm px-4 py-3 text-gray-900 sm:px-6 dark:text-white">
                      {marketplaceLabel(shop.marketplace)} {shop.country}
                    </td>
                    <td className="text-head-sm px-4 py-3 sm:px-6">
                      {shop.programme ? (
                        <span className="text-gray-900 dark:text-white">
                          {shop.programme.name}
                        </span>
                      ) : (
                        <span className="font-medium text-amber-700 dark:text-amber-600">
                          Programme missing
                        </span>
                      )}
                    </td>
                    <td className="text-head-sm px-4 py-3 text-gray-900 sm:px-6 dark:text-white">
                      {formatShopRate(shop.cashback_rate)}
                    </td>
                    <td className="text-head-sm px-4 py-3 text-gray-900 sm:px-6 dark:text-white">
                      {xtraWindowLabel(shop)}
                    </td>
                    <td
                      data-shop-orders
                      className="text-head-sm px-4 py-3 text-gray-900 sm:px-6 dark:text-white"
                    >
                      {shopOrdersLabel(shop)}
                    </td>
                    <td className="px-4 py-3 sm:px-6">
                      <Badge
                        size="sm"
                        color={shop.enabled ? "success" : "light"}
                      >
                        {shop.enabled ? "On" : "Off"}
                      </Badge>
                    </td>
                    <td className="px-4 py-3 sm:px-6">
                      {canEdit ? (
                        <ControlButton
                          role="secondary"
                          size="S"
                          onClick={() => {
                            setNotice(null);
                            setEditing({ mode: "edit", shop });
                          }}
                        >
                          Edit<span className="sr-only"> {shop.shop_name}</span>
                        </ControlButton>
                      ) : (
                        <span className="text-head-sm-desc text-gray-600 dark:text-gray-400">
                          View only
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {data && data.totalPages > 1 ? (
          <TablePagination
            page={data.page}
            totalPages={data.totalPages}
            firstShown={(data.page - 1) * data.limit + 1}
            lastShown={Math.min(data.page * data.limit, data.total)}
            total={data.total}
            noun="shops"
            onPageChange={setPage}
          />
        ) : null}
      </div>
    </div>
  );
}
