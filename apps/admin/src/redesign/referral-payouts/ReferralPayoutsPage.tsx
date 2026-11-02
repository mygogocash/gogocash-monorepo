"use client";

import type { AdminV2ReferralUnpaidRow } from "@gogocash/contracts";
import {
  keepPreviousData,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useEffect, useState } from "react";

import { apiClient } from "@/lib/api";
import { isAdminApiConfigured } from "@/lib/adminApiMode";
import { getReferralPayouts, getReferrals } from "@/lib/api/adminModulesApi";
import { getUnpaidReferralBonuses } from "@/lib/api/adminV2MoneyHomeApi";
import { getReferralPayoutsSummary } from "@/lib/api/adminV2SharedApi";
import { downloadCsv, toCsv } from "@/lib/csvExport";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import type { ReferralPayoutRow } from "@/types/adminModules";

import { EMPTY_VALUE, formatMoney } from "../format";
import PageHeader from "../PageHeader";
import Button, { ButtonLink } from "../ui/Button";
import DataTable, { TextCell, type DataTableColumn } from "../ui/DataTable";
import DetailPanelDock from "../ui/DetailPanelDock";
import FilterBar from "../ui/FilterBar";
import IdCopy from "../ui/IdCopy";
import MemberCell from "../ui/MemberCell";
import Notice from "../ui/Notice";
import RangeToggle, { FILED_RANGES, type FiledRange } from "../ui/RangeToggle";
import StateBlock from "../ui/StateBlock";
import SummaryFrames from "../ui/SummaryFrames";
import BonusPanel, { type OpenBonus } from "./BonusPanel";
import {
  EXPORT_LIMIT,
  LIST_TEXT,
  OWED_CSV_COLUMNS,
  PAYOUT_CSV_COLUMNS,
  QUERY_ROOT,
  REASON_OPTIONS,
  bonusAmount,
  bonusWords,
  emptyState,
  exportedWords,
  isPayoutView,
  liveRate,
  owedCsvRows,
  owedLine,
  payoutCsvRows,
  payoutFrames,
  periodOf,
  reasonParam,
  reasonWords,
  ruleLine,
  type PayoutView,
} from "./referralPayoutsModel";

const PAGE_SIZE = 25;
const SEARCH_DEBOUNCE_MS = 300;
const SEARCH_LABEL = "Search User ID or conversion ID";

type ExportNote = { ok: boolean; text: string };

/** D3: the username is the member name; with none, the User ID stands alone. */
function MemberName({ name, id }: { name: string; id: string }) {
  const shown = name.trim();
  if (shown && id) return <MemberCell name={shown} id={id} />;
  if (id) {
    return (
      <span className="flex min-w-0 flex-col items-start gap-0.5">
        <span className="text-ggc-body text-ggc-ink-muted">No username</span>
        <IdCopy id={id} copyLabel="Copy user ID" />
      </span>
    );
  }
  return (
    <span className="text-ggc-body text-ggc-ink-muted">
      {shown || EMPTY_VALUE}
    </span>
  );
}

function ConversionCell({ id }: { id: string }) {
  return id ? (
    <IdCopy id={id} copyLabel={`Copy conversion ID ${id}`} />
  ) : (
    <span className="text-ggc-body text-ggc-ink-muted">{EMPTY_VALUE}</span>
  );
}

function ViewButton({
  bonus,
  onOpen,
}: {
  bonus: OpenBonus;
  onOpen: (bonus: OpenBonus) => void;
}) {
  const label = bonus.conversionId
    ? `View bonus for conversion ${bonus.conversionId}`
    : `View bonus for ${bonus.friendName.trim() || "this friend"}`;
  return (
    <Button
      size="sm"
      variant="secondary"
      aria-label={label}
      onClick={() => onOpen(bonus)}
    >
      View
    </Button>
  );
}

function ledgerBonus(row: ReferralPayoutRow): OpenBonus {
  return {
    key: row.id,
    conversionId: row.conversionId,
    inviterId: row.inviterId,
    inviterName: row.inviterName,
    friendId: row.friendId,
    friendName: row.friendName,
  };
}

function owedBonus(row: AdminV2ReferralUnpaidRow): OpenBonus {
  return {
    key: row._id,
    conversionId:
      row.conversion_id === undefined ? "" : String(row.conversion_id),
    inviterId: row.inviter._id,
    inviterName: row.inviter.username,
    friendId: row.friend._id,
    friendName: row.friend.username,
  };
}

function ledgerColumns(
  onOpen: (bonus: OpenBonus) => void,
): DataTableColumn<ReferralPayoutRow>[] {
  return [
    {
      key: "inviter",
      header: "Inviter",
      width: "minmax(0, 1fr)",
      cell: (row) => <MemberName name={row.inviterName} id={row.inviterId} />,
    },
    {
      key: "friend",
      header: "Friend",
      width: "minmax(0, 1fr)",
      cell: (row) => <MemberName name={row.friendName} id={row.friendId} />,
    },
    {
      key: "conversion",
      header: "Conversion ID",
      width: "140px",
      cell: (row) => <ConversionCell id={row.conversionId} />,
    },
    {
      key: "bonus",
      header: "Bonus",
      width: "180px",
      cell: (row) => {
        // R119: a paid bonus taken back says so; its amount stays gross.
        const words = bonusWords(row.state, row.takenBack);
        return (
          <TextCell strong sub={words === "Paid" ? undefined : words}>
            {bonusAmount(row.bonus, row.bonusCurrency)}
          </TextCell>
        );
      },
    },
    {
      key: "action",
      header: "Action",
      hideHeader: true,
      width: "72px",
      align: "end",
      cell: (row) => <ViewButton bonus={ledgerBonus(row)} onOpen={onOpen} />,
    },
  ];
}

function owedColumns(
  onOpen: (bonus: OpenBonus) => void,
): DataTableColumn<AdminV2ReferralUnpaidRow>[] {
  return [
    {
      key: "inviter",
      header: "Inviter",
      width: "minmax(0, 1fr)",
      cell: (row) => (
        <MemberName name={row.inviter.username} id={row.inviter._id} />
      ),
    },
    {
      key: "friend",
      header: "Friend",
      width: "minmax(0, 1fr)",
      cell: (row) => (
        <MemberName name={row.friend.username} id={row.friend._id} />
      ),
    },
    {
      key: "conversion",
      header: "Conversion ID",
      width: "140px",
      cell: (row) => <ConversionCell id={owedBonus(row).conversionId} />,
    },
    {
      key: "owed",
      header: "Bonus owed",
      width: "120px",
      cell: (row) => (
        <TextCell
          strong
          sub={row.owed === null ? "Could not be valued" : undefined}
        >
          {row.owed === null ? EMPTY_VALUE : formatMoney(row.owed, "THB")}
        </TextCell>
      ),
    },
    {
      key: "why",
      header: "Why not paid",
      width: "minmax(0, 1.4fr)",
      cell: (row) => {
        const why = reasonWords(row.reason);
        return <TextCell sub={why.detail}>{why.label}</TextCell>;
      },
    },
    {
      key: "action",
      header: "Action",
      hideHeader: true,
      width: "72px",
      align: "end",
      cell: (row) => <ViewButton bonus={owedBonus(row)} onOpen={onOpen} />,
    },
  ];
}

/**
 * Referral payouts, redesign page 13 (#4196), behind
 * NEXT_PUBLIC_ADMIN_DESIGN_MIX=referral-payouts on /referral-payouts.
 *
 * Boards: 1A the Paid list under three frames; 1B the Not paid frame picked
 * (the owed list, with the reason in words and the Why not paid filter); 1C
 * one friend opened in the side panel; 1D loading; 1E nothing paid yet; 1F
 * could not load. Reads only, all at the viewer floor:
 * GET /admin/referral-payouts (with `state`), its /summary,
 * GET /admin/referral-unpaid (with `reason`), the friend's receipt, and the
 * live rate from GET /admin/get-fee-rate. Nothing here pays anyone.
 */
export default function ReferralPayoutsPage() {
  const queryClient = useQueryClient();
  const [nowMs] = useState(() => Date.now());
  const [view, setView] = useState<PayoutView>("paid");
  const [range, setRange] = useState<FiledRange>("30D");
  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");
  const [reason, setReason] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(PAGE_SIZE);
  const [selected, setSelected] = useState<OpenBonus | null>(null);
  const [exporting, setExporting] = useState(false);
  const [exportNote, setExportNote] = useState<ExportNote | null>(null);

  // One box, read after a pause in typing, from page 1.
  useEffect(() => {
    const next = searchInput.trim();
    if (next === search) return;
    const timer = setTimeout(() => {
      setSearch(next);
      setPage(1);
    }, SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [searchInput, search]);

  const period = periodOf(range, nowMs);
  // The ledger and its summary share the period and the search; `state` is
  // the list's own, and the summary ignores it.
  const shared = { ...(search ? { search } : {}), ...period };
  const reasonQuery = reasonParam(reason);
  const owedFilter = reasonQuery ? { reason: reasonQuery } : {};

  const summaryQ = useQuery({
    queryKey: [...QUERY_ROOT, "summary", search, period.from, period.to],
    queryFn: () => getReferralPayoutsSummary(shared),
    placeholderData: keepPreviousData,
    retry: false,
  });
  // The Not paid frame: the owed list's own count and total, every reason.
  const owedCountQ = useQuery({
    queryKey: [...QUERY_ROOT, "owed-count"],
    queryFn: () => getUnpaidReferralBonuses({ page: 1, limit: 1 }),
    retry: false,
  });
  const ledgerQ = useQuery({
    queryKey: [
      ...QUERY_ROOT,
      "ledger",
      view,
      page,
      pageSize,
      search,
      period.from,
      period.to,
    ],
    queryFn: () =>
      getReferralPayouts({
        page,
        limit: pageSize,
        state: view === "not_paid" ? "not_paid" : "paid",
        ...shared,
      }),
    enabled: view !== "owed",
    retry: false,
    // Paging and filters keep the shown rows until the next answer; another
    // frame never shows this frame's rows.
    placeholderData: (previous, previousQuery) =>
      previousQuery?.queryKey[QUERY_ROOT.length + 1] === view
        ? previous
        : undefined,
  });
  // Board 1B: the owed list. The period and the search do not apply to it.
  const owedQ = useQuery({
    queryKey: [...QUERY_ROOT, "owed", page, pageSize, reasonQuery ?? ""],
    queryFn: () =>
      getUnpaidReferralBonuses({ page, limit: pageSize, ...owedFilter }),
    enabled: view === "owed",
    retry: false,
    placeholderData: keepPreviousData,
  });
  // The rule line: the live rate from the fee record and the program's limit.
  const rateQ = useQuery({
    queryKey: [...QUERY_ROOT, "rate"],
    queryFn: async () => liveRate(await apiClient.getFee()),
    retry: false,
  });
  const limitQ = useQuery({
    queryKey: [...QUERY_ROOT, "limit"],
    queryFn: async () =>
      (await getReferrals({ page: 1, limit: 1 })).maxConversions,
    retry: false,
  });
  const rate = rateQ.data ?? null;

  function pickView(next: PayoutView) {
    if (next === view) return;
    setView(next);
    setPage(1);
    setSelected(null);
    setExportNote(null);
  }

  function pickRange(next: FiledRange) {
    setRange(next);
    setPage(1);
  }

  function pickReason(next: string) {
    setReason(next);
    setPage(1);
  }

  function clearSearch() {
    setSearchInput("");
    setSearch("");
    setPage(1);
  }

  async function exportCsv() {
    setExporting(true);
    setExportNote(null);
    try {
      if (view === "owed") {
        const all = await getUnpaidReferralBonuses({
          page: 1,
          limit: EXPORT_LIMIT,
          ...owedFilter,
        });
        downloadCsv(
          "referral-unpaid.csv",
          toCsv(owedCsvRows(all.data), OWED_CSV_COLUMNS),
        );
        setExportNote({
          ok: true,
          text: exportedWords(all.data.length, all.meta.total, view),
        });
      } else {
        const all = await getReferralPayouts({
          page: 1,
          limit: EXPORT_LIMIT,
          state: view,
          ...shared,
        });
        downloadCsv(
          "referral-payouts.csv",
          toCsv(payoutCsvRows(all.data), PAYOUT_CSV_COLUMNS),
        );
        setExportNote({
          ok: true,
          text: exportedWords(all.data.length, all.total, view),
        });
      }
    } catch (error) {
      setExportNote({
        ok: false,
        text: `Could not export: ${getApiErrorMessage(error, "The server did not answer.")}`,
      });
    } finally {
      setExporting(false);
    }
  }

  // Board 1F: a read that failed fails the page, so a total is never shown
  // as 0 and a list never stands without its frames.
  const pageError =
    summaryQ.error ??
    owedCountQ.error ??
    (view === "owed" ? owedQ.error : ledgerQ.error) ??
    null;

  const header = (
    <PageHeader
      title="Referral payouts"
      icon="gift"
      tile="accent"
      subtitle={ruleLine(rate, limitQ.data ?? null)}
      sample={!isAdminApiConfigured(process.env.NEXT_PUBLIC_API_URL)}
    />
  );

  if (pageError) {
    return (
      <div className="relative flex min-w-0 flex-col gap-6">
        {header}
        <StateBlock
          variant="error"
          what="the referral payouts"
          reason={getApiErrorMessage(pageError, "The server did not answer.")}
          onRetry={() =>
            void queryClient.invalidateQueries({ queryKey: QUERY_ROOT })
          }
        />
      </div>
    );
  }

  if (!summaryQ.data || !owedCountQ.data) {
    // Board 1D: grey frames and rows until the first answer.
    return (
      <div className="relative flex min-w-0 flex-col gap-6">
        {header}
        <div aria-busy="true" className="flex min-w-0 flex-col gap-6">
          <StateBlock
            variant="loading"
            shape="frames"
            count={3}
            label="Loading the totals"
          />
          <StateBlock
            variant="loading"
            shape="rows"
            count={6}
            label="Loading referral payouts"
          />
        </div>
      </div>
    );
  }

  const frames = payoutFrames({
    summary: summaryQ.data.summary,
    owed: {
      total: owedCountQ.data.meta.total,
      owedTotal: owedCountQ.data.meta.owedTotal,
    },
    range,
  });

  const total = view === "owed" ? owedQ.data?.meta.total : ledgerQ.data?.total;
  const pager = {
    page,
    pageSize,
    total: total ?? 0,
    onPageChange: setPage,
    onPageSizeChange: (size: number) => {
      setPageSize(size);
      setPage(1);
    },
  };

  let body;
  if (total === undefined) {
    body = (
      <StateBlock
        variant="loading"
        shape="rows"
        count={6}
        label="Loading referral payouts"
      />
    );
  } else if (total === 0) {
    const empty = emptyState(view, { range, search, reason });
    body = (
      <StateBlock
        variant="empty"
        title={empty.title}
        text={empty.text}
        onClearFilters={
          empty.clear === "search"
            ? clearSearch
            : empty.clear === "reason"
              ? () => pickReason("")
              : undefined
        }
        action={
          empty.openProgram ? (
            <ButtonLink href="/referral-programme" variant="secondary">
              Open Referral program
            </ButtonLink>
          ) : undefined
        }
      />
    );
  } else if (view === "owed") {
    body = (
      <DataTable
        title={LIST_TEXT.owed.title}
        columns={owedColumns(setSelected)}
        rows={owedQ.data?.data ?? []}
        rowKey={(row) => row._id}
        selectedKey={selected?.key ?? null}
        minWidth={960}
        pager={pager}
      />
    );
  } else {
    body = (
      <DataTable
        title={LIST_TEXT[view].title}
        columns={ledgerColumns(setSelected)}
        rows={ledgerQ.data?.data ?? []}
        rowKey={(row) => row.id}
        selectedKey={selected?.key ?? null}
        minWidth={860}
        pager={pager}
      />
    );
  }

  return (
    <div className="relative flex min-w-0 flex-col gap-6">
      {header}
      <SummaryFrames
        totals={[]}
        types={frames}
        pressedKey={view}
        onToggle={(key) => {
          if (isPayoutView(key)) pickView(key);
        }}
      />
      <section
        aria-labelledby="referral-payouts-heading"
        className="flex min-w-0 flex-col gap-3"
      >
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <h2
            id="referral-payouts-heading"
            className="text-ggc-card-title text-ggc-ink m-0 font-bold"
          >
            {LIST_TEXT[view].title}
          </h2>
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <RangeToggle
              options={FILED_RANGES}
              value={range}
              onChange={pickRange}
            />
            <Button
              variant="secondary"
              icon="download"
              onClick={() => void exportCsv()}
              disabled={exporting}
            >
              Export (CSV)
            </Button>
          </div>
        </div>
        <p className="text-ggc-body text-ggc-ink-muted m-0">
          {LIST_TEXT[view].line}
        </p>
        {view === "owed" && owedQ.data ? (
          <p className="text-ggc-body text-ggc-ink m-0 font-bold tabular-nums">
            {owedLine(owedQ.data.meta.total, owedQ.data.meta.owedTotal)}
          </p>
        ) : null}
        <FilterBar
          searchLabel={SEARCH_LABEL}
          searchPlaceholder="User ID or conversion ID"
          searchValue={searchInput}
          onSearchChange={setSearchInput}
          filters={
            view === "owed"
              ? [
                  {
                    label: "Why not paid",
                    value: reason,
                    options: REASON_OPTIONS,
                    onChange: pickReason,
                  },
                ]
              : []
          }
        />
        {exportNote?.ok ? (
          <Notice tone="confirmation">{exportNote.text}</Notice>
        ) : null}
        {exportNote && !exportNote.ok ? (
          <p role="alert" className="text-ggc-body text-ggc-danger m-0">
            {exportNote.text}
          </p>
        ) : null}
        {body}
      </section>
      <DetailPanelDock>
        <BonusPanel
          bonus={selected}
          rate={rate}
          onClose={() => setSelected(null)}
        />
      </DetailPanelDock>
    </div>
  );
}
