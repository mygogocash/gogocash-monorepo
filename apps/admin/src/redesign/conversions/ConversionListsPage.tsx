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
import { useSearchParams } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";

import { useLiveMarketFilterOptions } from "@/hooks/useLiveMarketFilterOptions";
import { usePermissions } from "@/hooks/usePermissions";
import { apiClient } from "@/lib/api";
import { exportConversionListCsv } from "@/lib/api/adminV2ConversionsPartnersApi";
import { getConversionListSummary } from "@/lib/api/adminV2SharedApi";
import { downloadCsv } from "@/lib/csvExport";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { marketDisplayName, parseMarketFilter } from "@/lib/marketFilter";
import { conversionDisplayName } from "@/lib/offerDisplay";
import { canFetchForCountrySet } from "@/lib/rbac";
import type { ConversionQuery, ResponseConversion } from "@/types/api";

import PageHeader from "../PageHeader";
import { EMPTY_VALUE } from "../format";
import Button from "../ui/Button";
import DataTable, { TextCell, type DataTableColumn } from "../ui/DataTable";
import DateTimeCell from "../ui/DateTimeCell";
import DetailPanelDock from "../ui/DetailPanelDock";
import FilterBar from "../ui/FilterBar";
import IdCopy from "../ui/IdCopy";
import MemberCell from "../ui/MemberCell";
import StateBlock from "../ui/StateBlock";
import SummaryFrames, { type SummaryType } from "../ui/SummaryFrames";
import Toast, { type ToastMessage } from "../ui/Toast";
import ConversionPanel, { ConversionStatus } from "./ConversionPanel";
import { readConversionAgain } from "./conversionListApi";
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
  conversionMemberId,
  conversionMemberName,
  conversionMoney,
  exportFileName,
  exportQuery,
  pressedFrame,
  searchKeyFromUrl,
  summaryQuery,
  type ConversionFilters,
  type ConversionRow,
  type StatusFilter,
  type StatusFrame,
} from "./conversionListModel";

/** The react-query root for this page's reads; a re-read invalidates it. */
const QUERY_ROOT = ["conversion", "lists"] as const;
const SEARCH_DEBOUNCE_MS = 300;
const COUNT = new Intl.NumberFormat("en-US");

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

/** The three status frames; `counts` null draws them without numbers. */
function frameTypes(counts: AdminV2ConversionListCounts | null): SummaryType[] {
  return FRAMES.map((frame) => {
    const count = counts?.[frame.key] ?? 0;
    return {
      key: frame.key,
      label: frame.label,
      color: frame.color,
      value: counts ? COUNT.format(count) : EMPTY_VALUE,
      unit: conversions(count),
      title: `Show only ${frame.label.toLowerCase()} conversions`,
      pressedTitle: "Show all conversions",
    };
  });
}

/**
 * Conversion lists (redesign tab 20, #4205). Behind
 * NEXT_PUBLIC_ADMIN_DESIGN_MIX=conversions on `/conversion` (every tab but
 * `created`).
 *
 * Boards: 1A Conversion lists, 1B One opened, 1C No match, 1D Loading,
 * 1E Could not load. Support and ops find any order a partner reported and
 * check its status, commission and member. Read only: no admin sets a status
 * by hand; "Read again from the partner" re-pulls one row. The status counts
 * (#4361) and Export (#4364) wait on the server until their routes ship.
 */
export default function ConversionListsPage() {
  const queryClient = useQueryClient();
  const searchParams = useSearchParams();
  const { apiRole, can, countrySet = "all" } = usePermissions();
  const canFetch = canFetchForCountrySet(countrySet);
  const { countries, options: marketOptions } = useLiveMarketFilterOptions();

  const countsReady = conversionCountsReady();
  const exportReady = conversionExportReady();
  const mayExport = canExportConversions(apiRole);
  const mayReadAgain = canReadAgainFromPartner(apiRole, can);

  // Links from other pages: `?search=<user id>`, `?key=conversion_id&search=`.
  const [searchInput, setSearchInput] = useState(
    () => searchParams?.get("search")?.trim() ?? "",
  );
  const [search, setSearch] = useState(searchInput);
  const [key, setKey] = useState<AdminV2ConversionSearchKey>(() =>
    searchKeyFromUrl(searchParams?.get("key")),
  );
  const [status, setStatus] = useState<StatusFilter>("");
  const [market, setMarket] = useState(
    () => parseMarketFilter(searchParams?.get("market")) ?? "",
  );
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [opened, setOpened] = useState<ConversionRow | null>(null);
  const [toast, setToast] = useState<ToastMessage | null>(null);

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
    retry: false,
  });

  const countsParams = summaryQuery(filters);
  const countsQ = useQuery({
    queryKey: [...QUERY_ROOT, "summary", countsParams, countrySet],
    queryFn: () => getConversionListSummary(countsParams),
    enabled: countsReady && canFetch,
    retry: false,
  });

  const readAgain = useMutation({
    mutationFn: (conversionId: number) => readConversionAgain(conversionId),
    onSuccess: async (_data, conversionId) => {
      setToast({
        title: "Conversion read again",
        text: `Conversion ${conversionId} shows what the partner sends now.`,
      });
      await queryClient.invalidateQueries({ queryKey: QUERY_ROOT });
    },
  });

  const exporter = useMutation({
    mutationFn: () => exportConversionListCsv(exportQuery(filters)),
    onSuccess: (csv) => {
      const fileName = exportFileName(new Date());
      downloadCsv(fileName, csv.startsWith("﻿") ? csv : `﻿${csv}`);
      setToast({ title: "Export done", text: fileName });
    },
  });

  const rows: readonly ConversionRow[] = canFetch
    ? ((listQ.data?.data ?? []) as ConversionRow[])
    : [];
  const total = canFetch ? (listQ.data?.pagination?.total ?? 0) : 0;
  const shown = opened
    ? (rows.find((row) => row.conversion_id === opened.conversion_id) ?? opened)
    : null;
  const filtered = Boolean(search || status || market);

  const pickStatus = (next: StatusFilter) => {
    setStatus(next);
    setPage(1);
  };
  const open = (row: ConversionRow) => {
    readAgain.reset();
    setOpened(row);
  };
  const close = () => {
    readAgain.reset();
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
      width: "minmax(0, 1.4fr)",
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
        const name = conversionMemberName(row);
        return name ? (
          <MemberCell name={name} id={id} />
        ) : (
          <IdCopy id={id} copyLabel={`Copy user ID ${id}`} />
        );
      },
    },
    {
      key: "order",
      header: "Order",
      width: "minmax(0, 1fr)",
      cell: (row) => {
        const orderId = conversionFirstOrderId(row);
        return (
          <TextCell
            strong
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
      width: "120px",
      cell: (row) => (
        <TextCell strong>
          {conversionMoney(row.payout, conversionCurrency(row))}
        </TextCell>
      ),
    },
    {
      key: "status",
      header: "Status",
      width: "minmax(0, 0.9fr)",
      cell: (row) => <ConversionStatus row={row} />,
    },
    {
      key: "action",
      header: "Action",
      hideHeader: true,
      width: "72px",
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
  if (!countsReady) {
    frames = (
      <StateBlock variant="waiting">
        <SummaryFrames
          totals={[]}
          types={frameTypes(null)}
          typeMinWidth={180}
        />
      </StateBlock>
    );
  } else if (countsQ.isError) {
    frames = (
      <StateBlock
        variant="error"
        what="the status counts"
        reason={getApiErrorMessage(countsQ.error, "the server did not answer.")}
        onRetry={() => void countsQ.refetch()}
      />
    );
  } else if (canFetch && !countsQ.data) {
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
        types={frameTypes(countsQ.data?.summary.counts ?? null)}
        typeMinWidth={180}
        pressedKey={pressedFrame(status)}
        onToggle={(next) =>
          pickStatus(status === next ? "" : (next as StatusFrame))
        }
      />
    );
  }

  let exportControl: ReactNode = null;
  if (mayExport) {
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
      <StateBlock variant="waiting">
        <Button variant="secondary" icon="download" disabled>
          Export
        </Button>
      </StateBlock>
    );
  }

  let body: ReactNode;
  if (canFetch && listQ.isPending) {
    body = (
      <StateBlock
        variant="loading"
        shape="rows"
        count={5}
        label="Loading conversions"
      />
    );
  } else if (listQ.isError) {
    body = (
      <StateBlock
        variant="error"
        what="conversions"
        reason={getApiErrorMessage(listQ.error, "the server did not answer.")}
        onRetry={() => void listQ.refetch()}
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
            {`Could not export. ${getApiErrorMessage(exporter.error, "the server did not answer.")}`}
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
                  error: readAgain.isError
                    ? getApiErrorMessage(
                        readAgain.error,
                        "the server did not answer.",
                      )
                    : null,
                }
              : null
          }
        />
      </DetailPanelDock>

      <Toast message={toast} onClose={() => setToast(null)} />
    </div>
  );
}
