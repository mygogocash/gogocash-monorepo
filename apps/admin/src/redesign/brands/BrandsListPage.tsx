"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";

import type {
  AdminV2BrandListCounts,
  AdminV2ProgramState,
} from "@gogocash/contracts";

import { brandPageHref, formatRate } from "@/components/brand/brandPageDisplay";
import { usePermissions } from "@/hooks/usePermissions";
import { apiClient } from "@/lib/api";
import { getBrandListSummary } from "@/lib/api/adminV2BrandsMarketingApi";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { isSuperadminApiRole } from "@/lib/rbac/roles";
import type { BrandListRow, BrandPagesQuery } from "@/types/brandPages";

import { EMPTY_VALUE, formatDateTimeLine } from "../format";
import PageHeader from "../PageHeader";
import { ButtonLink } from "../ui/Button";
import Button from "../ui/Button";
import DataTable, { TextCell, type DataTableColumn } from "../ui/DataTable";
import FilterBar from "../ui/FilterBar";
import IdCopy from "../ui/IdCopy";
import RefusalLine, { useRefusalFocus } from "../ui/RefusalLine";
import { isRefusal } from "../ui/refusal";
import StateBlock from "../ui/StateBlock";
import StatusPill from "../ui/StatusPill";
import SummaryFrames, {
  type ChartColor,
  type SummaryTotal,
} from "../ui/SummaryFrames";
import BrandLogo from "./BrandLogo";
import {
  brandsCountryChoices,
  countLabel,
  liveProgramCount,
  mainLinkPartner,
  pickBrandsCountry,
  withBrandCounts,
} from "./brandsDisplay";
import {
  BRANDS_STATE_WORDS,
  brandsClearPatch,
  brandsPagePatch,
  brandsProgramsPatch,
  brandsSizePatch,
  brandsStatePatch,
  brandsViewCorrection,
  parseBrandsMulti,
  parseBrandsPageSize,
  parseBrandsState,
  type BrandsStateWord,
} from "./brandsAddress";
import CountryPicker from "./CountryPicker";
import StateBox from "./StateBox";
import { focusFilterRow } from "../ui/focusFilterRow";
import { useAddressView } from "../ui/useAddressView";

/** The program states with a frame of their own (S7 from #3112, #3971). */
type FrameState = Extract<
  AdminV2ProgramState,
  "pending_review" | "hidden_by_partner" | "cashback_not_allowed"
>;

/**
 * One status choice for the list: a brand's status (`status`) or a frame's
 * program state (`state`). The Status filter and the frames set the same
 * choice, so the API never gets both.
 */
type StatusFilter = "" | BrandsStateWord;

/**
 * The frames for a program state, in the board's order. The summary counts
 * programs by state, so each frame's number is programs; its filter keeps the
 * brands with one or more programs in that state (`GET /admin/brand-pages`
 * `state`), so the list counts brands.
 */
const STATE_FRAMES: readonly {
  key: FrameState;
  label: string;
  color: ChartColor;
  count: (counts: AdminV2BrandListCounts) => number;
  sub: string;
  /** Completes "Brands …": what the filtered list holds. */
  brands: string;
}[] = [
  {
    key: "pending_review",
    label: "Waiting for review",
    color: "blue",
    count: (counts) => counts.programs_pending_review,
    sub: "waiting for the partner",
    brands: "with a program waiting for review",
  },
  {
    key: "hidden_by_partner",
    label: "Paused",
    color: "gold",
    count: (counts) => counts.programs_hidden_by_partner,
    sub: "paused by the partner",
    brands: "with a paused program",
  },
  {
    key: "cashback_not_allowed",
    label: "Cashback not allowed",
    color: "red",
    count: (counts) => counts.programs_cashback_not_allowed,
    sub: "partner's rule · can't go live",
    brands: "with a program that does not allow cashback",
  },
];

/** A Status choice or frame key as an address word, or none for "All statuses". */
function parseStateChoice(value: string): BrandsStateWord | null {
  return BRANDS_STATE_WORDS.find((word) => word === value) ?? null;
}

function stateFrame(filter: StatusFilter) {
  return STATE_FRAMES.find((frame) => frame.key === filter) ?? null;
}

/** The list query's part for one status choice. */
function statusQuery(
  filter: StatusFilter,
): Pick<BrandPagesQuery, "status" | "state"> {
  if (filter === "live" || filter === "inactive") return { status: filter };
  return filter ? { state: filter } : {};
}

function count(n: number): string {
  return n.toLocaleString("en-US");
}

/** What the count chip beside each country tab counts on this page. */
const BRAND_UNIT = { one: "brand", many: "brands" } as const;

/**
 * The board's "Programs in <country>" frame (Brands.dc.html, list frames):
 * every program the country's rows hold, by state. As on the brand page
 * (`programCounts`), rejected and cashback-not-allowed programs read as
 * inactive, so the four parts add up to the total.
 */
function programsTotal(
  name: string,
  counts: AdminV2BrandListCounts | undefined,
): SummaryTotal {
  const label = `Programs in ${name}`;
  if (!counts) {
    return {
      label,
      value: EMPTY_VALUE,
      unit: "programs",
      barLabel: "Counting programs",
      segments: [],
    };
  }
  const parts: readonly {
    n: number;
    word: string;
    bar: string;
    color: ChartColor;
  }[] = [
    { n: counts.programs_live, word: "live", bar: "Live", color: "green" },
    {
      n: counts.programs_pending_review,
      word: "waiting",
      bar: "waiting for review",
      color: "blue",
    },
    {
      n: counts.programs_hidden_by_partner,
      word: "paused",
      bar: "paused",
      color: "gold",
    },
    {
      n:
        counts.programs_inactive +
        counts.programs_rejected +
        counts.programs_cashback_not_allowed,
      word: "inactive",
      bar: "inactive",
      color: "grey",
    },
  ];
  const total = parts.reduce((sum, part) => sum + part.n, 0);
  return {
    label,
    value: count(total),
    unit: total === 1 ? "program" : "programs",
    sub:
      parts
        .filter((part) => part.n > 0)
        .map((part) => `${count(part.n)} ${part.word}`)
        .join(" · ") || undefined,
    barLabel: parts.map((part) => `${part.bar} ${part.n}`).join(", "),
    segments: parts.map((part) => ({ value: part.n, color: part.color })),
  };
}

/**
 * Where focus goes when Try again brings a read back (rule 8): the pressed
 * button goes with the error, so focus lands on `ref` rather than the page
 * body. Call `retried` from Try again; `landed` turns true when the read is
 * drawn. Focus the admin has moved since stays where it is, and only the
 * Try again that was pressed moves it, once.
 */
function useRetryLanding<T extends HTMLElement>(landed: boolean) {
  const ref = useRef<T>(null);
  const pressed = useRef(false);
  useEffect(() => {
    if (!landed || !pressed.current) return;
    pressed.current = false;
    const active = document.activeElement;
    if (!active || active === document.body || !active.isConnected) {
      ref.current?.focus();
    }
  }, [landed]);
  const retried = useCallback(() => {
    pressed.current = true;
  }, []);
  return { ref, retried };
}

/** The line over counts a re-read could not refresh (review r1, M1). */
function staleCountsWords(asOf: string, error: unknown): string {
  const when = formatDateTimeLine(asOf);
  const from =
    when === EMPTY_VALUE
      ? "They may be out of date."
      : `These are from ${when}.`;
  return `Could not refresh the counts. ${from} ${getApiErrorMessage(error)}`;
}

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

/** What the frames show of the country's summary read. */
type CountsRead = {
  /** The picked country's counts; undefined while they load or failed. */
  counts: AdminV2BrandListCounts | undefined;
  /** Why the read failed, when it did and no counts are shown. */
  error: unknown;
  /**
   * A re-read failed (not refused) while the last counts stay shown: when
   * the server counted those, why the re-read failed, and when it did.
   */
  stale: { asOf: string; error: unknown; failedAt: number } | null;
  /** A read is on its way, so Try again would only repeat it. */
  reading: boolean;
  retry: () => void;
};

/**
 * Brands (redesign Page 6, #3513), list part: one country at a time, each
 * country tab's brand count, the country's brand and program totals, the Waiting for
 * review, Paused, Cashback not allowed and Inactive frames that filter the
 * list, and the brands table with the same data, filters and links as
 * today's Brands tab (`GET /admin/brand-pages`). The counts are one read,
 * `GET /admin/brand-pages/summary` (#3971). Behind
 * NEXT_PUBLIC_ADMIN_DESIGN_MIX=brands.
 */
export default function BrandsListPage() {
  const searchParams = useSearchParams();
  const { apiRole, countrySet = "all" } = usePermissions();
  const { tabs, more } = brandsCountryChoices(countrySet);
  const country = pickBrandsCountry(searchParams.get("country"), [
    ...tabs,
    ...more,
  ]);
  const code = country?.code ?? null;

  // The counts change with every brand or program saved elsewhere, so they
  // are read again on every visit and every time a tab is picked again, as
  // the list under them is (`staleTime: 0`, review r1, L1). The tab counts do
  // not depend on the country, so they stay drawn while another country's
  // summary loads; the frames never show the last country's counts
  // (`isPlaceholderData`).
  const summary = useQuery({
    queryKey: ["brand-pages", "summary", code],
    queryFn: () => getBrandListSummary({ country: code ?? "" }),
    enabled: code !== null,
    // A refused read's counts are not kept while another country's loads
    // (review r2, L1): they stay dropped until that country's read lands.
    placeholderData: (previous, previousQuery) =>
      previousQuery?.state.error && isRefusal(previousQuery.state.error)
        ? undefined
        : previous,
    refetchOnMount: "always",
    staleTime: 0,
  });
  // A refused re-read drops what the server gave before, tab counts too: the
  // admin may no longer see this country. Any other failed re-read keeps the
  // last counts, with a line that says when they are from (review r1, M1).
  const refusedNow = summary.isError && isRefusal(summary.error);
  const block = refusedNow ? undefined : summary.data?.summary;
  const items = block?.items;
  const counts = summary.isPlaceholderData ? undefined : block?.counts;
  const read: CountsRead = {
    counts,
    error: summary.isError && !counts ? summary.error : null,
    stale:
      summary.isError && block && counts
        ? {
            asOf: block.asOf,
            error: summary.error,
            failedAt: summary.errorUpdatedAt,
          }
        : null,
    reading: summary.isFetching,
    retry: () => void summary.refetch(),
  };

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
          <CountryPicker
            tabs={withBrandCounts(tabs, items)}
            more={withBrandCounts(more, items)}
            countUnit={BRAND_UNIT}
            current={country.code}
          />
          <CountryBrands
            key={country.code}
            code={country.code}
            name={country.name}
            read={read}
          />
        </>
      ) : (
        <StateBox icon="globe" title="No country to show">
          Your admin account has no country in its scope.
        </StateBox>
      )}
    </div>
  );
}

function CountryBrands({
  code,
  name,
  read,
}: {
  code: string;
  name: string;
  read: CountsRead;
}) {
  // A typed search (a brand, program or partner name) stays in this
  // component. The status, Programs, page and Show are in the address
  // (#5707 S13); the country tab drops them by linking to its own address.
  const address = useAddressView();
  const { replace } = address;
  const status: StatusFilter = parseBrandsState(address.params) ?? "";
  const multi = parseBrandsMulti(address.params);
  const pageSize = parseBrandsPageSize(address.params);
  const [search, setSearch] = useState("");
  // The address page was chosen under one search. The render after a new
  // search still has the old address page, so it reads page 1 (a flag set
  // during that render never reaches the committed one). The old page stays
  // ignored until the address page changes. A deep link's page stays.
  const [pageSearch, setPageSearch] = useState(search);
  const [seenPage, setSeenPage] = useState(address.page);
  if (address.page !== seenPage) {
    setSeenPage(address.page);
    setPageSearch(search);
  }
  const page = pageSearch === search ? address.page : 1;

  useEffect(() => {
    const patch = brandsViewCorrection(address.params);
    if (Object.keys(patch).length > 0) replace(patch);
  }, [address.params, replace]);

  const query: BrandPagesQuery = {
    country: code,
    page,
    limit: pageSize,
    ...(search.trim() ? { search: search.trim() } : {}),
    ...(multi ? { multi: "true" as const } : {}),
    ...statusQuery(status),
  };
  const list = useQuery({
    queryKey: ["brand-pages", "list", query],
    queryFn: () => apiClient.getBrandPages(query),
    placeholderData: keepPreviousData,
    // "N of M" counts too, and a brand page changes these rows.
    refetchOnMount: "always",
  });

  // The frames count the whole country, whatever the filters say.
  const { counts, error: countsError, stale } = read;
  const refused = countsError !== null && isRefusal(countsError);
  // A Try again that comes back refused takes the button away with it, so
  // focus goes to the refusal's words (rule 8, #5363).
  const { ref: refusalRef, retried } = useRefusalFocus(refused);
  // A Try again that brings the counts back takes the button away too, so
  // focus lands on the counts, never on the page body. Fresh counts can be
  // the same object as the old ones (the query client shares equal data),
  // so this keys on the line going, not on the counts changing.
  const { ref: countsRef, retried: retriedCounts } =
    useRetryLanding<HTMLDivElement>(counts !== undefined && stale === null);
  const retryCounts = () => {
    if (read.reading) return;
    retriedCounts();
    retried();
    read.retry();
  };

  const listRefused = list.isError && isRefusal(list.error);
  // The list's Try again: the server's words and focus on them for a
  // refusal, focus on the list's heading when the brands come back.
  const { ref: listRefusalRef, retried: retriedListRefusal } =
    useRefusalFocus(listRefused);
  const { ref: listHeadingRef, retried: retriedList } =
    useRetryLanding<HTMLHeadingElement>(
      list.data !== undefined && !list.isError,
    );
  const retryList = () => {
    // One read at a time, as the counts' Try again (review r2, L2).
    if (list.isFetching) return;
    retriedList();
    retriedListRefusal();
    void list.refetch();
  };

  const total = counts ? counts.brands_live + counts.brands_inactive : null;

  const toggleFrame = (key: string) => {
    const word = parseStateChoice(key);
    replace(brandsStatePatch(word === null || status === word ? null : word));
  };

  const rows = list.data?.data ?? [];
  // A deep link or Back to a page the list no longer fills steps back to
  // page 1 once the read has settled.
  const stalePage =
    list.isSuccess && !list.isPlaceholderData && page > 1 && rows.length === 0;
  useEffect(() => {
    if (stalePage) replace({ page: null });
  }, [stalePage, replace]);
  const shownTotal = list.data?.total ?? 0;
  const filtered = Boolean(search.trim()) || multi || status !== "";
  const pickedFrame = stateFrame(status);
  const listName = pickedFrame
    ? `Brands ${pickedFrame.brands} in ${name}`
    : status === "inactive"
      ? `Inactive brands in ${name}`
      : status === "live"
        ? `Live brands in ${name}`
        : `${name} brands`;

  return (
    <>
      <div
        ref={countsRef}
        role="group"
        aria-label={`Counts in ${name}`}
        tabIndex={-1}
        className="flex flex-col gap-3 outline-none"
      >
        {refused ? (
          <RefusalLine ref={refusalRef} error={countsError} />
        ) : countsError !== null ? (
          <StateBlock
            variant="error"
            what="the brand counts"
            reason={getApiErrorMessage(countsError)}
            onRetry={retryCounts}
          />
        ) : (
          <>
            {stale ? (
              <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                {/* Keyed by the failure, so the same words are read out
                    again when Try again fails again. */}
                <p
                  key={stale.failedAt}
                  role="alert"
                  className="text-ggc-body text-ggc-danger m-0"
                >
                  {staleCountsWords(stale.asOf, stale.error)}
                </p>
                <Button
                  variant="secondary"
                  onClick={retryCounts}
                  // Not `disabled`: focus stays on it while it reads.
                  aria-disabled={read.reading || undefined}
                >
                  Try again
                </Button>
              </div>
            ) : null}
            <SummaryFrames
              totals={[
                {
                  label: `Brands in ${name}`,
                  value: counts && total !== null ? count(total) : "—",
                  unit: total === 1 ? "brand" : "brands",
                  sub: counts
                    ? `${count(counts.brands_live)} live · ${count(counts.brands_inactive)} inactive`
                    : undefined,
                  barLabel: counts
                    ? `Live ${counts.brands_live}, inactive ${counts.brands_inactive}`
                    : "Counting brands",
                  segments: counts
                    ? [
                        { value: counts.brands_live, color: "green" },
                        { value: counts.brands_inactive, color: "grey" },
                      ]
                    : [],
                },
                programsTotal(name, counts),
              ]}
              types={[
                ...STATE_FRAMES.map((frame) => {
                  const n = counts ? frame.count(counts) : null;
                  return {
                    key: frame.key,
                    label: frame.label,
                    color: frame.color,
                    value: n === null ? "—" : count(n),
                    unit: n === 1 ? "program" : "programs",
                    sub: frame.sub,
                    title: `Show only brands ${frame.brands}`,
                    pressedTitle: "Show all brands",
                  };
                }),
                {
                  key: "inactive",
                  label: "Inactive",
                  color: "grey",
                  value: counts ? count(counts.brands_inactive) : "—",
                  unit: counts?.brands_inactive === 1 ? "brand" : "brands",
                  sub: "members don't see them",
                  title: "Show only inactive brands",
                  pressedTitle: "Show all brands",
                },
              ]}
              pressedKey={status === "inactive" || pickedFrame ? status : null}
              onToggle={toggleFrame}
            />
          </>
        )}
      </div>

      <section
        aria-labelledby="brands-list-title"
        className="flex flex-col gap-3"
      >
        <div className="flex flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2
              ref={listHeadingRef}
              id="brands-list-title"
              tabIndex={-1}
              className="text-ggc-card-title text-ggc-ink m-0 font-bold outline-none"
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
            replace(brandsPagePatch(1));
          }}
          filters={[
            {
              label: "Status",
              value: status,
              options: [
                { value: "", label: "All statuses" },
                { value: "live", label: "Live" },
                { value: "inactive", label: "Inactive" },
                ...STATE_FRAMES.map((frame) => ({
                  value: frame.key,
                  label: frame.label,
                })),
              ],
              onChange: (value) => {
                replace(brandsStatePatch(parseStateChoice(value)));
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
                replace(brandsProgramsPatch(value === "multi"));
              },
            },
          ]}
        />

        {listRefused ? (
          // Trying again cannot change a refusal (rule 11).
          <RefusalLine ref={listRefusalRef} error={list.error} />
        ) : list.isError ? (
          <StateBox
            icon="warning"
            title="The brands could not be loaded"
            alert
            action={
              <Button
                variant="secondary"
                onClick={retryList}
                // Not `disabled`: focus stays on it while it reads (review r2, L2).
                aria-disabled={list.isFetching || undefined}
              >
                Try again
              </Button>
            }
          >
            {getApiErrorMessage(list.error)}
          </StateBox>
        ) : !list.data ||
          // The last list's answer stays on screen while this one loads; its
          // emptiness is not this list's (#5812 review r3, M1).
          (list.isPlaceholderData && rows.length === 0) ? (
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
              filtered ? (
                <Button
                  variant="secondary"
                  onClick={(event) => {
                    setSearch("");
                    replace(brandsClearPatch());
                    // The button goes with the empty box (#5812 review L2).
                    focusFilterRow(event.currentTarget);
                  }}
                >
                  Clear filters
                </Button>
              ) : (
                <ButtonLink href="/brands/create-brand" variant="secondary">
                  Create brand
                </ButtonLink>
              )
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
            stacked={{
              title: (row) => row.name,
              status: "status",
              facts: ["programs", "main", "rate"],
              action: "action",
            }}
            pager={{
              page,
              pageSize,
              total: shownTotal,
              onPageChange: (next) => replace(brandsPagePatch(next)),
              onPageSizeChange: (size) => replace(brandsSizePatch(size)),
            }}
          />
        )}
      </section>
    </>
  );
}
