"use client";

import {
  useIsMutating,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import Link from "next/link";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { usePermissions } from "@/hooks/usePermissions";
import {
  readTrackingTestOrders,
  recordTrackingTestOrder,
  updateTrackingTestOrderResult,
  type RecordTrackingTestOrderInput,
  type TrackingTestOrder,
} from "@/lib/api/trackingTestOrdersApi";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { opsSearchIdHref } from "@/lib/globalDashboardSearch";
import { meetsApiRoleFloor } from "@/lib/rbac/roles";

import PageHeader from "../PageHeader";
import { EMPTY_VALUE, formatDateTimeLine } from "../format";
import Button from "../ui/Button";
import DataTable, { TextCell, type DataTableColumn } from "../ui/DataTable";
import DetailPanelDock from "../ui/DetailPanelDock";
import Notice from "../ui/Notice";
import PageContainer from "../ui/PageContainer";
import RefusalLine from "../ui/RefusalLine";
import StateBlock from "../ui/StateBlock";
import StatusPill from "../ui/StatusPill";
import SummaryFrames, { type SummaryTotal } from "../ui/SummaryFrames";
import { isRefusal } from "../ui/refusal";
import { useAddressView } from "../ui/useAddressView";
import RecordTestOrderForm from "./RecordTestOrderForm";
import TestOrderPanel, { type ResultSave } from "./TestOrderPanel";
import {
  noteWriteFailure,
  settleWrites,
  unsettledWriteKind,
  useUnsettledWrites,
} from "./testOrdersUnsettled";
import {
  countScope,
  loggedWords,
  phoneWords,
  recordedWords,
  resultCounts,
  resultSavedWords,
  resultTone,
  resultWords,
  shopSubWords,
  unreadSentence,
} from "./testOrdersModel";

const TEST_ORDERS_QUERY_KEY = ["conversion", "test-orders"] as const;
/** One write at a time on this page, across both forms and remounts. */
const UNSETTLED_WORDS =
  "A save got no clear answer, so it may have been saved. Writes stay off until the log is read again: check the log first.";
const NOT_READ_WORDS =
  "The log could not be read (you may be offline), so writes stay off. Read it again once you are back online.";
/** What to look for once the log is read again, by the write that had no clear answer. */
const READ_WORDS = {
  record:
    "The log was read again. Look for your order in it before you record it again: if it is there, do not record it twice. The log shows the newest 100.",
  result:
    "The log was read again. Before you save again, check each field you changed on that order: the result and the partner record ID. Save again only what does not match.",
  either:
    "The log was read again. Before you save again, check the log for each change you made: a new order, or an order's result and partner record ID. Save again only what is missing. The log shows the newest 100.",
} as const;
/**
 * Added to the saved line when the write was acknowledged but the log could
 * not be read again: the save stands and is not sent again (#7481 review).
 */
const NOT_REFRESHED_WORDS =
  " The log could not be read again, so it may not show this save yet.";

const WRITE_KEY = ["conversion", "test-orders", "write"] as const;

/**
 * Counts each time a panel opens or closes, on any mount of the page. A save
 * closes its panel only while that same opening is still on screen: an order
 * closed and opened again while the save ran is a new panel (#7481 review).
 */
const panelOpenings = { count: 0 };

const TITLE = "Test orders";
const SUBTITLE =
  "A real test purchase on every app release and every Monday, on Android and iPhone, at the top shops. Record it here, then set the result once the order shows in the app (Tracked) or does not come (Not tracked).";
const HQ_ONLY = "The test-order log is for head-office admins only.";
const EDITOR_RULE =
  "Recording a test order or setting its result needs the Editor role (support) or higher. Viewers see the log only.";

/**
 * Conversions › To check › Test orders (#3133 B4), the redesign of the
 * classic `TrackingTestOrdersPanel`. Behind NEXT_PUBLIC_ADMIN_DESIGN_MIX=
 * test-orders on `/conversion/test-orders`.
 *
 * Boards: the three result totals; Record a test order (Editor and up); the
 * log, newest first; the side panel with the result and the partner record
 * id. Head office only, as the API (`requireHq`): the list is `viewer`, both
 * writes `support`, and every write is in the activity log. The API stays
 * the enforcement.
 */
export default function TestOrdersPage() {
  const { apiRole, isHq } = usePermissions();
  const canWrite = isHq && meetsApiRoleFloor(apiRole, "support");
  const queryClient = useQueryClient();
  const address = useAddressView();
  const { openRecord, closeRecord, dropRecord } = address;

  const openIdRef = useRef(address.openId);
  const [checkWords, setCheckWords] = useState<string | null>(null);
  const checkRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // A panel opened while the log was read keeps its focus; the line is
    // still read out from its status region (#7481 review).
    if (checkWords && openIdRef.current === null) checkRef.current?.focus();
  }, [checkWords]);
  const [done, setDone] = useState<{
    key: number;
    text: string;
    /** False when a panel opened since now holds focus: it is only read out. */
    focus: boolean;
  } | null>(null);
  // A save empties the form or closes the panel, so focus moves to the
  // message, which also reads it out (never to the page body). A panel
  // opened while the save ran keeps its focus (#7481 review).
  const doneRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (done?.focus) doneRef.current?.focus();
  }, [done]);
  // During commit, not after paint: a save answering between a remount's
  // commit and its effects must already see the new opening (#7481 review).
  useLayoutEffect(() => {
    openIdRef.current = address.openId;
    panelOpenings.count += 1;
  }, [address.openId]);

  const query = useQuery({
    queryKey: TEST_ORDERS_QUERY_KEY,
    queryFn: () => readTrackingTestOrders(),
    enabled: isHq,
    // Another admin sets results too: read again on every visit.
    refetchOnMount: "always",
  });

  const writing = useIsMutating({ mutationKey: WRITE_KEY }) > 0;
  // A write with no clear answer keeps every write off until the log is read
  // again, across remounts too (#7481 review).
  const unsettled = useUnsettledWrites();
  const locked = writing || unsettled;
  /**
   * Read the log again after a write the server acknowledged. True only when
   * a read really came back: a failed or held (offline) read is false, so the
   * saved line says the log may not show it yet (#7481 review).
   */
  async function reread(): Promise<boolean> {
    const before =
      queryClient.getQueryState(TEST_ORDERS_QUERY_KEY)?.dataUpdateCount ?? 0;
    try {
      await queryClient.invalidateQueries(
        { queryKey: TEST_ORDERS_QUERY_KEY },
        { throwOnError: true },
      );
    } catch {
      return false;
    }
    const after =
      queryClient.getQueryState(TEST_ORDERS_QUERY_KEY)?.dataUpdateCount ?? 0;
    return after > before;
  }

  /** Check first: read the log again, and only then unlock and clear the line. */
  async function checkLog(
    clear: () => void,
    words: keyof typeof READ_WORDS = unsettledWriteKind(),
  ) {
    setCheckWords(null);
    // A read already on its way began before the unclear write, so it cannot
    // settle it: stop it, so the read below is a fresh one (#7481 review).
    // Without this, a page with no list yet would join its first read.
    await queryClient.cancelQueries({ queryKey: TEST_ORDERS_QUERY_KEY });
    const before =
      queryClient.getQueryState(TEST_ORDERS_QUERY_KEY)?.dataUpdateCount ?? 0;
    try {
      await queryClient.refetchQueries(
        { queryKey: TEST_ORDERS_QUERY_KEY, type: "active" },
        { throwOnError: true },
      );
    } catch {
      // The list's own error line says the read failed; writes stay off.
      return;
    }
    // Offline, the read is held and the call resolves without reading: only
    // a read that really came back settles the writes (#7481 review).
    const after =
      queryClient.getQueryState(TEST_ORDERS_QUERY_KEY)?.dataUpdateCount ?? 0;
    if (after <= before) {
      setCheckWords(NOT_READ_WORDS);
      return;
    }
    settleWrites();
    clear();
    setCheckWords(READ_WORDS[words]);
  }

  const record = useMutation({
    mutationKey: WRITE_KEY,
    mutationFn: async (input: RecordTrackingTestOrderInput) => {
      const row = await recordTrackingTestOrder(input);
      // The log is read again before the page says it worked.
      return { row, refreshed: await reread() };
    },
    onMutate: () => {
      setDone(null);
      setCheckWords(null);
    },
    onError: (error) => noteWriteFailure(error, "record"),
    onSuccess: ({ row, refreshed }) =>
      setDone({
        key: Date.now(),
        text: recordedWords(row) + (refreshed ? "" : NOT_REFRESHED_WORDS),
        focus: openIdRef.current === null,
      }),
  });

  /**
   * Set as a result save is sent, before any render: two clicks in one frame
   * reach the handler before the button turns off (#7481 review).
   */
  const sendingResult = useRef(false);
  const setResult = useMutation({
    mutationKey: WRITE_KEY,
    mutationFn: async (input: ResultSave) => {
      const row = await updateTrackingTestOrderResult(
        input.id,
        input.conversionId === undefined
          ? { result: input.result }
          : { result: input.result, conversionId: input.conversionId },
      );
      return { row, refreshed: await reread() };
    },
    onMutate: () => {
      setDone(null);
      return { opening: panelOpenings.count };
    },
    onError: (error) => noteWriteFailure(error, "result"),
    onSettled: () => {
      sendingResult.current = false;
    },
    onSuccess: ({ row, refreshed }, _input, context) => {
      const current = openIdRef.current;
      // The panel that sent the save is still the one on screen.
      const samePanel =
        current === row.id && context?.opening === panelOpenings.count;
      setDone({
        key: Date.now(),
        text: resultSavedWords(row) + (refreshed ? "" : NOT_REFRESHED_WORDS),
        // Its own panel closes, so focus goes to the message; a panel
        // opened since keeps it, even one for the same order.
        focus: current === null || samePanel,
      });
      // Only the panel that sent the save closes: one opened since stays.
      if (samePanel) dropRecord(row.id);
    },
  });

  async function recordOrder(input: RecordTrackingTestOrderInput) {
    if (locked) return false;
    try {
      await record.mutateAsync(input);
      return true;
    } catch {
      // The form's error line shows `record.error`.
      return false;
    }
  }

  const rows = query.data?.rows ?? null;
  const openRow = rows?.find((row) => row.id === address.openId) ?? null;
  const missingOpen =
    query.isSuccess && address.openId !== null && openRow === null
      ? address.openId
      : null;
  useEffect(() => {
    if (missingOpen !== null) dropRecord(missingOpen);
  }, [missingOpen, dropRecord]);

  const header = (
    <PageHeader title={TITLE} icon="check" tile="accent" subtitle={SUBTITLE} />
  );

  if (!isHq) {
    return (
      <PageContainer width="wide">
        {header}
        <Notice tone="rule">{HQ_ONLY}</Notice>
      </PageContainer>
    );
  }

  let body;
  if (query.isPending) {
    body = (
      <>
        <StateBlock
          variant="loading"
          shape="frames"
          count={3}
          label="Loading the result totals"
        />
        <StateBlock
          variant="loading"
          shape="rows"
          count={5}
          label="Loading test orders"
        />
      </>
    );
  } else if (query.isError) {
    body = isRefusal(query.error) ? (
      <RefusalLine
        error={query.error}
        about="Could not load the test orders."
      />
    ) : (
      <StateBlock
        variant="error"
        what="test orders"
        reason={getApiErrorMessage(query.error, "The server did not answer.")}
        onRetry={() => void query.refetch()}
      />
    );
  } else {
    body = (
      <TestOrdersLog
        rows={query.data.rows}
        sent={query.data.sent}
        canWrite={canWrite}
        openId={address.openId}
        onOpen={openRecord}
      />
    );
  }

  return (
    <PageContainer width="wide">
      {header}
      {!canWrite ? <Notice tone="rule">{EDITOR_RULE}</Notice> : null}
      {/* The done line and the recovery lines are announced: each sits in a
          status region that is mounted before its words arrive (#7481
          review). */}
      <div role="status">
        {done ? (
          <Notice
            key={done.key}
            ref={doneRef}
            tabIndex={-1}
            tone="confirmation"
            live={false}
          >
            {done.text}
          </Notice>
        ) : null}
      </div>
      <div role="status">
        {checkWords && canWrite ? (
          <Notice ref={checkRef} tabIndex={-1} tone="rule" live={false}>
            {checkWords}
          </Notice>
        ) : null}
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <div role="status">
          {unsettled && canWrite ? (
            <Notice tone="rule" live={false}>
              {UNSETTLED_WORDS}
            </Notice>
          ) : null}
        </div>
        {unsettled && canWrite ? (
          <Button
            type="button"
            variant="secondary"
            onClick={() =>
              void checkLog(() => {
                record.reset();
                setResult.reset();
              })
            }
          >
            Read the log again
          </Button>
        ) : null}
      </div>
      {rows && query.data ? (
        <ResultTotals rows={rows} sent={query.data.sent} />
      ) : null}
      {canWrite ? (
        <RecordTestOrderForm
          onRecord={recordOrder}
          locked={locked}
          saving={record.isPending}
          error={record.error}
          onCheck={() => void checkLog(record.reset, "record")}
        />
      ) : null}
      {body}
      <DetailPanelDock>
        {openRow ? (
          <TestOrderPanel
            key={openRow.id}
            row={openRow}
            canSet={canWrite}
            onClose={closeRecord}
            onSave={(input) => {
              // The panel's button is off while writes are locked.
              if (sendingResult.current) return;
              sendingResult.current = true;
              setResult.mutate(input);
            }}
            locked={locked}
            saving={
              setResult.isPending && setResult.variables?.id === openRow.id
            }
            error={
              setResult.variables?.id === openRow.id ? setResult.error : null
            }
            onCheck={() => void checkLog(setResult.reset, "result")}
          />
        ) : null}
      </DetailPanelDock>
    </PageContainer>
  );
}

function ResultTotals({
  rows,
  sent,
}: {
  rows: readonly TrackingTestOrder[];
  sent: number;
}) {
  const counts = resultCounts(rows);
  const scope = countScope(rows.length, sent);
  const totals: SummaryTotal[] = [
    {
      label: "Waiting",
      value: String(counts.waiting),
      unit: "orders",
      sub: "No result set yet",
      foot: scope,
    },
    {
      label: "Tracked",
      value: String(counts.tracked),
      unit: "orders",
      sub: "The order showed in the app",
      foot: scope,
    },
    {
      label: "Not tracked",
      value: String(counts.not_tracked),
      unit: "orders",
      sub: "The order never came",
      foot: scope,
    },
  ];
  return <SummaryFrames totals={totals} />;
}

type LogProps = {
  rows: readonly TrackingTestOrder[];
  /** How many rows the server sent, read or not. */
  sent: number;
  canWrite: boolean;
  openId: string | null;
  onOpen: (id: string) => void;
};

function TestOrdersLog({ rows, sent, canWrite, openId, onOpen }: LogProps) {
  if (rows.length === 0 && sent > 0) {
    return (
      <StateBlock
        variant="empty"
        title="No test orders could be read"
        text={`${unreadSentence(0, sent)} Tell the team that owns the test-order log.`}
      />
    );
  }
  if (rows.length === 0) {
    return (
      <StateBlock
        variant="empty"
        title="No test orders yet"
        text={
          canWrite
            ? "Record the first test purchase with the form above."
            : "A test purchase shows here once an Editor records it."
        }
      />
    );
  }

  const unread = unreadSentence(rows.length, sent);
  const columns: readonly DataTableColumn<TrackingTestOrder>[] = [
    {
      key: "date",
      header: "Date",
      width: "minmax(140px, 0.9fr)",
      cell: (row) => (
        <span className="text-ggc-body text-ggc-ink tabular-nums">
          {formatDateTimeLine(row.testedAt)}
        </span>
      ),
    },
    {
      key: "shop",
      header: "Shop",
      width: "minmax(0, 1.3fr)",
      cell: (row) => (
        <TextCell strong sub={shopSubWords(row)}>
          {row.shopName}
        </TextCell>
      ),
    },
    {
      key: "phone",
      header: "Phone",
      width: "minmax(0, 1fr)",
      cell: (row) => phoneWords(row),
    },
    {
      key: "version",
      header: "App version",
      width: "minmax(110px, 0.7fr)",
      cell: (row) => (
        <span className="font-ggc-mono text-ggc-body tabular-nums">
          {row.appVersion}
        </span>
      ),
    },
    {
      key: "order",
      header: "Order number",
      width: "minmax(0, 0.9fr)",
      cell: (row) =>
        row.orderNumber ? (
          <span className="font-ggc-mono text-ggc-body break-all">
            {row.orderNumber}
          </span>
        ) : (
          <span className="text-ggc-ink-faint">{EMPTY_VALUE}</span>
        ),
    },
    {
      key: "result",
      header: "Result",
      width: "minmax(150px, 1fr)",
      cell: (row) => (
        <StatusPill
          label={resultWords(row.result)}
          tone={resultTone(row.result)}
          sub={
            row.conversionId ? (
              <Link
                href={opsSearchIdHref(row.conversionId)}
                className="text-ggc-accent-strong font-ggc-mono hover:underline"
              >
                Partner record {row.conversionId}
              </Link>
            ) : undefined
          }
        />
      ),
    },
    {
      key: "by",
      header: "Recorded by",
      width: "minmax(0, 0.8fr)",
      cell: (row) => row.recordedBy || EMPTY_VALUE,
    },
    {
      key: "actions",
      header: "Actions",
      width: "120px",
      cell: (row) => (
        <Button
          type="button"
          variant="secondary"
          size="sm"
          aria-label={`${canWrite ? "Set result of" : "View"} the test order at ${row.shopName}, ${formatDateTimeLine(row.testedAt)}`}
          onClick={() => onOpen(row.id)}
        >
          {canWrite ? "Set result" : "View"}
        </Button>
      ),
    },
  ];

  return (
    <section
      aria-labelledby="test-orders-log"
      className="flex min-w-0 flex-col gap-3"
    >
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h2
          id="test-orders-log"
          className="text-ggc-card-title text-ggc-ink m-0 font-bold"
        >
          Test orders{" "}
          <span className="text-ggc-ink-muted font-medium">
            · {loggedWords(rows.length, sent)}
          </span>
        </h2>
        <p className="text-ggc-caption text-ggc-ink-muted m-0">
          {unread ? `${unread} ` : ""}Newest first. Open a row to{" "}
          {canWrite ? "set its result" : "see it"}.
        </p>
      </div>
      <DataTable
        title="Test orders"
        columns={columns}
        rows={rows}
        rowKey={(row) => row.id}
        density="list"
        minWidth={1040}
        selectedKey={openId}
        stacked={{
          title: (row) => `${row.shopName} test order`,
          // The same shop is tested more than once: the time tells them apart.
          tieBreak: (row) => formatDateTimeLine(row.testedAt),
          titleColumn: "shop",
          status: "result",
          facts: ["date", "phone", "version", "order"],
          action: "actions",
          headingLevel: 3,
        }}
      />
    </section>
  );
}
