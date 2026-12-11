"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";

import { usePermissions } from "@/hooks/usePermissions";
import { isAdminApiConfigured } from "@/lib/adminApiMode";
import { isSuperadminApiRole } from "@/lib/rbac/roles";
import {
  listUnclaimedConversions,
  type UnclaimedList,
  type UnclaimedRow,
} from "@/lib/api/moneyOperationsApi";

import PageHeader from "../PageHeader";
import Button from "../ui/Button";
import DataTable, {
  TextCell,
  type DataTableColumn,
  type DataTableStacked,
} from "../ui/DataTable";
import DetailPanelDock from "../ui/DetailPanelDock";
import IdCopy from "../ui/IdCopy";
import Notice from "../ui/Notice";
import RefusalLine from "../ui/RefusalLine";
import { isRefusal } from "../ui/refusal";
import StateBlock from "../ui/StateBlock";
import StatusPill from "../ui/StatusPill";
import { useAddressView } from "../ui/useAddressView";
import { countryLabel } from "@/components/brand/brandPageDisplay";
import { formatDateTimeLine } from "../format";
import type { AttachBody } from "./AttachMember";
import UnclaimedPanel from "./UnclaimedPanel";
import {
  UNCLAIMED_LIST_ROOT,
  UNCLAIMED_SIZE_KEY,
  unclaimedPageSize,
  unclaimedPageSizeParam,
  NO_CLAIM_NEEDS_SUPER_ADMIN,
  attachOffered,
  blockWords,
  canAttach,
  claimsLine,
  countLine,
  moneyText,
  noClaim,
  partnerTone,
  partnerWords,
  payoutByCurrency,
  shopName,
  unclaimedListKey,
} from "./unclaimedModel";

const SUBTITLE =
  "Orders a partner sent with no member tag, so no member sees them. Attach one to the member whose missing-order claim names its order number.";

export const CLAIMS_UNREAD =
  "Missing-order claims could not be read, so Attach member is off. Try again later.";

export const ATTACH_NEEDS_ROLE =
  "Attach member needs a head-office admin with the Approver role and conversion management.";

/**
 * Unclaimed orders in the redesign (#3108 slice 3), behind
 * NEXT_PUBLIC_ADMIN_DESIGN_MIX=unclaimed on /conversion/unclaimed. Same API
 * and words as the classic panel: the list is head office only (any role),
 * one server page at Show's size, oldest first; Attach member is a head-office
 * approver with conversion:manage, through a preview, a reason and a tick.
 *
 * The page and the open order live in the address, so a link reproduces the
 * view and Back steps through it. The panel needs the list row, so an order
 * that is not on the current page is dropped from the address.
 */
export default function UnclaimedPage() {
  const address = useAddressView();
  const page = address.page;
  const pageSize = unclaimedPageSize(address.params);
  const recordId = address.openId;
  const { replace, dropRecord, openRecord, closeRecord } = address;

  const { isHq, apiRole, can } = usePermissions();
  const mayAttach = canAttach(isHq, apiRole, can);
  const superAdmin = isSuperadminApiRole(apiRole);
  const queryClient = useQueryClient();
  const query = useQuery<UnclaimedList>({
    queryKey: unclaimedListKey(page, pageSize),
    queryFn: () => listUnclaimedConversions({ page, limit: pageSize }),
    enabled: isHq,
    retry: false,
    // A list another admin's attach changes: read it on every visit.
    refetchOnMount: "always",
  });
  const list = query.data;

  const [outcome, setOutcome] = useState<{
    id: string;
    tone: "done" | "problem";
    words: string;
    inPanel: boolean;
  } | null>(null);
  /**
   * Attaches with no clear answer, one line per order, until the server
   * answers that request (`settle`). A re-read never drops a line.
   */
  const [unsettled, setUnsettled] = useState<
    {
      id: string;
      words: string;
      inPanel: boolean;
      body: AttachBody | null;
    }[]
  >([]);
  const headingRef = useRef<HTMLHeadingElement>(null);
  /** Holds the list or its empty state: the focus target once no heading is left. */
  const listRef = useRef<HTMLDivElement>(null);
  const outcomeRef = useRef<HTMLDivElement>(null);

  // The picked row stands in for the one render before the address lands.
  const [picked, setPicked] = useState<UnclaimedRow | null>(null);
  const [shownOpenId, setShownOpenId] = useState(recordId);
  if (recordId !== shownOpenId) {
    setShownOpenId(recordId);
    if (picked !== null && picked.conversion_id !== recordId) setPicked(null);
  }
  const fromPage = recordId
    ? (list?.rows.find((row) => row.conversion_id === recordId) ?? null)
    : null;
  const openRow =
    fromPage ?? (recordId === null && picked !== null ? picked : null);
  const settled =
    isHq && query.isSuccess && !query.isPlaceholderData && list != null;
  const stalePage = settled && page > 1 && list.rows.length === 0;
  const staleId =
    settled && recordId !== null && openRow === null ? recordId : null;
  useEffect(() => {
    if (stalePage) replace({ page: null, open: null });
    else if (staleId !== null) dropRecord(staleId);
  }, [stalePage, staleId, replace, dropRecord]);

  // An unclear attach's line (and its request) settles only on the server's
  // own answer to that request. A list that no longer shows the order does
  // not say which request or member it went to, so it never settles one.

  // Attach member draws an in-panel line itself only while it is mounted: when
  // a re-read blocks the open order, the page draws the line again.
  const attachOn =
    openRow !== null && list != null
      ? attachOffered(openRow, list, mayAttach, superAdmin)
      : false;
  const formId = attachOn ? (openRow?.conversion_id ?? null) : null;
  const shown =
    outcome &&
    !(outcome.tone === "problem" && outcome.inPanel && formId === outcome.id)
      ? outcome
      : null;
  // A line with a request is drawn by the locked form, which keeps it until an
  // answer. A line without one (OPERATION_FAILED_EARLIER, or an expired
  // preview on a resend) has nothing to lock the form, and a remounted or
  // re-previewed form would drop it, so the page always draws it.
  const unsettledShown = unsettled.filter(
    (line) => !(line.body !== null && line.inPanel && formId === line.id),
  );

  // The panel closed under the admin: focus goes to the outcome, never body.
  useEffect(() => {
    if (shown && document.activeElement === document.body) {
      outcomeRef.current?.focus();
    }
  }, [shown, list, query.isError]);

  function settle(id: string) {
    setUnsettled((lines) => lines.filter((line) => line.id !== id));
  }

  function leavePanels(keep: string | null) {
    setUnsettled((lines) =>
      lines.map((line) =>
        line.id === keep ? line : { ...line, inPanel: false },
      ),
    );
  }

  function openOrder(id: string) {
    setOutcome(null);
    leavePanels(id);
    setPicked(list?.rows.find((row) => row.conversion_id === id) ?? null);
    openRecord(id);
  }

  function closeOrder() {
    leavePanels(null);
    closeRecord();
  }

  async function readAgain() {
    await queryClient.invalidateQueries({
      queryKey: UNCLAIMED_LIST_ROOT,
      refetchType: "all",
    });
  }

  const header = (
    <PageHeader
      title="Unclaimed orders"
      icon="users"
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
          Unclaimed orders are visible to head-office admins only.
        </Notice>
      </div>
    );
  }

  let body;
  if (query.isError && isRefusal(query.error)) {
    body = (
      <RefusalLine
        error={query.error}
        about="Could not load unclaimed orders."
      />
    );
  } else if (query.isError || query.isPending || !list) {
    body = (
      <StateBlock
        variant="read"
        what="unclaimed orders"
        shape="rows"
        count={5}
        label="Loading unclaimed orders"
        error={query.isError ? query.error : null}
        onRetry={() => void query.refetch()}
      />
    );
  } else if (list.total === 0) {
    body = (
      <StateBlock
        variant="empty"
        title="No unclaimed orders"
        text="Every order a partner sent has a member right now."
      />
    );
  } else {
    const payouts = payoutByCurrency(list.payout_by_currency);
    body = (
      <section
        aria-labelledby="unclaimed-list-heading"
        className="flex min-w-0 flex-col gap-3"
      >
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <h2
            ref={headingRef}
            id="unclaimed-list-heading"
            tabIndex={-1}
            className="text-ggc-card-title text-ggc-ink m-0 font-bold outline-none"
          >
            Orders
          </h2>
          <span className="rounded-ggc-pill border-ggc-line bg-ggc-subtle text-ggc-caption text-ggc-ink-muted border px-2 py-0.5 tabular-nums">
            {countLine(list.total)}
          </span>
        </div>
        <p className="text-ggc-body text-ggc-ink-muted m-0">
          Oldest first.
          {payouts.length > 0
            ? ` Payout on this page: ${payouts.join(" · ")}.`
            : ""}
        </p>
        {mayAttach && !list.claims_complete ? (
          <p role="alert" className="text-ggc-body text-ggc-danger m-0">
            {CLAIMS_UNREAD}
          </p>
        ) : null}
        <DataTable
          title="Unclaimed orders"
          columns={unclaimedColumns(openOrder, list, mayAttach, superAdmin)}
          rows={list.rows}
          rowKey={(row) => row.conversion_id}
          selectedKey={recordId}
          stacked={UNCLAIMED_STACKED}
          pager={{
            page,
            pageSize,
            total: list.total,
            onPageChange: (next) => replace({ page: next, open: null }),
            onPageSizeChange: (size) =>
              replace({
                [UNCLAIMED_SIZE_KEY]: unclaimedPageSizeParam(size),
                page: null,
                open: null,
              }),
          }}
        />
      </section>
    );
  }

  let attachOffWords: string | null = null;
  if (openRow && list && !openRow.attach_block) {
    if (!mayAttach) attachOffWords = ATTACH_NEEDS_ROLE;
    else if (!list.claims_complete) attachOffWords = CLAIMS_UNREAD;
    else if (noClaim(openRow) && !superAdmin) {
      attachOffWords = NO_CLAIM_NEEDS_SUPER_ADMIN;
    }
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
              {`Order ${shown.id}: ${shown.words}`}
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
          {`Order ${line.id}: ${line.words}`}
        </p>
      ))}
      <div ref={listRef} tabIndex={-1} className="min-w-0 outline-none">
        {body}
      </div>
      <DetailPanelDock>
        <UnclaimedPanel
          row={openRow}
          onClose={closeOrder}
          attachOn={attachOn}
          attachOffWords={attachOffWords}
          onAttached={(id, words) => {
            settle(id);
            setOutcome({ id, tone: "done", words, inPanel: false });
            // A late answer must not close a row opened since.
            const named = new URLSearchParams(window.location.search).get(
              "open",
            );
            if (named === id) closeRecord();
          }}
          onProblem={(id, words, inPanel) => {
            settle(id);
            setOutcome({ id, tone: "problem", words, inPanel });
          }}
          onUnknown={(id, words, inPanel, body) => {
            setUnsettled((lines) => [
              ...lines.filter((line) => line.id !== id),
              { id, words, inPanel, body },
            ]);
            setOutcome((now) => (now?.id === id ? null : now));
          }}
          onListChanged={readAgain}
          pending={
            unsettled.find((line) => line.id === openRow?.conversion_id)
              ?.body ?? null
          }
          returnFocus={() => headingRef.current ?? listRef.current}
        />
      </DetailPanelDock>
    </div>
  );
}

/** Below 768px an order is a card headed by its conversion ID. */
/**
 * `42.10 THB` as the figure in tabular digits and its currency code in a
 * quieter fixed-width slot, so amounts and codes line up down the column
 * (L, 3 Dec 2026). A blank or unknown currency prints the figure alone.
 */
function MoneyFigure({ text }: { text: string }) {
  const split = text.lastIndexOf(" ");
  const code = split > 0 ? text.slice(split + 1) : "";
  const figure = /^[A-Z]{3}$/.test(code) ? text.slice(0, split) : text;
  return (
    <span className="text-ggc-body text-ggc-ink inline-flex items-baseline justify-end gap-1 whitespace-nowrap">
      <span className="font-bold tabular-nums">{figure}</span>
      <span className="text-ggc-caption text-ggc-ink-muted inline-block w-8 text-left">
        {figure === text ? "" : code}
      </span>
    </span>
  );
}

const UNCLAIMED_STACKED: DataTableStacked<UnclaimedRow> = {
  title: (row) => `Unclaimed order ${row.conversion_id}`,
  facts: ["shop", "partner", "payout", "claims"],
  action: "action",
};

function unclaimedColumns(
  open: (id: string) => void,
  list: UnclaimedList,
  mayAttach: boolean,
  superAdmin: boolean,
): DataTableColumn<UnclaimedRow>[] {
  return [
    {
      key: "conversion",
      header: "Conversion ID",
      width: "190px",
      pin: "start",
      cell: (row) => (
        <span className="flex min-w-0 flex-col gap-0.5">
          <IdCopy
            id={row.conversion_id}
            copyLabel={`Copy conversion ID ${row.conversion_id}`}
            size="id-body"
          />
          {row.ordered_at ? (
            <span className="text-ggc-caption text-ggc-ink-faint">
              {formatDateTimeLine(row.ordered_at)}
            </span>
          ) : null}
        </span>
      ),
    },
    {
      key: "shop",
      header: "Shop",
      width: "minmax(120px, 1fr)",
      cell: (row) => (
        <span className="flex min-w-0 flex-col items-start gap-1">
          <TextCell strong>{shopName(row)}</TextCell>
          {row.market ? (
            // A country is a tag, as on the other pages (L, 3 Dec 2026).
            <span className="rounded-ggc-pill border-ggc-line bg-ggc-subtle text-ggc-caption text-ggc-ink-muted border px-2 py-px">
              {countryLabel(row.market)}
            </span>
          ) : null}
        </span>
      ),
    },
    {
      key: "partner",
      // The partner's own status for the order (L, 3 Dec 2026: "Status").
      header: "Status",
      width: "130px",
      cell: (row) => (
        <StatusPill
          label={partnerWords(row.partner_status)}
          tone={partnerTone(row.partner_status)}
        />
      ),
    },
    {
      key: "payout",
      header: "Payout",
      width: "130px",
      type: "money",
      cell: (row) => <MoneyFigure text={moneyText(row.payout, row.currency)} />,
    },
    {
      key: "claims",
      header: "Claims",
      width: "minmax(120px, 1.2fr)",
      cell: (row) => (
        <TextCell
          sub={
            row.attach_block
              ? `Cannot attach: ${blockWords(row.attach_block)}`
              : undefined
          }
        >
          {claimsLine(row)}
        </TextCell>
      ),
    },
    {
      key: "action",
      header: "Action",
      hideHeader: true,
      width: "96px",
      align: "end",
      pin: "end",
      cell: (row) => {
        const verb = attachOffered(row, list, mayAttach, superAdmin)
          ? "Attach"
          : "View";
        return (
          <Button
            size="sm"
            variant={verb === "Attach" ? "primary" : "secondary"}
            aria-label={`${verb} unclaimed order ${row.conversion_id}`}
            onClick={() => open(row.conversion_id)}
          >
            {verb}
          </Button>
        );
      },
    },
  ];
}
