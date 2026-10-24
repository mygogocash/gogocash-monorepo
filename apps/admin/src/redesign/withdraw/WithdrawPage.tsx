"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { useLiveMarketFilterOptions } from "@/hooks/useLiveMarketFilterOptions";
import { usePermissions } from "@/hooks/usePermissions";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { canFetchForCountrySet } from "@/lib/rbac";
import {
  parseWithdrawStatusFilter,
  WITHDRAW_STATUS_FILTER_OPTIONS,
} from "@/lib/withdrawStatusFilter";
import { marketCellLabel } from "@/lib/marketFilter";
import type { DataWithdrawsList, WithdrawSummary } from "@/types/api";

import PageHeader from "../PageHeader";
import { formatDateTimeLine, formatMoney } from "../format";
import Button, { ButtonLink } from "../ui/Button";
import DataTable, { TextCell, type DataTableColumn } from "../ui/DataTable";
import DateTimeCell from "../ui/DateTimeCell";
import FilterBar, {
  type FilterBarSelect,
  type FilterBarSelects,
} from "../ui/FilterBar";
import { CopyButton } from "../ui/IdCopy";
import MemberCell from "../ui/MemberCell";
import Notice from "../ui/Notice";
import StatusPill from "../ui/StatusPill";
import SummaryFrames, {
  type ChartColor,
  type SummaryTotal,
  type SummaryType,
} from "../ui/SummaryFrames";
import WithdrawPanel from "./WithdrawPanel";
import { canDecideWithdrawals, canMarkWithdrawPaid } from "./withdrawActions";
import {
  amountLines,
  isOpenRequest,
  memberName,
  payToSummary,
  withdrawPill,
  type PayoutKind,
} from "./withdrawModel";
import {
  listQueryFor,
  parseWithdrawFilters,
  parseWithdrawView,
  withdrawHref,
  type WithdrawFilters,
  type WithdrawView,
} from "./withdrawView";
import {
  useRefreshWithdraw,
  useWithdrawList,
  useWithdrawSummary,
} from "./useWithdrawData";

const SEARCH_DEBOUNCE_MS = 300;

const METHOD_LABELS: Record<PayoutKind, string> = {
  bank: "Bank transfer",
  promptpay: "PromptPay",
  crypto: "Crypto",
};

/** Swatches and bar segments: `chart-*` tokens only, never text. */
const METHOD_COLORS: Record<PayoutKind, ChartColor> = {
  bank: "grey",
  promptpay: "blue",
  crypto: "mint",
};

const METHOD_FILTER_OPTIONS = [
  { value: "", label: "All methods" },
  { value: "bank", label: "Bank transfer" },
  { value: "promptpay", label: "PromptPay" },
  { value: "crypto", label: "Crypto" },
] as const;

function requestsUnit(count: number) {
  return count === 1 ? "request" : "requests";
}

/** One THB line: converted crypto legs make it "≈" (#3509). */
function thbLine(amount: number, approx: boolean) {
  return `${approx ? "≈ " : ""}${formatMoney(amount)}`;
}

function ErrorLine({
  error,
  fallback,
  onRetry,
}: {
  error: unknown;
  fallback: string;
  onRetry: () => void;
}) {
  return (
    <div
      role="alert"
      className="rounded-ggc-xl border-ggc-line text-ggc-body flex flex-wrap items-center gap-3 border px-4 py-3"
    >
      <span className="text-ggc-danger flex-auto">
        {getApiErrorMessage(error, fallback)}
      </span>
      <Button variant="secondary" size="sm" onClick={onRetry}>
        Try again
      </Button>
    </div>
  );
}

function methodBucket(summary: WithdrawSummary | undefined, key: PayoutKind) {
  return summary?.byMethod.find((bucket) => bucket.key === key);
}

/**
 * The Withdraw page, redesign Page 2 (#3509; boards Option2, Option2Pending
 * and Panel, approved 14-15 Oct 2026): summary frames, then All requests,
 * with the Pending and Transferred sub-pages and the side panel for one
 * request. Behind NEXT_PUBLIC_ADMIN_DESIGN_MIX=withdraw.
 */
export default function WithdrawPage() {
  const router = useRouter();
  const params = useSearchParams();
  const view = parseWithdrawView(params);
  const filters = parseWithdrawFilters(params);
  const viewHref = withdrawHref(view, filters);

  const { countrySet = "all", apiRole, can } = usePermissions();
  const inScope = canFetchForCountrySet(countrySet);
  const canDecide = canDecideWithdrawals(apiRole, can);
  const canMarkPaid = canMarkWithdrawPaid(apiRole, can);
  const { options: marketOptions } = useLiveMarketFilterOptions();

  const [search, setSearch] = useState("");
  const [appliedSearch, setAppliedSearch] = useState("");
  const searchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (searchTimer.current) clearTimeout(searchTimer.current);
    },
    [],
  );
  const onSearchChange = (value: string) => {
    setSearch(value);
    if (searchTimer.current) clearTimeout(searchTimer.current);
    searchTimer.current = setTimeout(
      () => setAppliedSearch(value.trim()),
      SEARCH_DEBOUNCE_MS,
    );
  };

  // Paging belongs to one list: a new view, filter or search starts at page 1.
  const listKey = `${viewHref}|${appliedSearch}`;
  const [paging, setPaging] = useState({ key: listKey, page: 1, size: 10 });
  const page = paging.key === listKey ? paging.page : 1;
  const pageSize = paging.size;

  const query = {
    ...listQueryFor(view, filters),
    search: appliedSearch || undefined,
    page,
    limit: pageSize,
  };
  const list = useWithdrawList(query, inScope);
  const summary = useWithdrawSummary(filters.market, inScope);
  const awaiting = useWithdrawList(
    {
      status: "awaiting_payout_details",
      method: filters.method,
      market: filters.market,
      page: 1,
      limit: 1,
    },
    inScope && view.view === "pending",
  );

  const rows: readonly DataWithdrawsList[] = inScope
    ? (list.data?.data ?? [])
    : [];
  const total = inScope ? (list.data?.pagination.total ?? 0) : 0;

  // The panel belongs to the view it was opened on.
  const [selected, setSelected] = useState<{
    row: DataWithdrawsList;
    on: string;
  } | null>(null);
  const openRow =
    selected && selected.on === viewHref
      ? (rows.find((row) => row._id === selected.row._id) ?? selected.row)
      : null;
  const [done, setDone] = useState<{ text: string; on: string } | null>(null);
  const refresh = useRefreshWithdraw();

  const go = (nextView: WithdrawView, nextFilters: WithdrawFilters = filters) =>
    router.push(withdrawHref(nextView, nextFilters), { scroll: false });
  const setFilter = (patch: WithdrawFilters) =>
    router.replace(withdrawHref(view, { ...filters, ...patch }), {
      scroll: false,
    });

  const data = summary.data;
  const statusSelect: FilterBarSelect = {
    label: "Status",
    value: filters.status ?? "",
    options: WITHDRAW_STATUS_FILTER_OPTIONS,
    onChange: (value) =>
      setFilter({ status: parseWithdrawStatusFilter(value) }),
  };
  const methodSelect: FilterBarSelect = {
    label: "Payout method",
    value: filters.method ?? "",
    options: METHOD_FILTER_OPTIONS,
    onChange: (value) =>
      setFilter({ method: (value || undefined) as PayoutKind | undefined }),
  };
  const marketSelect: FilterBarSelect = {
    label: "Market",
    value: filters.market ?? "",
    options: marketOptions,
    onChange: (value) => setFilter({ market: value || undefined }),
  };
  const selects: FilterBarSelects =
    view.view === "overview"
      ? [statusSelect, methodSelect, marketSelect]
      : view.view === "pending"
        ? [methodSelect, marketSelect]
        : [marketSelect];

  const columns: DataTableColumn<DataWithdrawsList>[] = [
    {
      key: "created",
      header: "Created",
      width: "104px",
      cell: (row) => <DateTimeCell value={row.createdAt} />,
    },
    {
      key: "member",
      header: "Member",
      width: "204px",
      cell: (row) =>
        row.user_id?._id ? (
          <MemberCell name={memberName(row)} id={row.user_id._id} />
        ) : (
          <TextCell strong>Deleted member</TextCell>
        ),
    },
    {
      key: "payTo",
      header: "Pay to",
      width: "minmax(0, 1.2fr)",
      cell: (row) => {
        const payTo = payToSummary(row);
        return (
          <span className="flex min-w-0 flex-col items-start gap-0.5">
            <span className="text-ggc-body text-ggc-ink [overflow-wrap:anywhere]">
              {payTo.name}
            </span>
            <span className="flex max-w-full items-center gap-0.5">
              <span className="font-ggc-mono text-ggc-id text-ggc-ink-muted whitespace-nowrap">
                {payTo.reference}
              </span>
              {payTo.copyValue ? (
                <CopyButton
                  value={payTo.copyValue}
                  label={`Copy payout account of ${memberName(row)}`}
                />
              ) : null}
            </span>
            {payTo.manual ? (
              <span className="text-ggc-caption text-ggc-ink-faint">
                Manual payout
              </span>
            ) : null}
          </span>
        );
      },
    },
    {
      key: "market",
      header: "Market",
      width: "64px",
      cell: (row) => <TextCell>{marketCellLabel(row.market)}</TextCell>,
    },
    {
      key: "transfer",
      header: "Transfer",
      width: "minmax(0, 1fr)",
      cell: (row) => {
        const amounts = amountLines(row);
        return (
          <TextCell strong sub={amounts.breakdown}>
            {amounts.transfer}
          </TextCell>
        );
      },
    },
    {
      key: "status",
      header: "Status",
      width: "132px",
      cell: (row) => <StatusPill {...withdrawPill(row.status)} />,
    },
    {
      key: "action",
      header: "Action",
      hideHeader: true,
      width: "88px",
      cell: (row) => {
        const verb = isOpenRequest(row.status) ? "Review" : "View";
        return (
          <Button
            variant="secondary"
            size="sm"
            aria-label={`${verb} request from ${memberName(row)}`}
            onClick={() => setSelected({ row, on: viewHref })}
          >
            {verb}
          </Button>
        );
      },
    },
  ];

  let header: ReactNode;
  let tableTitle = "All requests";
  let tableNote: string | null = null;
  let emptyText = "No requests match these filters.";

  if (view.view === "overview") {
    const pending = data?.pending;
    const transferred = data?.transferred;
    const dash = summary.isPending ? "—" : 0;
    const totals: SummaryTotal[] = [
      {
        label: "Pending",
        value: pending?.count ?? dash,
        unit: requestsUnit(pending?.count ?? 0),
        sub: pending
          ? `${thbLine(pending.totalThb, pending.approx)} to transfer`
          : undefined,
        foot: pending?.oldestAt
          ? `Oldest waiting since ${formatDateTimeLine(pending.oldestAt)}`
          : undefined,
        open: {
          label: pending
            ? `Pending: ${pending.count} ${requestsUnit(pending.count)}, ${thbLine(pending.totalThb, pending.approx)} to transfer. Opens the pending requests.`
            : "Opens the pending requests.",
          onOpen: () => go({ view: "pending", tab: "review" }),
        },
      },
      {
        label: "Transferred",
        value: transferred?.count ?? dash,
        unit: requestsUnit(transferred?.count ?? 0),
        sub: transferred
          ? `${thbLine(transferred.totalThb, transferred.approx)} · all methods`
          : undefined,
        barLabel: (["bank", "promptpay", "crypto"] as const)
          .map(
            (key) =>
              `${METHOD_LABELS[key]} ${methodBucket(data, key)?.count ?? 0}`,
          )
          .join(", "),
        segments: (["bank", "promptpay", "crypto"] as const).map((key) => ({
          value: methodBucket(data, key)?.count ?? 0,
          color: METHOD_COLORS[key],
        })),
        open: {
          label: transferred
            ? `Transferred: ${transferred.count} ${requestsUnit(transferred.count)}, ${thbLine(transferred.totalThb, transferred.approx)}. Opens transferred requests.`
            : "Opens transferred requests.",
          onOpen: () => go({ view: "transferred", tab: "all" }),
        },
      },
    ];
    const types: SummaryType[] = (["bank", "promptpay", "crypto"] as const).map(
      (key) => {
        const bucket = methodBucket(data, key);
        const share =
          bucket && transferred && transferred.count > 0
            ? `${Math.round((bucket.count / transferred.count) * 100)}%`
            : undefined;
        const label = bucket
          ? `${METHOD_LABELS[key]}: ${bucket.count} ${requestsUnit(bucket.count)}, ${thbLine(bucket.totalThb, bucket.approx)}${share ? `, ${share} of transferred` : ""}. Opens ${METHOD_LABELS[key]} transfers.`
          : `Opens ${METHOD_LABELS[key]} transfers.`;
        return {
          key,
          label: METHOD_LABELS[key],
          color: METHOD_COLORS[key],
          value: bucket?.count ?? dash,
          unit: requestsUnit(bucket?.count ?? 0),
          sub: bucket ? thbLine(bucket.totalThb, bucket.approx) : undefined,
          pct: share,
          title: label,
          pressedTitle: label,
          open: {
            label,
            onOpen: () => go({ view: "transferred", tab: key }),
          },
        };
      },
    );
    header = (
      <>
        <PageHeader
          title="Withdrawal requests"
          icon="wallet"
          subtitle="Status and method narrow the list; search matches text in the rows below."
        />
        {summary.isError ? (
          <ErrorLine
            error={summary.error}
            fallback="Couldn't load the withdrawal totals."
            onRetry={() => void summary.refetch()}
          />
        ) : (
          <SummaryFrames totals={totals} types={types} />
        )}
      </>
    );
  } else if (view.view === "pending") {
    const pending = data?.pending;
    const reviewCount = pending?.count;
    const awaitingCount = awaiting.data?.pagination.total;
    tableTitle =
      view.tab === "review" ? "To review" : "Awaiting member details";
    tableNote =
      view.tab === "review"
        ? "Oldest first"
        : "Back in To review when the member updates their details";
    emptyText =
      view.tab === "review"
        ? "Nothing to review. Every pending request has been handled."
        : "No request is waiting for the member.";
    header = (
      <PageHeader
        title="Pending"
        icon="clock"
        tile="warning"
        subtitle={
          pending
            ? `${pending.count} to review · To transfer: ${thbLine(pending.totalThb, pending.approx)}`
            : undefined
        }
        tabsLabel="Pending views"
        tabs={[
          {
            label:
              reviewCount === undefined
                ? "To review"
                : `To review · ${reviewCount}`,
            href: withdrawHref({ view: "pending", tab: "review" }, filters),
            current: view.tab === "review",
          },
          {
            label:
              awaitingCount === undefined
                ? "Awaiting member details"
                : `Awaiting member details · ${awaitingCount}`,
            href: withdrawHref({ view: "pending", tab: "awaiting" }, filters),
            current: view.tab === "awaiting",
          },
        ]}
      />
    );
  } else {
    const transferred = data?.transferred;
    const current =
      view.tab === "all"
        ? transferred
        : (methodBucket(data, view.tab) ?? undefined);
    tableTitle =
      view.tab === "all" ? "All transferred" : METHOD_LABELS[view.tab];
    tableNote = "Newest first";
    emptyText = "No transferred request matches these filters.";
    const tabs = (["all", "bank", "promptpay", "crypto"] as const).map(
      (tab) => {
        const count =
          tab === "all" ? transferred?.count : methodBucket(data, tab)?.count;
        const label = tab === "all" ? "All methods" : METHOD_LABELS[tab];
        return {
          label: count === undefined ? label : `${label} · ${count}`,
          href: withdrawHref({ view: "transferred", tab }, filters),
          current: view.tab === tab,
        };
      },
    );
    header = (
      <PageHeader
        title="Transferred"
        icon="check"
        subtitle={
          current
            ? `${current.count} ${requestsUnit(current.count)} · Sent: ${thbLine(current.totalThb, current.approx)}`
            : undefined
        }
        tabsLabel="Transferred views"
        tabs={tabs}
      />
    );
  }

  return (
    <div className="font-ggc text-ggc-body text-ggc-ink relative mx-auto flex w-full max-w-[1040px] flex-col gap-6">
      {view.view !== "overview" ? (
        <ButtonLink
          variant="text"
          href={withdrawHref({ view: "overview" }, { market: filters.market })}
          className="w-fit"
        >
          All withdrawal requests
        </ButtonLink>
      ) : null}
      {header}
      {view.view === "overview" ? (
        <div className="bg-ggc-line h-px" aria-hidden="true" />
      ) : null}

      {done && done.on === viewHref ? (
        <Notice tone="confirmation">{done.text}</Notice>
      ) : null}

      <section
        aria-labelledby="withdraw-list-title"
        className="flex flex-col gap-3"
      >
        <div className="flex flex-wrap items-baseline gap-2">
          <h2
            id="withdraw-list-title"
            className="text-ggc-card-title text-ggc-ink m-0 font-bold"
          >
            {tableTitle}
          </h2>
          <span className="rounded-ggc-pill bg-ggc-subtle text-ggc-caption text-ggc-ink-muted px-2 py-0.5 tabular-nums">
            {`${total} total`}
          </span>
          {tableNote ? (
            <span className="text-ggc-caption text-ggc-ink-faint">
              {tableNote}
            </span>
          ) : null}
        </div>
        <FilterBar
          searchLabel="Search requests"
          searchPlaceholder="Name, email, user ID, bank, account…"
          searchValue={search}
          onSearchChange={onSearchChange}
          filters={selects}
          divider
        />
        {list.isError ? (
          <ErrorLine
            error={list.error}
            fallback="Couldn't load the withdrawal requests."
            onRetry={() => void list.refetch()}
          />
        ) : inScope && list.isPending ? (
          <p
            role="status"
            className="rounded-ggc-xl border-ggc-line text-ggc-ink-muted m-0 border px-4 py-6 text-center"
          >
            Loading requests…
          </p>
        ) : rows.length === 0 ? (
          <p className="rounded-ggc-xl border-ggc-line text-ggc-ink-muted m-0 border border-dashed px-4 py-6 text-center">
            {emptyText}
          </p>
        ) : (
          <DataTable
            title={tableTitle}
            columns={columns}
            rows={rows}
            rowKey={(row) => row._id}
            selectedKey={openRow?._id ?? null}
            pager={{
              page,
              pageSize,
              total,
              onPageChange: (next) =>
                setPaging({ key: listKey, page: next, size: pageSize }),
              onPageSizeChange: (size) =>
                setPaging({ key: listKey, page: 1, size }),
            }}
          />
        )}
      </section>

      {openRow ? (
        <div className="absolute inset-y-0 right-0 z-10 w-[460px] max-w-full">
          {/* Sticks under the frame's sticky top bar (12px + 36px controls + 12px + 1px line), so the panel header stays in view while the list scrolls. */}
          <div className="sticky top-[61px] h-[calc(100dvh-61px)]">
            <WithdrawPanel
              key={openRow._id}
              row={openRow}
              canDecide={canDecide}
              canMarkPaid={canMarkPaid}
              onClose={() => setSelected(null)}
              onDone={(text) => {
                setSelected(null);
                setDone({ text, on: viewHref });
                void refresh();
              }}
            />
          </div>
        </div>
      ) : null}
    </div>
  );
}
