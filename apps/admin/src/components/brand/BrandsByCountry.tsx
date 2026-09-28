"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";

import { RemoteOrBlobImage } from "@/components/common/RemoteOrBlobImage";
import Badge from "@/components/ui/badge/Badge";
import { TablePagination } from "@/components/common/TablePagination";
import SearchBar from "@/components/ui/button/SearchBar";
import SortByDropdown from "@/components/ui/button/SortByDropdown";
import { ControlButton, ControlLink } from "@/components/ui/control/Control";
import {
  CONTROL_BASE,
  controlHeight,
  controlPadding,
  controlRole,
  controlText,
} from "@/components/ui/control/controlTokens";
import { usePermissions } from "@/hooks/usePermissions";
import { apiClient } from "@/lib/api";
import { isSuperadminApiRole } from "@/lib/rbac/roles";
import { pathImage } from "@/utils/helper";
import type { BrandListRow, BrandPagesQuery } from "@/types/brandPages";

import {
  brandCountryTabs,
  brandPageHref,
  countryLabel,
  formatRate,
} from "./brandPageDisplay";
import ProgrammeStateTag from "./ProgrammeStateTag";

const PAGE_SIZE = 20;

/**
 * Brands › pick a country › one row per brand, with every programme (tracking
 * link) of that brand inside. A link not grouped into a brand yet shows as a
 * one-programme row and opens its own page.
 */
export default function BrandsByCountry() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { apiRole, countrySet = "all" } = usePermissions();
  const tabs = brandCountryTabs(countrySet);
  const fromUrl = searchParams.get("country")?.toUpperCase();
  const [country, setCountry] = useState<string>(
    tabs.find((t) => t.code === fromUrl)?.code ?? tabs[0]?.code ?? "TH",
  );
  const [search, setSearch] = useState("");
  const [multi, setMulti] = useState<"" | "multi">("");
  const [status, setStatus] = useState<"" | "live" | "inactive">("");
  const [page, setPage] = useState(1);

  const query: BrandPagesQuery = {
    country,
    page,
    limit: PAGE_SIZE,
    ...(search.trim() ? { search: search.trim() } : {}),
    ...(multi ? { multi: "true" as const } : {}),
    ...(status ? { status } : {}),
  };

  const { data, isPending, isError } = useQuery({
    queryKey: ["brand-pages", "list", query],
    queryFn: () => apiClient.getBrandPages(query),
    placeholderData: keepPreviousData,
    enabled: tabs.length > 0,
  });

  const pickCountry = (code: string) => {
    setCountry(code);
    setPage(1);
    router.replace(`/brands?country=${code}`, { scroll: false });
  };

  const rows = data?.data ?? [];

  return (
    <div className="rounded-2xl border border-gray-200 bg-white dark:border-gray-800 dark:bg-white/[0.03]">
      <div className="border-b border-gray-200 px-4 py-5 sm:px-6 dark:border-gray-800">
        <div className="flex flex-col gap-5">
          <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
            <div className="min-w-0">
              <h3 className="text-head-md font-medium text-gray-800 dark:text-white">
                Brands
              </h3>
              <p className="text-head-md-desc mt-1 text-gray-600 dark:text-gray-400">
                {countryLabel(country)}: {(data?.total ?? 0).toLocaleString()}{" "}
                {data?.total === 1 ? "brand" : "brands"}
              </p>
              <p className="text-head-sm-desc mt-1 text-gray-600 dark:text-gray-400">
                Pick a country first. Each row is one brand; its programmes and
                main link show this country. Worldwide brands show in every
                country.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Link
                href="/brands?view=links"
                className="text-head-sm-desc text-brand-500 dark:text-brand-400 underline underline-offset-2"
              >
                All tracking links
              </Link>
              {isSuperadminApiRole(apiRole) ? (
                <ControlLink href="/brands/grouping">Group links</ControlLink>
              ) : null}
              <ControlButton
                role="primary"
                onClick={() => router.push("/brands/create-brand")}
              >
                New Brand
              </ControlButton>
            </div>
          </div>

          <div
            role="tablist"
            aria-label="Country"
            className="flex flex-wrap gap-2"
          >
            {tabs.map((tab) => {
              const selected = tab.code === country;
              return (
                <button
                  key={tab.code}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  onClick={() => pickCountry(tab.code)}
                  className={`${CONTROL_BASE} ${controlHeight("L")} ${controlPadding("L")} ${controlText("L")} ${controlRole(selected ? "primary" : "secondary")}`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <SearchBar
              id="brand-pages-search"
              type="search"
              autoComplete="off"
              placeholder="Search brand or partner"
              aria-label="Search brand or partner"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
              className="sm:w-[260px]"
            />
            <SortByDropdown
              aria-label="Status"
              value={status}
              onChange={(e) => {
                setStatus(e.target.value as "" | "live" | "inactive");
                setPage(1);
              }}
            >
              <option value="">All statuses</option>
              <option value="live">Live</option>
              <option value="inactive">Inactive</option>
            </SortByDropdown>
            <SortByDropdown
              aria-label="Programmes"
              value={multi}
              onChange={(e) => {
                setMulti(e.target.value === "multi" ? "multi" : "");
                setPage(1);
              }}
            >
              <option value="">All brands</option>
              <option value="multi">More than one programme</option>
            </SortByDropdown>
          </div>
        </div>
      </div>

      {isError ? (
        <p className="text-head-sm px-6 py-8 text-red-600 dark:text-red-300">
          The brands could not be loaded. Try again in a moment.
        </p>
      ) : isPending && !data ? (
        <p className="text-head-sm px-6 py-8 text-gray-600 dark:text-gray-400">
          Loading brands…
        </p>
      ) : rows.length === 0 ? (
        <p className="text-head-sm px-6 py-8 text-gray-600 dark:text-gray-400">
          No brands in {countryLabel(country)} match these filters.
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[920px] divide-y divide-gray-200 dark:divide-gray-800">
            <thead className="bg-gray-50 dark:bg-white/[0.02]">
              <tr>
                {[
                  "Brand",
                  "Programmes",
                  "Main link",
                  "Customers see",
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
              {rows.map((row) => (
                <BrandRow
                  key={row.brand_id ?? row.offer_id}
                  row={row}
                  country={country}
                />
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
          noun="brands"
          onPageChange={setPage}
        />
      ) : null}
    </div>
  );
}

function BrandRow({ row, country }: { row: BrandListRow; country: string }) {
  const logo = row.logo ? pathImage(row.logo) : "";
  return (
    <tr>
      <td className="px-4 py-3 sm:px-6">
        <div className="flex items-center gap-3">
          {logo ? (
            <RemoteOrBlobImage
              className="h-10 w-10 rounded-lg object-contain"
              src={logo}
              alt={row.name}
              width={40}
              height={40}
            />
          ) : (
            <div className="text-head-sm-desc flex h-10 w-10 items-center justify-center rounded-lg bg-gray-100 text-gray-600 dark:bg-white/[0.06] dark:text-gray-400">
              —
            </div>
          )}
          <div className="min-w-0">
            <p
              data-brand-name
              className="text-head-sm font-medium text-gray-900 dark:text-white"
            >
              {row.name}
            </p>
            {row.category ? (
              <p className="text-head-sm-desc text-gray-600 dark:text-gray-400">
                {row.category}
              </p>
            ) : null}
            {row.worldwide ? (
              <Badge size="sm" color="primary">
                Worldwide
              </Badge>
            ) : null}
          </div>
        </div>
      </td>
      <td className="px-4 py-3 sm:px-6">
        <p className="text-head-sm font-medium text-gray-900 dark:text-white">
          {row.programmes.length}
        </p>
        <div className="mt-1 flex flex-wrap gap-1">
          {row.programmes.map((p) => (
            <span
              key={p.offer_id}
              title={p.name}
              className="text-head-sm-desc rounded-md bg-gray-100 px-2 py-0.5 font-medium text-gray-800 dark:bg-white/[0.06] dark:text-gray-300"
            >
              {p.partner}
            </span>
          ))}
        </div>
      </td>
      <td className="text-head-sm px-4 py-3 sm:px-6">
        {row.main_link ? (
          <span className="text-gray-900 dark:text-white">
            {row.main_link.name}
          </span>
        ) : (
          <span className="font-medium text-amber-700 dark:text-amber-600">
            Not chosen yet
          </span>
        )}
      </td>
      <td className="text-head-sm px-4 py-3 text-gray-900 sm:px-6 dark:text-white">
        {formatRate(row.customer_rate)}
      </td>
      <td className="px-4 py-3 sm:px-6">
        <ProgrammeStateTag state={row.status} />
      </td>
      <td className="px-4 py-3 sm:px-6">
        <ControlLink href={brandPageHref(row, country)} size="S">
          Open<span className="sr-only"> {row.name}</span>
        </ControlLink>
      </td>
    </tr>
  );
}
