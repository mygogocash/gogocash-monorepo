"use client";

import type { AdminV2ReferralUnpaidRow } from "@gogocash/contracts";
import {
  keepPreviousData,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";

import { isAdminApiConfigured } from "@/lib/adminApiMode";
import { getReferralPayouts } from "@/lib/api/adminModulesApi";
import { getUnpaidReferralBonuses } from "@/lib/api/adminV2MoneyHomeApi";
import { getReferralPayoutsSummary } from "@/lib/api/adminV2SharedApi";
import { downloadCsv, toCsv } from "@/lib/csvExport";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import type { ReferralPayoutRow } from "@/types/adminModules";

import { EMPTY_VALUE } from "../format";
import PageHeader from "../PageHeader";
import Button, { ButtonLink } from "../ui/Button";
import DataTable, {
  TextCell,
  type DataTableColumn,
  type DataTableStacked,
} from "../ui/DataTable";
import { distinctTitles } from "../ui/distinctTitles";
import DetailPanelDock from "../ui/DetailPanelDock";
import FilterBar from "../ui/FilterBar";
import IdCopy from "../ui/IdCopy";
import MemberCell from "../ui/MemberCell";
import { memberWords } from "../ui/memberWords";
import Notice from "../ui/Notice";
import RangeToggle, { FILED_RANGES, type FiledRange } from "../ui/RangeToggle";
import { isRefusal, refusalWords } from "../ui/refusal";
import StateBlock from "../ui/StateBlock";
import SummaryFrames from "../ui/SummaryFrames";
import { useAddressView } from "../ui/useAddressView";
import BonusPanel, { type OpenBonus } from "./BonusPanel";
import {
  parsePayoutPageSize,
  parsePayoutRange,
  parsePayoutReason,
  parsePayoutView,
  payoutListHref,
  payoutRangePatch,
  payoutReasonPatch,
  payoutShowPatch,
  payoutViewCorrection,
} from "./payoutAddress";
import {
  EXPORT_LIMIT,
  LIST_TEXT,
  OWED_CSV_COLUMNS,
  OWED_SEARCH_WAITING,
  PAYOUT_CSV_COLUMNS,
  QUERY_ROOT,
  REASON_OPTIONS,
  THB,
  bonusAmount,
  bonusWords,
  emptyState,
  exportFileName,
  exportedWords,
  isPayoutView,
  money,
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
import { getLiveReferralRules } from "./referralRulesApi";

const SEARCH_DEBOUNCE_MS = 300;
const SEARCH_LABEL = "Search User ID or conversion ID";
/** The kit's member column: a 24-character User ID and its copy button fit. */
const MEMBER_WIDTH = "204px";

type ExportNote = { ok: boolean; text: string };

/**
 * D3: the kit's member cell, the username over the User ID, or the User ID
 * alone when there is no username (#5014). A row with no User ID shows the
 * name it has, or a dash.
 */
function MemberName({ name, id }: { name: string; id: string }) {
  const shown = name.trim();
  if (id) return <MemberCell name={shown} id={id} />;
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
  // D3 (#3667): the friend's username, else the user ID, never a placeholder.
  const label = bonus.conversionId
    ? `View bonus for conversion ${bonus.conversionId}`
    : `View bonus for ${memberWords(bonus.friendName, bonus.friendId)}`;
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
    owed: { amount: row.owed, reason: row.reason },
  };
}

/** The card heading names the bonus as the View button does (D3, #3667). */
function bonusTitle(bonus: OpenBonus): string {
  return bonus.conversionId
    ? `Bonus for conversion ${bonus.conversionId}`
    : `Bonus for ${memberWords(bonus.friendName, bonus.friendId)}`;
}

/**
 * Below 768px a paid or waiting bonus is a card (#5707 S12): headed by its
 * conversion, with the inviter, the friend, the conversion ID and the bonus,
 * and View as its action. A bonus with no conversion ID is named by its friend
 * (D3); two of them for one friend add the bonus ID, so two cards never share
 * a heading.
 */
function ledgerStacked(
  rows: readonly ReferralPayoutRow[],
): DataTableStacked<ReferralPayoutRow> {
  return {
    title: distinctTitles(
      rows,
      (row) => bonusTitle(ledgerBonus(row)),
      (row) => `ID ${row.id}`,
    ),
    facts: ["inviter", "friend", "conversion", "bonus"],
    action: "action",
  };
}

/**
 * The Not paid list as cards: the inviter, the friend, the bonus owed and the
 * reason in words. The conversion ID is in the heading and also under More
 * details. Repeated headings add the bonus ID, as on the paid list.
 */
function owedStacked(
  rows: readonly AdminV2ReferralUnpaidRow[],
): DataTableStacked<AdminV2ReferralUnpaidRow> {
  return {
    title: distinctTitles(
      rows,
      (row) => bonusTitle(owedBonus(row)),
      (row) => `ID ${row._id}`,
    ),
    facts: ["inviter", "friend", "owed", "why"],
    action: "action",
  };
}

function ledgerColumns(
  onOpen: (bonus: OpenBonus) => void,
): DataTableColumn<ReferralPayoutRow>[] {
  return [
    {
      key: "inviter",
      header: "Inviter",
      width: MEMBER_WIDTH,
      cell: (row) => <MemberName name={row.inviterName} id={row.inviterId} />,
    },
    {
      key: "friend",
      header: "Friend",
      width: MEMBER_WIDTH,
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
      width: "minmax(180px, 1fr)",
      type: "money",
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
      width: MEMBER_WIDTH,
      cell: (row) => (
        <MemberName name={row.inviter.username} id={row.inviter._id} />
      ),
    },
    {
      key: "friend",
      header: "Friend",
      width: MEMBER_WIDTH,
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
      type: "money",
      cell: (row) => (
        <TextCell
          strong
          sub={row.owed === null ? "Could not be valued" : undefined}
        >
          {row.owed === null ? EMPTY_VALUE : money(row.owed, THB)}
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
 * could not load. Reads only, all at the viewer floor or open:
 * GET /admin/referral-payouts (with `state`), its /summary,
 * GET /admin/referral-unpaid (with `reason`), the friend's receipt and the
 * friend's own ledger rows (for each purchase's currency), and the engine's
 * live rate and limit from GET /point/referral-programme. Nothing here pays
 * anyone.
 *
 * The view lives in the address (#5707 S13): the frame, the period, Why not
 * paid, the Show size, the page and the open bonus. A link reproduces it and
 * Back steps through frames. Search words stay out. The panel needs the list
 * row, so an id that is not on the current page is dropped and never fetched
 * on its own.
 */
export default function ReferralPayoutsPage() {
  const address = useAddressView();
  const view = parsePayoutView(address.params) ?? "paid";
  const range = parsePayoutRange(address.params);
  const reason = parsePayoutReason(address.params);
  const pageSize = parsePayoutPageSize(address.params);
  const page = address.page;
  const recordId = address.openId;
  const { replace, dropRecord, openRecord, closeRecord, push } = address;

  const queryClient = useQueryClient();
  // Worked out again whenever a period is picked (`pickRange`).
  const [nowMs, setNowMs] = useState(() => Date.now());
  const inboundSearch = (address.params.get("search") ?? "").trim();
  const [searchInput, setSearchInput] = useState(
    () => address.params.get("search") ?? "",
  );
  /** The words last applied. An inbound `?search=` stays until these change. */
  const appliedSearch = useRef(inboundSearch);
  const [search, setSearch] = useState(inboundSearch);
  const [exporting, setExporting] = useState(false);
  const [exportNote, setExportNote] = useState<ExportNote | null>(null);
  /**
   * The bonus a click opened. It stands in only while that click's address
   * has not landed (`recordId` is still null). Once the address names an id,
   * the panel follows the row on this page.
   */
  const [picked, setPicked] = useState<OpenBonus | null>(null);
  const [shownOpenId, setShownOpenId] = useState(recordId);
  if (recordId !== shownOpenId) {
    setShownOpenId(recordId);
    if (picked !== null && picked.key !== recordId) setPicked(null);
  }

  // One box, read after a pause in typing, from page 1. Not paid ignores the
  // search, so what is typed there waits for a ledger frame and re-reads
  // nothing behind the owed list. The words themselves stay out of the address.
  useEffect(() => {
    if (view === "owed") return;
    const next = searchInput.trim();
    if (next === appliedSearch.current) return;
    const timer = setTimeout(() => {
      appliedSearch.current = next;
      setSearch(next);
      replace({ search: null, page: null, open: null });
    }, SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [searchInput, view, replace]);

  const correctionKey = JSON.stringify(payoutViewCorrection(address.params));
  useEffect(() => {
    const patch = JSON.parse(correctionKey) as Record<
      string,
      string | number | null
    >;
    if (Object.keys(patch).length > 0) replace(patch);
  }, [correctionKey, replace]);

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
  // The rule line: the rate and limit the payout engine runs on. A failed
  // read leaves the numbers out of the line; it never fails the page.
  const rulesQ = useQuery({
    queryKey: [...QUERY_ROOT, "rules"],
    queryFn: getLiveReferralRules,
    retry: false,
  });
  const rate = rulesQ.data?.rate ?? null;

  const ledgerRows = ledgerQ.data?.data ?? [];
  const owedRows = owedQ.data?.data ?? [];
  const fromPage =
    recordId === null
      ? null
      : view === "owed"
        ? (() => {
            const row = owedRows.find(
              (candidate) => candidate._id === recordId,
            );
            return row ? owedBonus(row) : null;
          })()
        : (() => {
            const row = ledgerRows.find(
              (candidate) => candidate.id === recordId,
            );
            return row ? ledgerBonus(row) : null;
          })();
  // While the click's address has not landed, the picked bonus stands in.
  // Once the address names an id, a row this page does not have closes the
  // panel: the receipt is loaded for the friend's id on that row.
  const openBonus =
    fromPage ?? (recordId === null && picked !== null ? picked : null);
  const listQ = view === "owed" ? owedQ : ledgerQ;
  const pageRows = view === "owed" ? owedRows : ledgerRows;
  const settled =
    listQ.isSuccess === true &&
    listQ.isPlaceholderData !== true &&
    listQ.data != null;
  const stalePage = settled && page > 1 && pageRows.length === 0;
  const staleId =
    settled && recordId !== null && openBonus === null ? recordId : null;
  useEffect(() => {
    if (stalePage) replace({ page: null, open: null });
    else if (staleId !== null) dropRecord(staleId);
  }, [stalePage, staleId, replace, dropRecord]);

  function pickView(next: PayoutView) {
    if (next === view) return;
    setExportNote(null);
    push(payoutListHref(next, range, reason, pageSize));
  }

  function pickRange(next: FiledRange) {
    // A page left open past midnight reads the new day's window.
    setNowMs(Date.now());
    replace(payoutRangePatch(next));
  }

  function pickReason(next: string) {
    replace(payoutReasonPatch(next));
  }

  function clearSearch() {
    appliedSearch.current = "";
    setSearchInput("");
    setSearch("");
    replace({ search: null, page: null, open: null });
  }

  function openBonusRecord(bonus: OpenBonus) {
    setPicked(bonus);
    openRecord(bonus.key);
  }

  async function exportCsv() {
    setExporting(true);
    setExportNote(null);
    // The file and the note name the frame, the period and the search (or
    // the reason), so one search's rows never read as the whole period.
    const scope = { view, range, reason, search };
    const fileName = exportFileName({ view, period, reason, search });
    try {
      if (view === "owed") {
        const all = await getUnpaidReferralBonuses({
          page: 1,
          limit: EXPORT_LIMIT,
          ...owedFilter,
        });
        downloadCsv(fileName, toCsv(owedCsvRows(all.data), OWED_CSV_COLUMNS));
        setExportNote({
          ok: true,
          text: exportedWords(all.data.length, all.meta.total, scope),
        });
      } else {
        const all = await getReferralPayouts({
          page: 1,
          limit: EXPORT_LIMIT,
          state: view,
          ...shared,
        });
        downloadCsv(
          fileName,
          toCsv(payoutCsvRows(all.data), PAYOUT_CSV_COLUMNS),
        );
        setExportNote({
          ok: true,
          text: exportedWords(all.data.length, all.total, scope),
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
      subtitle={ruleLine(rate, rulesQ.data?.maxConversions ?? null)}
      sample={!isAdminApiConfigured(process.env.NEXT_PUBLIC_API_URL)}
    />
  );

  if (pageError) {
    return (
      <div className="relative flex min-w-0 flex-col gap-6">
        {header}
        {isRefusal(pageError) ? (
          // A 403 (an admin outside Thailand): the server's words, and no
          // Try again, since trying again cannot change its answer. A 403
          // with no words reads the plain no-permission line (#5363).
          <p className="text-ggc-body text-ggc-ink-muted m-0">
            {refusalWords(pageError)}
          </p>
        ) : (
          <StateBlock
            variant="error"
            what="the referral payouts"
            reason={getApiErrorMessage(pageError, "The server did not answer.")}
            onRetry={() =>
              void queryClient.invalidateQueries({ queryKey: QUERY_ROOT })
            }
          />
        )}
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

  // A new period or search keeps the old summary only so the page stays put;
  // its totals are never shown under the new period's words.
  const frames = summaryQ.isPlaceholderData
    ? null
    : payoutFrames({
        summary: summaryQ.data.summary,
        owed: {
          total: owedCountQ.data.meta.total,
          owedTotal: owedCountQ.data.meta.owedTotal,
        },
        range,
        search,
      });

  const total = view === "owed" ? owedQ.data?.meta.total : ledgerQ.data?.total;
  const pager = {
    page,
    pageSize,
    total: total ?? 0,
    onPageChange: (next: number) => replace({ page: next, open: null }),
    onPageSizeChange: (size: number) => replace(payoutShowPatch(size)),
  };

  // The last list's answer stays on screen while this one loads; its
  // emptiness is not this list's (#5812 review r3, M1).

  let body;
  if (total === undefined || (listQ.isPlaceholderData && total === 0)) {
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
        columns={owedColumns(openBonusRecord)}
        rows={owedQ.data?.data ?? []}
        rowKey={(row) => row._id}
        selectedKey={recordId}
        minWidth={960}
        stacked={owedStacked(owedQ.data?.data ?? [])}
        pager={pager}
      />
    );
  } else {
    body = (
      <DataTable
        title={LIST_TEXT[view].title}
        columns={ledgerColumns(openBonusRecord)}
        rows={ledgerQ.data?.data ?? []}
        rowKey={(row) => row.id}
        selectedKey={recordId}
        minWidth={860}
        stacked={ledgerStacked(ledgerQ.data?.data ?? [])}
        pager={pager}
      />
    );
  }

  return (
    <div className="relative flex min-w-0 flex-col gap-6">
      {header}
      {frames ? (
        <SummaryFrames
          totals={[]}
          types={frames}
          pressedKey={view}
          onToggle={(key) => {
            if (isPayoutView(key)) pickView(key);
          }}
        />
      ) : (
        <div aria-busy="true">
          <StateBlock
            variant="loading"
            shape="frames"
            count={3}
            label="Loading the totals"
          />
        </div>
      )}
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
            {view === "owed" ? null : (
              // Not paid is every bonus owed today: no period applies to it.
              <RangeToggle
                options={FILED_RANGES}
                value={range}
                onChange={pickRange}
              />
            )}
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
          owedQ.isPlaceholderData ? (
            // The last answer's total is another reason's or page's: never shown.
            <StateBlock
              variant="loading"
              shape="lines"
              count={1}
              label="Loading the total owed"
            />
          ) : (
            <p className="text-ggc-body text-ggc-ink m-0 font-bold tabular-nums">
              {owedLine(owedQ.data.meta.total, owedQ.data.meta.owedTotal)}
            </p>
          )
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
        {view === "owed" ? (
          // The kit's box cannot be greyed; the owed list's server takes no
          // search yet (#4195), so the page says so beside it.
          <p className="text-ggc-caption text-ggc-ink-muted m-0">
            {OWED_SEARCH_WAITING}
          </p>
        ) : null}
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
          bonus={openBonus}
          rate={rate}
          onClose={() => closeRecord()}
        />
      </DetailPanelDock>
    </div>
  );
}
