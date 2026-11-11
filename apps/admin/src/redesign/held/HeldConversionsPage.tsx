"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";

import { usePermissions } from "@/hooks/usePermissions";
import { isAdminApiConfigured } from "@/lib/adminApiMode";
import type {
  HeldConversionRow,
  HeldReason,
} from "@/lib/api/moneyOperationsApi";

import PageHeader from "../PageHeader";
import Button from "../ui/Button";
import DataTable, {
  TextCell,
  type DataTableColumn,
  type DataTableStacked,
} from "../ui/DataTable";
import DetailPanelDock from "../ui/DetailPanelDock";
import FilterBar from "../ui/FilterBar";
import IdCopy from "../ui/IdCopy";
import Notice from "../ui/Notice";
import StateBlock from "../ui/StateBlock";
import SummaryFrames from "../ui/SummaryFrames";
import { useAddressView } from "../ui/useAddressView";
import {
  heldFilterPatch,
  heldListHref,
  heldPageSizeParam,
  heldViewCorrection,
  PAGE_SIZE_KEY,
  parseHeldPageSize,
  parseHeldReason,
  parseHeldRecordId,
} from "./heldAddress";
import HeldPanel from "./HeldPanel";
import {
  CLASSIC_HELD_LIST_KEY,
  canDecideHeld,
  countLine,
  decisionPageLine,
  evidenceWords,
  filterHeld,
  heldFrames,
  isHeldReason,
  keptLine,
  listLine,
  payoutText,
  reasonWords,
  releaseLine,
  shopName,
  sortBiggestPayoutFirst,
  unknownSettledBy,
  type UnknownDecision,
} from "./heldModel";
import { useHeldConversions } from "./useHeldConversions";

const SUBTITLE =
  "Conversions our own checks held back. Release gives back the status the partner reported; Keep holds it and moves nothing.";

/**
 * Held conversions, redesign page 17 (#4202), behind
 * NEXT_PUBLIC_ADMIN_DESIGN_MIX=held on /conversion/held.
 *
 * Boards: 1A (three reason frames that filter, biggest payout first, search,
 * pager, "Kept by" on kept rows), 1B the side panel with Release and Keep for
 * an admin who may decide (Review), 1C Release off when the server says it
 * cannot, 1D loading, 1E nothing held, 1F could not load. Same routes and
 * API client as the classic panel (#2889): the held list (the 500 oldest),
 * then preview and decide. Page 17 asks both for the Review panel's facts
 * (#5185, `include_review`) and keeps its list under its own key; every
 * decision re-reads that list and the classic panel's. Head office only.
 *
 * The view lives in the address (#5707 S13): the reason frame, the Show
 * size, the page and the open conversion. A link reproduces it and Back
 * steps through views. Search words stay out. The open record is the partner
 * conversion id. The panel needs the list row, so an id that is not on the
 * current page is dropped and never fetched on its own.
 */
export default function HeldConversionsPage() {
  const address = useAddressView();
  const reason = parseHeldReason(address.params);
  const pageSize = parseHeldPageSize(address.params);
  const page = address.page;
  const recordId = parseHeldRecordId(address.openId);
  const { replace, dropRecord, openRecord, closeRecord } = address;

  const { isHq, apiRole, can } = usePermissions();
  const canDecide = canDecideHeld(isHq, apiRole, can);
  const queryClient = useQueryClient();
  const query = useHeldConversions(isHq);
  const [search, setSearch] = useState(
    () => address.params.get("search") ?? "",
  );
  /** The words last applied. An inbound `?search=` stays until these change. */
  const appliedSearch = useRef((address.params.get("search") ?? "").trim());
  /** The last decision's outcome, kept on the page so it outlives the panel (#5218). */
  const [outcome, setOutcome] = useState<{
    id: string;
    tone: "done" | "problem";
    words: string;
    inPanel: boolean;
  } | null>(null);
  /**
   * Decisions that got no clear answer, one line per row (#5218). Each stays
   * until it is settled, so opening another row never erases the only "may
   * have been saved" line: a decide on its row is answered, a preview of the
   * row makes it moot (`unknownSettledBy`: nothing is open, or a Keep's row is
   * now kept on the note it sent), or a re-read no longer lists the row. `inPanel` is true while
   * the panel that sent it is open and says it itself.
   */
  const [unsettled, setUnsettled] = useState<
    {
      id: string;
      words: string;
      inPanel: boolean;
      /** The decision and the note sent (#5218 round 3). */
      sent: UnknownDecision;
    }[]
  >([]);
  const outcomeRef = useRef<HTMLDivElement>(null);

  const list = query.data;
  const sorted = useMemo(
    () => sortBiggestPayoutFirst(list?.rows ?? []),
    [list],
  );
  const visible = useMemo(
    () => filterHeld(sorted, { reason, search }),
    [sorted, reason, search],
  );
  // The address page is not clamped. A page past the end yields no rows, and
  // the effect below sends the admin back to page 1.
  const pageRows = visible.slice((page - 1) * pageSize, page * pageSize);
  // The picked row belongs to the panel it opened. Forget it only when the
  // address names another conversion or none: the click renders once before
  // its address lands, and a re-read can drop the row out of this page.
  const [picked, setPicked] = useState<HeldConversionRow | null>(null);
  const [shownOpenId, setShownOpenId] = useState(recordId);
  if (recordId !== shownOpenId) {
    setShownOpenId(recordId);
    if (picked !== null && String(picked.conversion_id) !== recordId) {
      setPicked(null);
    }
  }
  // The panel opens from a row on this page. While the click's address has
  // not landed, `recordId` is still the previous one, so the picked row
  // stands in for that one render. Once the address names an id, a row the
  // settled list no longer has closes the panel: the preview needs the row.
  const fromPage = recordId
    ? (pageRows.find((row) => String(row.conversion_id) === recordId) ?? null)
    : null;
  const openRow =
    fromPage ?? (recordId === null && picked !== null ? picked : null);
  const settled =
    isHq &&
    query.isSuccess === true &&
    query.isPlaceholderData !== true &&
    list != null;
  const stalePage = settled && page > 1 && pageRows.length === 0;
  const staleId =
    settled && recordId !== null && openRow === null ? recordId : null;
  useEffect(() => {
    if (stalePage) replace({ page: null, open: null });
    else if (staleId !== null) dropRecord(staleId);
  }, [stalePage, staleId, replace, dropRecord]);

  const correctionKey = JSON.stringify(heldViewCorrection(address.params));
  useEffect(() => {
    const patch = JSON.parse(correctionKey) as Record<
      string,
      string | number | null
    >;
    if (Object.keys(patch).length > 0) replace(patch);
  }, [correctionKey, replace]);
  // A problem shows in the panel that sent it while that panel shows the row;
  // otherwise here, so a re-read that drops the row keeps the server's words.
  const shown =
    outcome &&
    !(
      outcome.tone === "problem" &&
      outcome.inPanel &&
      openRow !== null &&
      String(openRow.conversion_id) === outcome.id
    )
      ? outcome
      : null;

  const unsettledShown = unsettled.filter(
    (line) =>
      !(
        line.inPanel &&
        openRow !== null &&
        String(openRow.conversion_id) === line.id
      ),
  );

  // The panel closed under the admin, a re-read dropped the row whose Review
  // had focus (a Release), or a failed re-read put the error block in place
  // of the list: the outcome takes focus, so focus never drops to the page
  // body (#5218).
  useEffect(() => {
    if (shown && document.activeElement === document.body) {
      outcomeRef.current?.focus();
    }
  }, [shown, list, query.isError]);

  // A re-read that no longer lists a row settles its line: it can no longer
  // be decided here (#5218 r2, L2). Adjusted while rendering, once per list.
  const [listSettled, setListSettled] = useState(list);
  if (list && list !== listSettled) {
    setListSettled(list);
    const listed = new Set(list.rows.map((row) => String(row.conversion_id)));
    if (!unsettled.every((line) => listed.has(line.id))) {
      setUnsettled(unsettled.filter((line) => listed.has(line.id)));
    }
  }

  /** A decide on `id` was answered: its "may have been saved" line is settled. */
  function settle(id: string) {
    setUnsettled((lines) => lines.filter((line) => line.id !== id));
  }

  /** No open panel says it any more, except the one still open on `openId`. */
  function leavePanels(openId: string | null) {
    setUnsettled((lines) =>
      lines.some((line) => line.inPanel && line.id !== openId)
        ? lines.map((line) =>
            line.id === openId ? line : { ...line, inPanel: false },
          )
        : lines,
    );
  }

  function onSearchChange(value: string) {
    setSearch(value);
    const next = value.trim();
    if (next === appliedSearch.current) return;
    appliedSearch.current = next;
    replace({ search: null, page: null, open: null });
  }

  function clearFilters() {
    appliedSearch.current = "";
    setSearch("");
    replace(heldListHref(null, pageSize));
  }

  function openHeld(id: string) {
    const row =
      pageRows.find((candidate) => String(candidate.conversion_id) === id) ??
      null;
    setOutcome(null);
    leavePanels(id);
    setPicked(row);
    openRecord(id);
  }

  function closeHeld() {
    leavePanels(null);
    closeRecord();
  }

  const header = (
    <PageHeader
      title="Held conversions"
      icon="clock"
      tile="warning"
      subtitle={SUBTITLE}
      sample={!isAdminApiConfigured(process.env.NEXT_PUBLIC_API_URL)}
    />
  );

  if (!isHq) {
    return (
      <div className="flex min-w-0 flex-col gap-6">
        {header}
        <Notice tone="rule">
          Held conversions are visible to head-office admins only.
        </Notice>
      </div>
    );
  }

  let body;
  if (query.isError || query.isPending || !list) {
    // One block for loading and failed, so the error line stays on the page
    // across both (#5710 review L2).
    body = (
      <StateBlock
        variant="read"
        what="held conversions"
        shape="rows"
        count={5}
        label="Loading held conversions"
        error={query.isError ? query.error : null}
        onRetry={() => void query.refetch()}
      />
    );
  } else if (list.rows.length === 0) {
    body = (
      <StateBlock
        variant="empty"
        title="Nothing held"
        text="No conversion is held by our checks right now."
      />
    );
  } else {
    body = (
      <>
        <SummaryFrames
          totals={[]}
          types={heldFrames(list.by_reason)}
          pressedKey={reason}
          onToggle={(key) => {
            if (!isHeldReason(key)) return;
            const next: HeldReason = key;
            replace(heldFilterPatch(reason === next ? null : next, pageSize));
          }}
        />
        <section
          aria-labelledby="held-list-heading"
          className="flex min-w-0 flex-col gap-3"
        >
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <h2
              id="held-list-heading"
              className="text-ggc-card-title text-ggc-ink m-0 font-bold"
            >
              Conversions
            </h2>
            <span className="rounded-ggc-pill border-ggc-line bg-ggc-subtle text-ggc-caption text-ggc-ink-muted border px-2 py-0.5 tabular-nums">
              {countLine(visible.length, list)}
            </span>
          </div>
          <p className="text-ggc-body text-ggc-ink-muted m-0">
            {listLine(list)}
          </p>
          <FilterBar
            searchLabel="Search held conversions"
            searchPlaceholder="Conversion ID or shop"
            searchValue={search}
            onSearchChange={onSearchChange}
          />
          {visible.length === 0 ? (
            <StateBlock
              variant="empty"
              title="No held conversions match these filters"
              text="Clear the search or the reason frame to see every held conversion."
              onClearFilters={clearFilters}
            />
          ) : (
            <DataTable
              title="Held conversions"
              columns={heldColumns(openHeld, canDecide)}
              rows={pageRows}
              rowKey={(row) => String(row.conversion_id)}
              selectedKey={recordId}
              stacked={HELD_STACKED}
              pager={{
                page,
                pageSize,
                total: visible.length,
                onPageChange: (next) => replace({ page: next, open: null }),
                onPageSizeChange: (size) =>
                  replace({
                    [PAGE_SIZE_KEY]: heldPageSizeParam(size),
                    page: null,
                    open: null,
                  }),
              }}
            />
          )}
        </section>
      </>
    );
  }

  return (
    <div className="relative flex min-w-0 flex-col gap-6">
      {header}
      {shown ? (
        <div ref={outcomeRef} tabIndex={-1}>
          {shown.tone === "done" ? (
            <Notice tone="confirmation">{shown.words}</Notice>
          ) : (
            <p role="alert" className="text-ggc-body text-ggc-danger m-0">
              {decisionPageLine(shown.id, shown.words)}
            </p>
          )}
        </div>
      ) : null}
      {unsettledShown.map((line) => (
        <p
          key={line.id}
          role="alert"
          className="text-ggc-body text-ggc-danger m-0"
        >
          {decisionPageLine(line.id, line.words)}
        </p>
      ))}
      {body}
      <DetailPanelDock>
        <HeldPanel
          row={openRow}
          canDecide={canDecide}
          onClose={closeHeld}
          onDecided={(id, message) => {
            settle(id);
            setOutcome({ id, tone: "done", words: message, inPanel: false });
            // Read the address now. A late answer still calls the callback
            // from the row that sent it, and must not close the row open since.
            const named = parseHeldRecordId(
              new URLSearchParams(window.location.search).get("open"),
            );
            if (named === id) closeRecord();
          }}
          onProblem={(id, words, inPanel) => {
            settle(id);
            setOutcome({ id, tone: "problem", words, inPanel });
          }}
          onUnknown={(id, words, inPanel, sent) => {
            setUnsettled((lines) => [
              ...lines.filter((line) => line.id !== id),
              { id, words, inPanel, sent },
            ]);
            // An older outcome for this row no longer holds.
            setOutcome((now) => (now?.id === id ? null : now));
          }}
          onPreviewed={(id, summary) =>
            setUnsettled((lines) =>
              lines.some(
                (line) =>
                  line.id === id && unknownSettledBy(line.sent, summary),
              )
                ? lines.filter((line) => line.id !== id)
                : lines,
            )
          }
          onListChanged={() => {
            void query.refetch();
            // #5185: the classic panel's plain list has its own key now; a
            // copy held in this session is read again, not left stale.
            void queryClient.invalidateQueries({
              queryKey: CLASSIC_HELD_LIST_KEY,
              exact: true,
              refetchType: "all",
            });
          }}
        />
      </DetailPanelDock>
    </div>
  );
}

/**
 * Below 768px a hold is a card (#5707 S12): headed by its conversion ID, with
 * the shop, the reason, the payout and what a release would do, and Review or
 * View as its action. The ID column itself sits under More details.
 */
const HELD_STACKED: DataTableStacked<HeldConversionRow> = {
  title: (row) => `Held conversion ${row.conversion_id}`,
  facts: ["shop", "why", "payout", "release"],
  action: "action",
};

function heldColumns(
  open: (id: string) => void,
  canDecide: boolean,
): DataTableColumn<HeldConversionRow>[] {
  return [
    {
      key: "conversion",
      header: "Conversion ID",
      width: "200px",
      pin: "start",
      cell: (row) => {
        const id = String(row.conversion_id);
        return (
          <IdCopy
            id={id}
            copyLabel={`Copy conversion ID ${id}`}
            size="id-body"
          />
        );
      },
    },
    {
      key: "shop",
      header: "Shop",
      width: "minmax(120px, 1fr)",
      cell: (row) => (
        <TextCell strong sub={row.market ?? undefined}>
          {shopName(row)}
        </TextCell>
      ),
    },
    {
      key: "why",
      header: "Why held",
      width: "minmax(140px, 1.4fr)",
      cell: (row) => (
        <TextCell
          sub={`Click proof: ${evidenceWords(row.evidence)}`}
          foot={keptLine(row.kept) ?? undefined}
        >
          {reasonWords(row.flag_reason)}
        </TextCell>
      ),
    },
    {
      key: "payout",
      header: "Payout",
      width: "130px",
      type: "money",
      cell: (row) => <TextCell strong>{payoutText(row)}</TextCell>,
    },
    {
      key: "release",
      header: "If released",
      width: "minmax(120px, 1.2fr)",
      cell: (row) => {
        const line = releaseLine(row);
        return <TextCell sub={line.sub}>{line.text}</TextCell>;
      },
    },
    {
      key: "action",
      header: "Action",
      hideHeader: true,
      width: "96px",
      align: "end",
      pin: "end",
      cell: (row) => {
        const id = String(row.conversion_id);
        // Review an open hold this admin may decide; View the rest.
        const verb = canDecide && row.open_hold ? "Review" : "View";
        return (
          <Button
            size="sm"
            variant={verb === "Review" ? "primary" : "secondary"}
            aria-label={`${verb} held conversion ${id}`}
            onClick={() => open(id)}
          >
            {verb}
          </Button>
        );
      },
    },
  ];
}
