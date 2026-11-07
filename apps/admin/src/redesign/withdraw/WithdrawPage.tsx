"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { useLiveMarketFilterOptions } from "@/hooks/useLiveMarketFilterOptions";
import { usePermissions } from "@/hooks/usePermissions";
import { isAdminApiConfigured } from "@/lib/adminApiMode";
import { canFetchForCountrySet } from "@/lib/rbac";
import {
  parseWithdrawStatusFilter,
  WITHDRAW_STATUS_FILTER_OPTIONS,
} from "@/lib/withdrawStatusFilter";
import { marketCellLabel } from "@/lib/marketFilter";
import type { DataWithdrawsList, WithdrawSummary } from "@/types/api";

import { formatDateTimeLine, formatMoney } from "../format";
import Button from "../ui/Button";
import CountBadge, { COUNT_BADGE_CLASS } from "../ui/CountBadge";
import DataTable, {
  TextCell,
  type DataTableColumn,
  type DataTableStacked,
} from "../ui/DataTable";
import DateTimeCell from "../ui/DateTimeCell";
import DetailPanelDock from "../ui/DetailPanelDock";
import ErrorLine from "../ui/ErrorLine";
import FilterBar, {
  type FilterBarSelect,
  type FilterBarSelects,
} from "../ui/FilterBar";
import MemberCell from "../ui/MemberCell";
import Notice from "../ui/Notice";
import StateBlock from "../ui/StateBlock";
import StatusPill from "../ui/StatusPill";
import { WithdrawLeadHeader, WithdrawSubHeader } from "./WithdrawHeader";
import WithdrawPanel from "./WithdrawPanel";
import WithdrawTotals from "./WithdrawTotals";
import { canDecideWithdrawals, canMarkWithdrawPaid } from "./withdrawActions";
import {
  amountLines,
  awaitingStatusLines,
  isOpenRequest,
  memberName,
  memberWords,
  orderLine,
  payToSummary,
  withdrawBoardPill,
  withdrawDisplayStatus,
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

/**
 * The table's least width: its 16px sides, six 12px gaps and every column at
 * its least size (192 + 140 + 160 + 64 + 100 + 140 + 108). Below it the table
 * scrolls whole, its edges and the Action column intact.
 */
const TABLE_MIN_WIDTH = 32 + 6 * 12 + 904;

/**
 * Below 768px a request is a card (#5707 S12): who asked, what is sent, where
 * it goes and when, with the status beside the heading and Review or View as
 * its action. Market sits under More details.
 */
const STACKED: DataTableStacked<DataWithdrawsList> = {
  title: (row) => `Withdrawal request from ${memberWords(row)}, ${row._id}`,
  status: "status",
  facts: ["member", "transfer", "payTo", "created"],
  action: "action",
};

const METHOD_LABELS: Record<PayoutKind, string> = {
  bank: "Bank transfer",
  promptpay: "PromptPay",
  crypto: "Crypto",
};

const METHODS = ["bank", "promptpay", "crypto"] as const;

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

  // The Withdraw board's columns, in its order. Member, Transfer and Pay to
  // share the room 210:160:180, which at the board's 1440 is exactly its
  // 210, 160 and 180px; on a narrower screen they shrink to their widest line
  // (a full member ID and its copy button is 192px), so Action is never cut
  // off (owner, 25 Oct 2026).
  const columns: DataTableColumn<DataWithdrawsList>[] = [
    {
      key: "member",
      header: "Member",
      width: "minmax(192px, 210fr)",
      cell: (row) =>
        row.user_id?._id ? (
          <MemberCell name={memberName(row)} id={row.user_id._id} />
        ) : (
          <TextCell strong>Deleted member</TextCell>
        ),
    },
    {
      key: "transfer",
      header: "Transfer",
      width: "minmax(140px, 160fr)",
      cell: (row) => {
        const amounts = amountLines(row);
        return (
          <TextCell strong sub={amounts.breakdown} foot={orderLine(row)}>
            {amounts.transfer}
          </TextCell>
        );
      },
    },
    {
      key: "payTo",
      header: "Pay to",
      width: "minmax(160px, 180fr)",
      cell: (row) => {
        const payTo = payToSummary(row);
        return (
          <span className="flex min-w-0 flex-col items-start gap-0.5">
            <span className="text-ggc-ink [overflow-wrap:anywhere]">
              {payTo.name}
            </span>
            <span className="font-ggc-mono text-ggc-id text-ggc-ink-muted">
              {payTo.reference}
            </span>
            {payTo.manual ? (
              <span className="rounded-ggc-pill border-ggc-line text-ggc-caption text-ggc-ink-muted border px-2">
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
      cell: (row) => <span>{marketCellLabel(row.market)}</span>,
    },
    {
      key: "created",
      header: "Created",
      width: "100px",
      cell: (row) => <DateTimeCell value={row.createdAt} variant="stack" />,
    },
    {
      key: "status",
      header: "Status",
      width: "140px",
      // #3473, #4356: an awaiting request counts down to the deadline the
      // expiry job stored, then names the day the member was asked.
      cell: (row) => {
        const lines = awaitingStatusLines(row);
        return (
          <StatusPill
            dot
            {...withdrawBoardPill(withdrawDisplayStatus(row))}
            sub={
              lines.length ? (
                <span className="flex flex-col">
                  {lines.map((line) => (
                    <span key={line}>{line}</span>
                  ))}
                </span>
              ) : undefined
            }
          />
        );
      },
    },
    {
      key: "action",
      header: "Action",
      align: "end",
      width: "108px",
      cell: (row) => {
        const verb = isOpenRequest(row.status) ? "Review" : "View";
        return (
          <Button
            variant="secondary"
            size="sm"
            aria-label={`${verb} request from ${memberWords(row)}`}
            onClick={() => setSelected({ row, on: viewHref })}
          >
            {verb}
          </Button>
        );
      },
    },
  ];

  // On the overview a down API fails both reads at once. One error block is
  // drawn for them (#5710 UX 17), not two identical ones.
  const bothFailed =
    view.view === "overview" && summary.isError && list.isError;
  // The totals' line, on every view (#5710 review L4): on a sub-page the
  // chip and tab counts are dashes while the totals load or after they
  // failed, so the line tells the two apart and offers Try again. On the
  // Pending sub-page the Awaiting member details count is its own read and
  // fails into the same line.
  const awaitingFailed = view.view === "pending" && awaiting.isError;
  const totalsError = summary.isError
    ? summary.error
    : awaitingFailed
      ? awaiting.error
      : null;
  const totalsLine = (
    <ErrorLine
      error={totalsError}
      op="read"
      // What failed, read first in the line, so the totals and the list
      // never read the same words (review L3).
      about={
        bothFailed
          ? "Could not load the withdrawal totals or the requests."
          : "Could not load the withdrawal totals."
      }
      onRetry={() => {
        if (summary.isError) void summary.refetch();
        if (awaitingFailed) void awaiting.refetch();
        // One block speaks for both reads when both failed.
        if (bothFailed) void list.refetch();
      }}
    />
  );
  const overviewHref = withdrawHref(
    { view: "overview" },
    { market: filters.market },
  );
  let header: ReactNode;
  let tableTitle = "All requests";
  let tableNote: string | null = null;
  let emptyText = "No requests match these filters.";

  if (view.view === "overview") {
    const pending = data?.pending;
    const transferred = data?.transferred;
    const dash = summary.isPending ? "—" : 0;
    const methods = METHODS.map((key) => {
      const bucket = methodBucket(data, key);
      const share =
        bucket && transferred && transferred.count > 0
          ? `${Math.round((bucket.count / transferred.count) * 100)}%`
          : undefined;
      return {
        key,
        title: METHOD_LABELS[key],
        value: bucket?.count ?? dash,
        unit: requestsUnit(bucket?.count ?? 0),
        total: bucket ? thbLine(bucket.totalThb, bucket.approx) : undefined,
        pct: share,
        label: bucket
          ? `${METHOD_LABELS[key]}: ${bucket.count} ${requestsUnit(bucket.count)}, ${thbLine(bucket.totalThb, bucket.approx)}${share ? `, ${share} of transferred` : ""}. Opens ${METHOD_LABELS[key]} transfers.`
          : `Opens ${METHOD_LABELS[key]} transfers.`,
        onOpen: () => go({ view: "transferred", tab: key }),
      };
    });
    header = (
      <>
        <WithdrawLeadHeader
          title="Withdrawal requests"
          subtitle="Status and method narrow the list; search matches text in the rows below."
          sample={!isAdminApiConfigured(process.env.NEXT_PUBLIC_API_URL)}
        />
        {summary.isError ? null : (
          <WithdrawTotals
            pending={{
              title: "Pending",
              value: pending?.count ?? dash,
              unit: requestsUnit(pending?.count ?? 0),
              total: pending
                ? `${thbLine(pending.totalThb, pending.approx)} to transfer`
                : undefined,
              oldest: pending?.oldestAt
                ? `Oldest waiting since ${formatDateTimeLine(pending.oldestAt)}`
                : undefined,
              label: pending
                ? `Pending: ${pending.count} ${requestsUnit(pending.count)}, ${thbLine(pending.totalThb, pending.approx)} to transfer. Opens the pending requests.`
                : "Opens the pending requests.",
              onOpen: () => go({ view: "pending", tab: "review" }),
            }}
            transferred={{
              title: "Transferred",
              value: transferred?.count ?? dash,
              unit: requestsUnit(transferred?.count ?? 0),
              total: transferred
                ? `${thbLine(transferred.totalThb, transferred.approx)} · all methods`
                : undefined,
              barLabel: METHODS.map(
                (key) =>
                  `${METHOD_LABELS[key]} ${methodBucket(data, key)?.count ?? 0}`,
              ).join(", "),
              segments: METHODS.map((key) => ({
                key,
                value: methodBucket(data, key)?.count ?? 0,
              })),
              label: transferred
                ? `Transferred: ${transferred.count} ${requestsUnit(transferred.count)}, ${thbLine(transferred.totalThb, transferred.approx)}. Opens transferred requests.`
                : "Opens transferred requests.",
              onOpen: () => go({ view: "transferred", tab: "all" }),
            }}
            methods={methods}
          />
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
        : "Back in this list when the member updates";
    emptyText =
      view.tab === "review"
        ? "Nothing to review. Every pending request has been handled."
        : "No request is waiting for the member.";
    header = (
      <WithdrawSubHeader
        look="pending"
        title="Pending"
        backHref={overviewHref}
        chip={pending ? `${pending.count} to review` : "— to review"}
        total={
          pending
            ? {
                label: "To transfer:",
                value: thbLine(pending.totalThb, pending.approx),
              }
            : undefined
        }
        tabs={[
          {
            label: "To review",
            count: reviewCount ?? "—",
            href: withdrawHref({ view: "pending", tab: "review" }, filters),
            current: view.tab === "review",
          },
          {
            label: "Awaiting member details",
            count: awaitingCount ?? "—",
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
      (tab) => ({
        label: tab === "all" ? "All methods" : METHOD_LABELS[tab],
        count:
          (tab === "all"
            ? transferred?.count
            : methodBucket(data, tab)?.count) ?? "—",
        href: withdrawHref({ view: "transferred", tab }, filters),
        current: view.tab === tab,
      }),
    );
    header = (
      <WithdrawSubHeader
        look="transferred"
        title="Transferred"
        backHref={overviewHref}
        chip={
          transferred
            ? `${transferred.count} ${requestsUnit(transferred.count)}`
            : "—"
        }
        total={
          current
            ? {
                label: "Sent:",
                value: thbLine(current.totalThb, current.approx),
              }
            : undefined
        }
        tabs={tabs}
      />
    );
  }

  return (
    <div className="font-ggc text-ggc-body text-ggc-ink relative flex w-full flex-col gap-6">
      {header}
      {/* Under the overview's header, where the frames are while the totals
          failed, and under a sub-page's tabs. */}
      {totalsLine}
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
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <h2
            id="withdraw-list-title"
            className="text-ggc-section-title text-ggc-ink m-0 font-bold"
          >
            {tableTitle}
          </h2>
          {tableNote ? (
            <span className={COUNT_BADGE_CLASS}>{tableNote}</span>
          ) : (
            <CountBadge
              value={inScope ? list.data?.pagination.total : 0}
              unit="total"
              // The previous filter's page is held while the next one loads
              // (keepPreviousData): its count is not this list's (review L5).
              loading={list.isPlaceholderData}
              failed={list.isError}
            />
          )}
        </div>
        <FilterBar
          searchLabel="Search requests"
          searchPlaceholder="Name, user ID, bank, account…"
          searchValue={search}
          onSearchChange={onSearchChange}
          filters={selects}
          height={36}
        />
        <ErrorLine
          error={list.isError && !bothFailed ? list.error : null}
          op="read"
          about="Could not load the withdrawal requests."
          onRetry={() => void list.refetch()}
        />
        {bothFailed ? (
          <p className="text-ggc-body text-ggc-ink-muted m-0">
            The requests did not load either. Try again above.
          </p>
        ) : list.isError ? null : inScope && list.isPending ? (
          <StateBlock
            variant="loading"
            shape="rows"
            count={5}
            label="Loading withdrawal requests"
          />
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
            density="comfortable"
            radius="lg"
            minWidth={TABLE_MIN_WIDTH}
            stacked={STACKED}
            pagerPlacement="inside"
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
        <DetailPanelDock>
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
        </DetailPanelDock>
      ) : null}
    </div>
  );
}
