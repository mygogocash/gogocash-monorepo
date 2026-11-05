"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useSearchParams } from "next/navigation";
import { useState } from "react";

import { brandPageHref, formatRate } from "@/components/brand/brandPageDisplay";
import { usePermissions } from "@/hooks/usePermissions";
import { apiClient } from "@/lib/api";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { isSuperadminApiRole } from "@/lib/rbac/roles";
import type { BrandListRow, BrandPagesQuery } from "@/types/brandPages";

import PageHeader from "../PageHeader";
import { ButtonLink } from "../ui/Button";
import Button from "../ui/Button";
import DataTable, { TextCell, type DataTableColumn } from "../ui/DataTable";
import FilterBar from "../ui/FilterBar";
import IdCopy from "../ui/IdCopy";
import StatusPill from "../ui/StatusPill";
import SummaryFrames from "../ui/SummaryFrames";
import BrandLogo from "./BrandLogo";
import {
  brandsCountryChoices,
  countLabel,
  liveProgramCount,
  mainLinkPartner,
  pickBrandsCountry,
} from "./brandsDisplay";
import CountryPicker from "./CountryPicker";
import StateBox from "./StateBox";
import CarriedToast from "../create-brand/CarriedToast";

const PAGE_SIZES = [10, 25, 50] as const;
type StatusFilter = "" | "live" | "inactive";

const COLUMNS: readonly DataTableColumn<BrandListRow>[] = [
  {
    key: "brand",
    header: "Brand",
    width: "minmax(0, 1fr)",
    cell: (row) => (
      <span className="flex min-w-0 items-start gap-3">
        <BrandLogo name={row.name} logo={row.logo} />
        <TextCell strong sub={row.category || undefined}>
          {row.name}
        </TextCell>
      </span>
    ),
  },
  {
    key: "programs",
    header: "Programs",
    width: "120px",
    cell: (row) => (
      <TextCell>
        {countLabel(row.programmes.length, "program", "programs")}
      </TextCell>
    ),
  },
  {
    key: "main",
    header: "Main link",
    width: "minmax(0, 1fr)",
    cell: (row) => {
      if (row.main_link) {
        return (
          <span className="flex min-w-0 flex-col items-start gap-0.5">
            <TextCell sub={row.main_link.name}>
              {mainLinkPartner(row) ?? row.main_link.name}
            </TextCell>
            <IdCopy
              id={row.main_link.offer_id}
              copyLabel={`Copy offer ID ${row.main_link.offer_id}`}
            />
          </span>
        );
      }
      const live = liveProgramCount(row);
      // One live program is always the main link, so "none chosen" means two or more.
      return live > 1 ? (
        <StatusPill
          status="Not chosen yet"
          sub={`Pick one of ${countLabel(live, "program", "programs")}`}
        />
      ) : (
        <span className="text-ggc-ink-muted">
          <TextCell sub="No live program">—</TextCell>
        </span>
      );
    },
  },
  {
    key: "rate",
    header: "Customers see",
    width: "140px",
    cell: (row) =>
      typeof row.customer_rate === "number" ? (
        <TextCell strong>{formatRate(row.customer_rate)}</TextCell>
      ) : (
        <span className="text-ggc-ink-muted">—</span>
      ),
  },
  {
    key: "status",
    header: "Status",
    width: "160px",
    cell: (row) =>
      row.status === "live" ? (
        <StatusPill status="Live" />
      ) : (
        <StatusPill status="Inactive" sub="No live program" />
      ),
  },
];

/** Grey rows in the table's shape while the brands load (states board, 3). */
const SKELETON_ROWS = ["s1", "s2", "s3", "s4", "s5"];
const BAR = "rounded-ggc-pill bg-ggc-subtle block h-2.5";
const SKELETON_COLUMNS: readonly DataTableColumn<string>[] = [
  {
    key: "brand",
    header: "Brand",
    width: "minmax(0, 1fr)",
    cell: () => (
      <span className="flex w-full items-center gap-3">
        <span className="rounded-ggc-lg bg-ggc-subtle h-10 w-10 shrink-0" />
        <span className="flex flex-1 flex-col gap-2">
          <span className={`${BAR} w-3/4`} />
          <span className={`${BAR} w-1/3`} />
        </span>
      </span>
    ),
  },
  ...["programs", "main", "rate", "status"].map((key, index) => ({
    key,
    header: ["Programs", "Main link", "Customers see", "Status"][index],
    width: ["120px", "minmax(0, 1fr)", "140px", "160px"][index],
    cell: () => (
      <span className="flex w-full flex-col gap-2">
        <span className={`${BAR} w-4/5`} />
        <span className={`${BAR} w-1/2`} />
      </span>
    ),
  })),
];

function withAction(
  columns: readonly DataTableColumn<BrandListRow>[],
  country: string,
): DataTableColumn<BrandListRow>[] {
  return [
    ...columns,
    {
      key: "action",
      header: "Action",
      hideHeader: true,
      width: "96px",
      cell: (row) => (
        <ButtonLink
          href={brandPageHref(row, country)}
          variant="secondary"
          size="sm"
        >
          Open<span className="sr-only"> {row.name}</span>
        </ButtonLink>
      ),
    },
  ];
}

/**
 * Brands (redesign Page 6, #3513), list part: one country at a time, the
 * country's brand totals, the Inactive frame that filters the list, and the
 * brands table with the same data, filters and links as today's Brands tab
 * (`GET /admin/brand-pages`). Behind NEXT_PUBLIC_ADMIN_DESIGN_MIX=brands.
 */
export default function BrandsListPage() {
  const searchParams = useSearchParams();
  const { apiRole, countrySet = "all" } = usePermissions();
  const { tabs, more } = brandsCountryChoices(countrySet);
  const country = pickBrandsCountry(searchParams.get("country"), [
    ...tabs,
    ...more,
  ]);

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Brands"
        icon="store"
        subtitle="Each brand is one shop. Its programs are partner tracking links, per country. Members see the main link's rate after GoGoCash's fee."
        actions={
          <>
            <ButtonLink href="/brands?view=links" variant="text">
              All tracking links
            </ButtonLink>
            {isSuperadminApiRole(apiRole) ? (
              <ButtonLink href="/brands/grouping" size="header">
                Group links
              </ButtonLink>
            ) : null}
            <ButtonLink
              href="/brands/create-brand"
              variant="primary"
              size="header"
              icon="plus"
            >
              Create brand
            </ButtonLink>
          </>
        }
      />
      {country ? (
        <>
          <CountryPicker tabs={tabs} more={more} current={country.code} />
          <CountryBrands
            key={country.code}
            code={country.code}
            name={country.name}
          />
        </>
      ) : (
        <StateBox icon="globe" title="No country to show">
          Your admin account has no country in its scope.
        </StateBox>
      )}
      {/* #3513: Create brand's "created" toast, when it lands here. */}
      <CarriedToast />
    </div>
  );
}

function CountryBrands({ code, name }: { code: string; name: string }) {
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState<StatusFilter>("");
  const [multi, setMulti] = useState(false);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<number>(PAGE_SIZES[0]);

  const query: BrandPagesQuery = {
    country: code,
    page,
    limit: pageSize,
    ...(search.trim() ? { search: search.trim() } : {}),
    ...(multi ? { multi: "true" as const } : {}),
    ...(status ? { status } : {}),
  };
  const list = useQuery({
    queryKey: ["brand-pages", "list", query],
    queryFn: () => apiClient.getBrandPages(query),
    placeholderData: keepPreviousData,
  });
  // The frames count the whole country, whatever the filters say. The API
  // gives totals only, so "inactive" is every brand minus the live ones.
  const all = useQuery({
    queryKey: ["brand-pages", "list", { country: code, limit: 1 }],
    queryFn: () => apiClient.getBrandPages({ country: code, limit: 1 }),
  });
  const live = useQuery({
    queryKey: [
      "brand-pages",
      "list",
      { country: code, status: "live", limit: 1 },
    ],
    queryFn: () =>
      apiClient.getBrandPages({ country: code, status: "live", limit: 1 }),
  });

  const total = all.data?.total;
  const liveTotal = live.data?.total;
  const counted = typeof total === "number" && typeof liveTotal === "number";
  const inactiveTotal = counted ? Math.max(0, total - liveTotal) : undefined;

  const resetPage = () => setPage(1);
  const toggleInactive = () => {
    setStatus((was) => (was === "inactive" ? "" : "inactive"));
    resetPage();
  };

  const rows = list.data?.data ?? [];
  const shownTotal = list.data?.total ?? 0;
  const filtered = Boolean(search.trim()) || multi || status !== "";
  const listName =
    status === "inactive"
      ? `Inactive brands in ${name}`
      : status === "live"
        ? `Live brands in ${name}`
        : `${name} brands`;

  return (
    <>
      <SummaryFrames
        totals={[
          {
            label: `Brands in ${name}`,
            value: counted ? total.toLocaleString("en-US") : "—",
            unit: counted && total === 1 ? "brand" : "brands",
            sub: counted
              ? `${liveTotal.toLocaleString("en-US")} live · ${inactiveTotal?.toLocaleString("en-US")} inactive`
              : undefined,
            barLabel: counted
              ? `Live ${liveTotal}, inactive ${inactiveTotal}`
              : "Counting brands",
            segments: counted
              ? [
                  { value: liveTotal, color: "green" },
                  { value: inactiveTotal ?? 0, color: "grey" },
                ]
              : [],
          },
        ]}
        types={[
          {
            key: "inactive",
            label: "Inactive",
            color: "grey",
            value: counted ? (inactiveTotal ?? 0).toLocaleString("en-US") : "—",
            unit: inactiveTotal === 1 ? "brand" : "brands",
            sub: "members don't see them",
            title: "Show only inactive brands",
            pressedTitle: "Show all brands",
          },
        ]}
        pressedKey={status === "inactive" ? "inactive" : null}
        onToggle={toggleInactive}
      />

      <section
        aria-labelledby="brands-list-title"
        className="flex flex-col gap-3"
      >
        <div className="flex flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2
              id="brands-list-title"
              className="text-ggc-card-title text-ggc-ink m-0 font-bold"
            >
              Brands
            </h2>
            {list.data ? (
              <span className="rounded-ggc-pill bg-ggc-subtle text-ggc-caption text-ggc-ink-muted px-2 py-0.5 tabular-nums">
                {rows.length} of {shownTotal.toLocaleString("en-US")}
              </span>
            ) : null}
          </div>
          <p className="text-ggc-body text-ggc-ink-muted m-0">
            {listName}, A to Z. Customers see the main link&apos;s rate after
            GoGoCash&apos;s fee.
          </p>
        </div>

        <FilterBar
          searchLabel="Search brands"
          searchPlaceholder="Brand, program or partner"
          searchValue={search}
          onSearchChange={(value) => {
            setSearch(value);
            resetPage();
          }}
          filters={[
            {
              label: "Status",
              value: status,
              options: [
                { value: "", label: "All statuses" },
                { value: "live", label: "Live" },
                { value: "inactive", label: "Inactive" },
              ],
              onChange: (value) => {
                setStatus(value as StatusFilter);
                resetPage();
              },
            },
            {
              label: "Programs",
              value: multi ? "multi" : "",
              options: [
                { value: "", label: "All brands" },
                { value: "multi", label: "More than one program" },
              ],
              onChange: (value) => {
                setMulti(value === "multi");
                resetPage();
              },
            },
          ]}
        />

        {list.isError ? (
          <StateBox
            icon="crossCircle"
            title="The brands could not be loaded"
            alert
            action={
              <Button variant="secondary" onClick={() => void list.refetch()}>
                Try again
              </Button>
            }
          >
            {getApiErrorMessage(list.error)}
          </StateBox>
        ) : !list.data ? (
          <div aria-busy="true">
            <DataTable
              title="Loading brands"
              columns={SKELETON_COLUMNS}
              rows={SKELETON_ROWS}
              rowKey={(key) => key}
              minWidth={880}
            />
          </div>
        ) : rows.length === 0 ? (
          <StateBox
            icon="search"
            title={
              search.trim()
                ? `No brands match "${search.trim()}" in ${name}`
                : filtered
                  ? `No brands match these filters in ${name}`
                  : `No brands in ${name} yet`
            }
            action={
              <ButtonLink href="/brands/create-brand" variant="secondary">
                Create brand
              </ButtonLink>
            }
          >
            {filtered
              ? "Check the spelling, or search by program or partner. Brands in other countries are under their own tab."
              : "A brand shows here once it has a program in this country."}
          </StateBox>
        ) : (
          <DataTable
            title="Brands"
            columns={withAction(COLUMNS, code)}
            rows={rows}
            rowKey={(row) => row.brand_id ?? row.offer_id ?? row.name}
            minWidth={880}
            pager={{
              page,
              pageSize,
              total: shownTotal,
              pageSizeOptions: PAGE_SIZES,
              onPageChange: setPage,
              onPageSizeChange: (size) => {
                setPageSize(size);
                resetPage();
              },
            }}
          />
        )}
      </section>
    </>
  );
}
