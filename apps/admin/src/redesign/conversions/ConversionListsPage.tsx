"use client";

import type {
  AdminV2ConversionListCounts,
  AdminV2ConversionSearchKey,
} from "@gogocash/contracts";
import {
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";

import { useLiveMarketFilterOptions } from "@/hooks/useLiveMarketFilterOptions";
import { usePermissions } from "@/hooks/usePermissions";
import { apiClient } from "@/lib/api";
import { exportConversionListCsv } from "@/lib/api/adminV2ConversionsPartnersApi";
import { getConversionListSummary } from "@/lib/api/adminV2SharedApi";
import { downloadCsv } from "@/lib/csvExport";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { marketDisplayName } from "@/lib/marketFilter";
import { conversionDisplayName } from "@/lib/offerDisplay";
import { canFetchForCountrySet } from "@/lib/rbac";
import type { ConversionQuery, ResponseConversion } from "@/types/api";

import PageHeader from "../PageHeader";
import { EMPTY_VALUE } from "../format";
import Button, { ButtonLink } from "../ui/Button";
import DataTable, {
  TextCell,
  type DataTableColumn,
  type DataTableStacked,
} from "../ui/DataTable";
import DateTimeCell from "../ui/DateTimeCell";
import DetailPanelDock from "../ui/DetailPanelDock";
import FilterBar from "../ui/FilterBar";
import { DEFAULT_PAGE_SIZE } from "../ui/Pager";
import MemberCell from "../ui/MemberCell";
import RefusalLine, { useRefusalFocus } from "../ui/RefusalLine";
import StateBlock from "../ui/StateBlock";
import SummaryFrames, { type SummaryType } from "../ui/SummaryFrames";
import Toast, { type ToastMessage } from "../ui/Toast";
import { isRefusal } from "../ui/refusal";
import ConversionPanel, { ConversionStatus } from "./ConversionPanel";
import { readConversionAgain, readOneConversion } from "./conversionListApi";
import {
  SEARCH_BY_OPTIONS,
  STATUS_FILTER_OPTIONS,
  canExportConversions,
  canReadAgainFromPartner,
  conversionCountry,
  conversionCountsReady,
  conversionCurrency,
  conversionExportReady,
  conversionFirstOrderId,
  conversionHoldLink,
  conversionListHref,
  conversionMemberId,
  conversionMemberName,
  conversionMoney,
  conversionOriginalMoney,
  exportFileName,
  exportQuery,
  filtersFromUrl,
  panelCopy,
  pressedFrame,
  sameAddress,
  summaryQuery,
  type ConversionFilters,
  type ConversionRow,
  type Reread,
  type StatusFilter,
  type StatusFrame,
} from "./conversionListModel";

/** The react-query root for this page's reads; a re-read invalidates it. */
const QUERY_ROOT = ["conversion", "lists"] as const;
const SEARCH_DEBOUNCE_MS = 300;
const COUNT = new Intl.NumberFormat("en-US");
const NO_ANSWER = "the server did not answer.";
/** The UTF-8 byte-order mark, so a spreadsheet reads Thai and Vietnamese. */
const BOM = "\uFEFF";

const FRAMES: readonly {
  key: StatusFrame;
  label: string;
  color: SummaryType["color"];
}[] = [
  { key: "pending", label: "Pending", color: "gold" },
  { key: "approved", label: "Approved", color: "mint" },
  { key: "rejected", label: "Rejected", color: "red" },
];

function conversions(count: number) {
  return count === 1 ? "conversion" : "conversions";
}

/**
 * The three status frames. A count the server did not send (an answer with no
 * `summary`, or a frame left out of it) is drawn "—", never 0 (#5375 review);
 * `counts` null draws all three without numbers.
 */
function frameTypes(
  counts: Partial<AdminV2ConversionListCounts> | null,
): SummaryType[] {
  return FRAMES.map((frame) => {
    const count = counts?.[frame.key];
    const known = typeof count === "number" && Number.isFinite(count);
    return {
      key: frame.key,
      label: frame.label,
      color: frame.color,
      value: known ? COUNT.format(count) : EMPTY_VALUE,
      unit: conversions(known ? count : 0),
      title: `Show only ${frame.label.toLowerCase()} conversions`,
      pressedTitle: "Show all conversions",
    };
  });
}

/**
 * Below 768px a conversion is a card (#5707 S12): headed by its ID, with the
 * shop, the member, the order and the commission, its status beside the
 * heading and View as its action. When sits under More details. No h2 sits
 * between the page's h1 and the list, so the cards are h2.
 */
const CONVERSION_STACKED: DataTableStacked<ConversionRow> = {
  title: (row) => `Conversion ${row.conversion_id}`,
  status: "status",
  facts: ["shop", "member", "order", "commission"],
  action: "action",
  headingLevel: 2,
};

/**
 * Conversion lists (redesign tab 20, #4205). Behind
 * NEXT_PUBLIC_ADMIN_DESIGN_MIX=conversions on `/conversion` (every tab but
 * `created`).
 *
 * Boards: 1A Conversion lists, 1B One opened, 1C No match, 1D Loading,
 * 1E Could not load. Support and ops find any order a partner reported and
 * check its status, commission and member. Read only: no admin sets a status
 * by hand; "Read again from the partner" re-pulls one row. The status counts
 * (#4361) and Export (#4364, BE-23) read the server.
 */
export default function ConversionListsPage() {
  const queryClient = useQueryClient();
  const router = useRouter();
  const searchParams = useSearchParams();
  const { apiRole, can, countrySet = "all", isHq } = usePermissions();
  const canFetch = canFetchForCountrySet(countrySet);
  const { countries, options: marketOptions } = useLiveMarketFilterOptions();

  const countsReady = conversionCountsReady();
  const exportReady = conversionExportReady();
  const mayExport = canExportConversions(apiRole);
  const mayReadAgain = canReadAgainFromPartner(apiRole, can);

  // Links from other pages: `?search=<user id>`, `?key=conversion_id&search=`,
  // `?status=`, `?market=`.
  const fromUrl = filtersFromUrl((name) => searchParams?.get(name) ?? null);
  const tab = searchParams?.get("tab") ?? null;
  const currentQuery = searchParams?.toString() ?? "";
  const currentHref = currentQuery
    ? `/conversion?${currentQuery}`
    : "/conversion";
  const [searchInput, setSearchInput] = useState(fromUrl.search);
  const [search, setSearch] = useState(fromUrl.search);
  const [key, setKey] = useState<AdminV2ConversionSearchKey>(fromUrl.key);
  const [status, setStatus] = useState<StatusFilter>(fromUrl.status);
  const [market, setMarket] = useState(fromUrl.market);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<number>(DEFAULT_PAGE_SIZE);
  const [opened, setOpened] = useState<ConversionRow | null>(null);
  // Each conversion's last re-read that worked, by conversion ID.
  const [rereads, setRereads] = useState<ReadonlyMap<number, Reread>>(
    () => new Map(),
  );
  const [toast, setToast] = useState<ToastMessage | null>(null);

  // The address follows the Country and Status, so that view is linkable and
  // survives a refresh; a part the page does not offer is dropped (#1890).
  // The search is never written (see `conversionListHref`).
  const href = conversionListHref(tab, { search, key, status, market });

  // A link to this page while it is open (the global search's
  // `/conversion?key=conversion_id&search=N`) changes only the address: take
  // all its filters, from page 1. The page's own writes come back as its own
  // address, so they change nothing here.
  const [seenQuery, setSeenQuery] = useState(currentQuery);
  if (currentQuery !== seenQuery) {
    setSeenQuery(currentQuery);
    if (!sameAddress(currentHref, href)) {
      setSearchInput(fromUrl.search);
      setSearch(fromUrl.search);
      setKey(fromUrl.key);
      setStatus(fromUrl.status);
      setMarket(fromUrl.market);
      setPage(1);
    }
  }

  useEffect(() => {
    if (!sameAddress(href, currentHref)) {
      router.replace(href, { scroll: false });
    }
  }, [href, currentHref, router]);

  useEffect(() => {
    const timer = setTimeout(
      () => setSearch(searchInput.trim()),
      SEARCH_DEBOUNCE_MS,
    );
    return () => clearTimeout(timer);
  }, [searchInput]);

  // A new search starts at page 1.
  const [searched, setSearched] = useState(search);
  if (searched !== search) {
    setSearched(search);
    setPage(1);
  }

  const filters: ConversionFilters = { search, key, status, market };
  const listParams: ConversionQuery = { page, limit: pageSize };
  if (search) {
    listParams.search = search;
    listParams.key = key;
  }
  if (status) listParams.status = status;
  if (market) listParams.market = market;

  const listQ = useQuery<ResponseConversion>({
    queryKey: [...QUERY_ROOT, "list", listParams, countrySet],
    queryFn: () => apiClient.getConversion(listParams),
    enabled: canFetch,
    placeholderData: keepPreviousData,
    // Partners and other pages (Held conversions, Read again) move these
    // rows, and the frames are read on every visit: so is the list.
    refetchOnMount: "always",
    retry: false,
  });

  const countsParams = summaryQuery(filters);
  const countsQ = useQuery({
    queryKey: [...QUERY_ROOT, "summary", countsParams, countrySet],
    queryFn: () => getConversionListSummary(countsParams),
    enabled: countsReady && canFetch,
    // Read on every visit, and the frames wait for that read (see `frames`),
    // so a frame never shows the last visit's count beside a list read now
    // (#5375 review). `staleTime: 0` reads again a search the page comes back
    // to, which the frames would otherwise wait on for good.
    staleTime: 0,
    refetchOnMount: "always",
    retry: false,
  });

  // A Try again that comes back refused takes the button away with it, so
  // focus goes to the refusal's words (rules 8 and 11, #5363).
  const countsRefused = countsQ.isError && isRefusal(countsQ.error);
  const { ref: countsRefusalRef, retried: retriedCounts } =
    useRefusalFocus(countsRefused);
  const listRefused = listQ.isError && isRefusal(listQ.error);
  const { ref: listRefusalRef, retried: retriedList } =
    useRefusalFocus(listRefused);

  // One re-read at a time, whichever conversion is open: switching rows never
  // re-enables the button or loses the first one's outcome.
  const readAgain = useMutation({
    mutationFn: async (conversionId: number): Promise<Reread> => {
      await readConversionAgain(conversionId);
      // The re-pull worked. A list that loads from now on has it.
      const at = Date.now();
      // Reload this page's reads, then read this one conversion back: it may
      // have left a filtered list (a pending order the partner has since
      // approved), or the list reload may fail and keep its older rows, and
      // the panel must not show an older copy as the latest.
      await queryClient.invalidateQueries({ queryKey: QUERY_ROOT });
      return readOneConversion(conversionId).then(
        (row): Reread =>
          row
            ? { at, row, reason: null }
            : { at, row: null, reason: "The server did not return it." },
        (error: unknown): Reread => ({
          at,
          row: null,
          reason: getApiErrorMessage(error, NO_ANSWER),
        }),
      );
    },
    onSuccess: (reread, conversionId) => {
      setRereads((was) => new Map(was).set(conversionId, reread));
      setToast({
        title: "Conversion read again",
        text: reread.row
          ? `Conversion ${conversionId} shows what the partner sends now.`
          : `Conversion ${conversionId} was read again, but loading it back failed. ${reread.reason}`,
      });
    },
    onError: (error, conversionId) => {
      setToast({
        title: "Could not read it again",
        text: `Conversion ${conversionId}: ${getApiErrorMessage(error, NO_ANSWER)}`,
      });
    },
  });

  const exporter = useMutation({
    mutationFn: () => exportConversionListCsv(exportQuery(filters)),
    onSuccess: (csv) => {
      const fileName = exportFileName(new Date());
      downloadCsv(fileName, csv.startsWith(BOM) ? csv : `${BOM}${csv}`);
      setToast({ title: "Export done", text: fileName });
    },
  });

  const rows: readonly ConversionRow[] = canFetch
    ? ((listQ.data?.data ?? []) as ConversionRow[])
    : [];
  const total = canFetch ? (listQ.data?.pagination?.total ?? 0) : 0;

  // A page past the end (a re-read moved its last row out of the filter):
  // step back to the last page that has rows, pager and all.
  const lastPage = Math.max(1, Math.ceil(total / pageSize));
  if (
    canFetch &&
    listQ.isSuccess &&
    !listQ.isPlaceholderData &&
    page > lastPage
  ) {
    setPage(lastPage);
  }

  const panel = opened
    ? panelCopy(
        opened,
        { rows, loadedAt: listQ.dataUpdatedAt },
        rereads.get(opened.conversion_id),
      )
    : null;
  const shown = panel?.row ?? null;
  const filtered = Boolean(search || status || market);
  // The re-read outcome that belongs to the open conversion, if any.
  const readAgainFailed =
    shown && readAgain.isError && readAgain.variables === shown.conversion_id
      ? getApiErrorMessage(readAgain.error, NO_ANSWER)
      : null;

  const pickStatus = (next: StatusFilter) => {
    setStatus(next);
    setPage(1);
  };
  // A finished re-read's failure is cleared on a new row; a running one is
  // kept, so its result still arrives (as a toast) and the button stays off.
  // What a re-read brought back is kept: the panel shows it while it is the
  // newest copy (`panelCopy`).
  const forgetFinishedReadAgain = () => {
    if (!readAgain.isPending) readAgain.reset();
  };
  const open = (row: ConversionRow) => {
    forgetFinishedReadAgain();
    setOpened(row);
  };
  const close = () => {
    forgetFinishedReadAgain();
    setOpened(null);
  };
  const clearFilters = () => {
    setSearchInput("");
    setSearch("");
    setStatus("");
    setMarket("");
    setPage(1);
  };

  const countryOptions = [
    { value: "", label: "All countries" },
    ...marketOptions
      .filter((option) => option.value)
      .map((option) => ({
        value: option.value,
        label:
          countries.find((country) => country.iso2 === option.value)?.name ??
          marketDisplayName(option.value),
      })),
  ];
  const searchBy =
    SEARCH_BY_OPTIONS.find((option) => option.value === key) ??
    SEARCH_BY_OPTIONS[1];

  const columns: readonly DataTableColumn<ConversionRow>[] = [
    {
      key: "when",
      header: "When",
      width: "96px",
      cell: (row) => <DateTimeCell value={row.datetime_conversion} />,
    },
    {
      key: "shop",
      header: "Shop",
      width: "minmax(120px, 1.4fr)",
      // The conversion's name and ID: kept in view while the table scrolls.
      pin: "start",
      cell: (row) => (
        <TextCell
          strong
          sub={conversionCountry(row) ?? undefined}
          id={{
            value: String(row.conversion_id),
            copyLabel: `Copy conversion ID ${row.conversion_id}`,
          }}
        >
          {conversionDisplayName(row)}
        </TextCell>
      ),
    },
    {
      key: "member",
      header: "Member",
      width: "204px",
      cell: (row) => {
        const id = conversionMemberId(row);
        if (!id) return <TextCell>{EMPTY_VALUE}</TextCell>;
        // D3: the username over the ID; the kit cell shows the ID alone,
        // with "Copy user ID", when there is none.
        return <MemberCell name={conversionMemberName(row)} id={id} />;
      },
    },
    {
      key: "order",
      header: "Order",
      // The order ID and its copy button never wrap.
      width: "minmax(144px, 1fr)",
      type: "money",
      cell: (row) => {
        const orderId = conversionFirstOrderId(row);
        return (
          <TextCell
            strong
            // Vietnam and Philippines rows: the partner's own amount under
            // the USD one (founder, 2 Nov 2026).
            sub={conversionOriginalMoney(row, "sale") ?? undefined}
            id={
              orderId
                ? { value: orderId, copyLabel: `Copy order ID ${orderId}` }
                : undefined
            }
          >
            {conversionMoney(row.sale_amount, conversionCurrency(row))}
          </TextCell>
        );
      },
    },
    {
      key: "commission",
      header: "Commission",
      width: "minmax(100px, 120px)",
      type: "money",
      cell: (row) => (
        <TextCell
          strong
          sub={conversionOriginalMoney(row, "commission") ?? undefined}
        >
          {conversionMoney(row.payout, conversionCurrency(row))}
        </TextCell>
      ),
    },
    {
      key: "status",
      header: "Status",
      width: "minmax(96px, 0.9fr)",
      // A Held row links to the page that lists its hold: Held conversions,
      // where release lives (founder, 2 Nov 2026), or Unclaimed for an
      // untagged-link order. Both pages are head office only, so a country
      // team gets the pill alone. A link, never a release from here.
      cell: (row) => {
        const hold = isHq ? conversionHoldLink(row) : null;
        return hold ? (
          <span className="flex flex-col items-start gap-1">
            <ConversionStatus row={row} />
            <ButtonLink variant="text" href={hold.href}>
              {hold.label}
            </ButtonLink>
          </span>
        ) : (
          <ConversionStatus row={row} />
        );
      },
    },
    {
      key: "action",
      header: "Action",
      hideHeader: true,
      width: "72px",
      pin: "end",
      cell: (row) => (
        <Button
          size="sm"
          variant="secondary"
          aria-label={`View conversion ${row.conversion_id}`}
          onClick={() => open(row)}
        >
          View
        </Button>
      ),
    },
  ];

  let frames: ReactNode;
  if (!canFetch) {
    // No country in scope: nothing to count, so no frames to press.
    frames = null;
  } else if (!countsReady) {
    // The group names what waits, so a screen reader hears more than the
    // kit's "Waiting on the server" twice.
    frames = (
      <div role="group" aria-label="Status counts">
        <StateBlock variant="waiting">
          <SummaryFrames
            totals={[]}
            types={frameTypes(null)}
            typeMinWidth={180}
          />
        </StateBlock>
      </div>
    );
  } else if (countsRefused) {
    // Trying again cannot change a refusal (rule 11).
    frames = (
      <RefusalLine
        ref={countsRefusalRef}
        error={countsQ.error}
        about="Could not load the status counts."
      />
    );
  } else if (countsQ.isError) {
    frames = (
      <StateBlock
        variant="error"
        what="the status counts"
        reason={getApiErrorMessage(countsQ.error, NO_ANSWER)}
        onRetry={() => {
          retriedCounts();
          void countsQ.refetch();
        }}
      />
    );
  } else if (!countsQ.isSuccess || !countsQ.isFetchedAfterMount) {
    // Until this visit's read answers, never the cached counts (#5375 review).
    frames = (
      <StateBlock
        variant="loading"
        shape="frames"
        count={3}
        label="Loading the status counts"
      />
    );
  } else {
    frames = (
      <SummaryFrames
        totals={[]}
        // An answer with no `summary` draws the frames without numbers.
        types={frameTypes(countsQ.data?.summary?.counts ?? null)}
        typeMinWidth={180}
        pressedKey={pressedFrame(status)}
        onToggle={(next) =>
          pickStatus(status === next ? "" : (next as StatusFrame))
        }
      />
    );
  }

  let exportControl: ReactNode = null;
  if (mayExport && canFetch) {
    exportControl = exportReady ? (
      <Button
        variant="secondary"
        icon="download"
        onClick={() => exporter.mutate()}
        disabled={exporter.isPending}
      >
        Export
      </Button>
    ) : (
      <div role="group" aria-label="Export">
        <StateBlock variant="waiting">
          <Button variant="secondary" icon="download" disabled>
            Export
          </Button>
        </StateBlock>
      </div>
    );
  }

  let body: ReactNode;
  if (!canFetch) {
    body = (
      <StateBlock
        variant="empty"
        title="No country to show"
        text="Your admin account has no country in its scope. Ask a super admin to add one."
      />
    );
  } else if (
    listQ.isPending ||
    // The last list's answer stays on screen while this one loads; its
    // emptiness is not this list's (#5812 review r3, M1).
    (listQ.isPlaceholderData && rows.length === 0)
  ) {
    body = (
      <StateBlock
        variant="loading"
        shape="rows"
        count={5}
        label="Loading conversions"
      />
    );
  } else if (listRefused) {
    // Trying again cannot change a refusal (rule 11).
    body = (
      <RefusalLine
        ref={listRefusalRef}
        error={listQ.error}
        about="Could not load conversions."
      />
    );
  } else if (listQ.isError) {
    body = (
      <StateBlock
        variant="error"
        what="conversions"
        reason={getApiErrorMessage(listQ.error, NO_ANSWER)}
        onRetry={() => {
          retriedList();
          void listQ.refetch();
        }}
      />
    );
  } else if (rows.length === 0) {
    body = filtered ? (
      <StateBlock
        variant="empty"
        title="No conversions match these filters"
        text="Check the ID and the field in Search by, or clear the filters to see every conversion."
        onClearFilters={clearFilters}
      />
    ) : (
      <StateBlock
        variant="empty"
        title="No conversions yet"
        text="Orders the partners report show here."
      />
    );
  } else {
    body = (
      <DataTable
        title="Conversions"
        columns={columns}
        rows={rows}
        rowKey={(row) => String(row.conversion_id)}
        selectedKey={shown ? String(shown.conversion_id) : null}
        stacked={CONVERSION_STACKED}
        pager={{
          page,
          pageSize,
          total,
          onPageChange: setPage,
          onPageSizeChange: (size) => {
            setPageSize(size);
            setPage(1);
          },
        }}
      />
    );
  }

  return (
    <div className="relative flex min-h-[calc(100dvh-10rem)] flex-col gap-5">
      <PageHeader
        timeZoneNote="viewer"
        title="Conversion lists"
        icon="grid"
        subtitle="Find any order a partner reported and check its status, commission and member. No admin sets a status by hand."
      />

      {frames}

      <section
        aria-label="Conversions"
        aria-busy={listQ.isFetching}
        className="flex min-w-0 flex-col gap-3"
      >
        <div className="flex flex-wrap items-end gap-3">
          <div className="min-w-0 flex-[1_1_640px]">
            <FilterBar
              searchLabel="Search conversions"
              searchPlaceholder={searchBy.label}
              searchValue={searchInput}
              onSearchChange={setSearchInput}
              filters={[
                {
                  label: "Country",
                  value: market,
                  options: countryOptions,
                  onChange: (value) => {
                    setMarket(value);
                    setPage(1);
                  },
                },
                {
                  label: "Status",
                  value: status,
                  options: STATUS_FILTER_OPTIONS,
                  onChange: (value) => pickStatus(value as StatusFilter),
                },
                {
                  label: "Search by",
                  value: key,
                  options: SEARCH_BY_OPTIONS,
                  onChange: (value) => {
                    setKey(value as AdminV2ConversionSearchKey);
                    setPage(1);
                  },
                },
              ]}
            />
          </div>
          {/* pb-1 matches the FilterBar row's own bottom padding. */}
          {exportControl ? <div className="pb-1">{exportControl}</div> : null}
        </div>
        {exporter.isError ? (
          <p role="alert" className="text-ggc-body text-ggc-danger m-0">
            {`Could not export. ${getApiErrorMessage(exporter.error, NO_ANSWER)}`}
          </p>
        ) : null}
        {body}
      </section>

      <DetailPanelDock>
        <ConversionPanel
          row={shown}
          onClose={close}
          readAgain={
            mayReadAgain && shown
              ? {
                  onRun: () => readAgain.mutate(shown.conversion_id),
                  pending: readAgain.isPending,
                  error: readAgainFailed,
                  stale: panel?.stale ?? null,
                }
              : null
          }
        />
      </DetailPanelDock>

      <Toast message={toast} onClose={() => setToast(null)} />
    </div>
  );
}
