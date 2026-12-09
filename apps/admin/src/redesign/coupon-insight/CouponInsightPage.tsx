"use client";

import {
  keepPreviousData,
  useIsMutating,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";

import { usePermissions } from "@/hooks/usePermissions";
import {
  getCouponInsights,
  recordCouponRedemption,
  type CouponInsightRedemption,
  type CouponInsightsResponse,
  type RecordCouponRedemptionInput,
} from "@/lib/api/couponInsightsApi";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { meetsApiRoleFloor } from "@/lib/rbac/roles";

import PageHeader from "../PageHeader";
import { formatDateTimeLine } from "../format";
import Button from "../ui/Button";
import DataTable, { type DataTableColumn } from "../ui/DataTable";
import ErrorLine from "../ui/ErrorLine";
import FormField from "../ui/FormField";
import IdCopy from "../ui/IdCopy";
import Notice from "../ui/Notice";
import PageContainer from "../ui/PageContainer";
import RefusalLine from "../ui/RefusalLine";
import StateBlock from "../ui/StateBlock";
import StatusPill from "../ui/StatusPill";
import SummaryFrames, { type SummaryTotal } from "../ui/SummaryFrames";
import { describeError } from "../ui/errorCases";
import { isRefusal } from "../ui/refusal";
import { useAddressView } from "../ui/useAddressView";
import {
  insightPagePatch,
  insightSizeCorrection,
  insightSizePatch,
  readInsightPageSize,
} from "./couponInsightAddress";
import {
  dropTurnedAway,
  noteRedemptionFailure,
  releaseHeldAttempt,
  releaseRedemption,
  useHeldRedemption,
  useTurnedAwayRedemption,
} from "./couponInsightHeld";
import {
  copyRateWords,
  countWords,
  nowInputValue,
  recordedWords,
  redemptionStatus,
  referenceProblem,
} from "./couponInsightModel";

const TITLE = "Coupon insight";
const SUBTITLE =
  "How often members saw and copied this coupon, and the usage a trusted integration confirmed.";
const NO_MONEY =
  "No money value is shown: the coupon flow does not report a checkout value or currency.";
const CARD =
  "rounded-ggc-xl border-ggc-line bg-ggc-surface flex flex-col gap-4 border px-5 py-5";

const insightKey = (couponId: string) => ["coupon-insights", couponId] as const;

/**
 * Marketing › Coupons › one coupon's insight (#4237), the redesign of the
 * classic `CouponHistoryTable`. Behind NEXT_PUBLIC_ADMIN_DESIGN_MIX=
 * coupon-insight on `/coupon/<id>/insight`.
 *
 * Boards: the coupon (shop, name, code); four totals; the confirmed
 * redemptions, paged in the address; Record a confirmed redemption (Support
 * and up with Coupon manage, as the API's `@Roles('support')` +
 * `@RequirePermission('coupon:manage')`). The API's read is `viewer`.
 * Recording is idempotent on the reference: a retry never counts twice.
 */
export default function CouponInsightPage({ couponId }: { couponId: string }) {
  const { apiRole, can } = usePermissions();
  const canRecord =
    can("coupon:manage") &&
    meetsApiRoleFloor(apiRole, "support", () => can("coupon:manage"));
  const address = useAddressView();
  const { replace } = address;
  // What the last save confirmed. It lives here, not in the form: when the
  // re-read after a confirmed save fails, the list's error replaces the form,
  // and the admin must still be told the redemption was recorded (#7483
  // review). Leaving the page drops it.
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const pageSize = readInsightPageSize(address.params);
  const page = address.page;

  useEffect(() => {
    const patch = insightSizeCorrection(address.params);
    if (Object.keys(patch).length > 0) replace(patch);
  }, [address.params, replace]);

  const query = useQuery({
    queryKey: [...insightKey(couponId), page, pageSize],
    queryFn: () => getCouponInsights(couponId, { limit: pageSize, page }),
    enabled: couponId !== "",
    // Usage changes as integrations report it: read again on every visit.
    refetchOnMount: "always",
    // A new page keeps the table and its pager drawn, so focus stays on Next.
    placeholderData: keepPreviousData,
  });

  const header = (
    <PageHeader
      title={TITLE}
      record={query.data?.coupon.name ?? null}
      icon="ticket"
      subtitle={SUBTITLE}
    />
  );

  let body;
  if (query.isPending) {
    body = (
      <>
        <StateBlock
          variant="loading"
          shape="frames"
          count={4}
          label="Loading this coupon's numbers"
        />
        <StateBlock
          variant="loading"
          shape="rows"
          count={5}
          label="Loading confirmed redemptions"
        />
      </>
    );
  } else if (query.isError) {
    const failed = isRefusal(query.error) ? (
      <RefusalLine
        error={query.error}
        about="Could not load this coupon's insight."
      />
    ) : (
      <StateBlock
        variant="error"
        what="this coupon's insight"
        reason={getApiErrorMessage(query.error, "The server did not answer.")}
        onRetry={() => void query.refetch()}
      />
    );
    body = receipt ? (
      <>
        <ReceiptNotice receipt={receipt}>
          {receipt.text} The list could not be read again to show it.
        </ReceiptNotice>
        {failed}
      </>
    ) : (
      failed
    );
  } else {
    // The last page's rows are on screen while this one loads: never say
    // "No confirmed redemptions" from them.
    const shownRows = query.data.redemptions.data.length;
    body = (
      <InsightBody
        data={query.data}
        couponId={couponId}
        canRecord={canRecord}
        receipt={receipt}
        onReceipt={setReceipt}
        pending={query.isPlaceholderData}
        placeholderEmpty={query.isPlaceholderData && shownRows === 0}
        page={page}
        pageSize={pageSize}
        onPage={(next) => replace(insightPagePatch(next))}
        onPageSize={(size) => replace(insightSizePatch(size))}
      />
    );
  }

  return (
    <PageContainer width="wide">
      {header}
      {body}
    </PageContainer>
  );
}

/** A save's confirmation, keyed so each new one is announced and focused. */
type Receipt = { key: number; text: string };

/** The confirmation, focused when it appears, so focus never drops to body. */
function ReceiptNotice({
  receipt,
  children,
}: {
  receipt: Receipt;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.focus();
  }, [receipt.key]);
  return (
    <Notice key={receipt.key} ref={ref} tabIndex={-1} tone="confirmation">
      {children}
    </Notice>
  );
}

type BodyProps = {
  data: CouponInsightsResponse;
  couponId: string;
  canRecord: boolean;
  receipt: Receipt | null;
  onReceipt: (receipt: Receipt | null) => void;
  /** The table still shows the last page while this one loads. */
  pending: boolean;
  /** That last page had no rows: draw loading, never "No confirmed redemptions". */
  placeholderEmpty: boolean;
  page: number;
  pageSize: number;
  onPage: (page: number) => void;
  onPageSize: (size: number) => void;
};

function InsightBody({
  data,
  couponId,
  canRecord,
  receipt,
  onReceipt,
  pending,
  placeholderEmpty,
  page,
  pageSize,
  onPage,
  onPageSize,
}: BodyProps) {
  const { coupon, metrics, redemptions } = data;
  const totals: SummaryTotal[] = [
    {
      label: "Detail views",
      value: countWords(metrics.detailViews),
      unit: "views",
      sub: "Coupon cards shown on a shop detail page",
    },
    {
      label: "Code copies",
      value: countWords(metrics.codeCopies),
      unit: "copies",
      sub: "Successful copy-to-clipboard actions",
    },
    {
      label: "Copy rate",
      value: copyRateWords(metrics.copyRate),
      unit: "of views",
      sub: "Code copies divided by detail views",
    },
    {
      label: "Usage",
      value: countWords(metrics.usageAmount),
      unit: "redemptions",
      sub: "Confirmed usage, not an estimated sale value",
    },
  ];

  const empty = !pending && redemptions.total === 0;

  const columns: readonly DataTableColumn<CouponInsightRedemption>[] = [
    {
      key: "reference",
      header: "Reference",
      width: "minmax(0, 1.6fr)",
      cell: (row) => (
        <IdCopy
          id={row.referenceId}
          copyLabel={`Copy reference ${row.referenceId}`}
        />
      ),
    },
    {
      key: "used",
      header: "Date",
      width: "minmax(150px, 1fr)",
      cell: (row) => (
        <span className="text-ggc-body text-ggc-ink tabular-nums">
          {formatDateTimeLine(row.usedAt)}
        </span>
      ),
    },
    {
      key: "status",
      header: "Status",
      width: "130px",
      cell: (row) => <StatusPill {...redemptionStatus(row)} />,
    },
  ];

  return (
    <>
      <section
        aria-label="Coupon"
        className="rounded-ggc-xl border-ggc-line bg-ggc-surface flex flex-wrap items-center justify-between gap-3 border px-5 py-4"
      >
        <div className="flex min-w-0 flex-col gap-0.5">
          <p className="text-ggc-caption text-ggc-ink-muted m-0">
            {coupon.offerName || "Coupon"}
          </p>
          <p className="text-ggc-card-title text-ggc-ink m-0 font-bold break-words">
            {coupon.name}
          </p>
        </div>
        {coupon.code ? (
          <div className="flex items-center gap-2">
            <span className="text-ggc-caption text-ggc-ink-muted">Code</span>
            <IdCopy id={coupon.code} copyLabel="Copy coupon code" />
          </div>
        ) : (
          <span className="text-ggc-body text-ggc-ink-muted">
            No coupon code needed
          </span>
        )}
      </section>

      <SummaryFrames totals={totals} />
      <Notice tone="rule">{NO_MONEY}</Notice>

      <section
        aria-labelledby="coupon-redemptions"
        aria-busy={pending}
        className="flex min-w-0 flex-col gap-3"
      >
        <div className="flex flex-col gap-1">
          <h2
            id="coupon-redemptions"
            className="text-ggc-card-title text-ggc-ink m-0 font-bold"
          >
            Confirmed redemptions{" "}
            <span className="text-ggc-ink-muted font-medium">
              · {countWords(redemptions.total)}
            </span>
          </h2>
          <p className="text-ggc-caption text-ggc-ink-muted m-0">
            Reported by a trusted merchant or operations integration. A reused
            reference is counted once.
          </p>
        </div>
        {placeholderEmpty ? (
          <StateBlock
            variant="loading"
            shape="rows"
            label="Loading confirmed redemptions"
          />
        ) : empty ? (
          <StateBlock
            variant="empty"
            title="No confirmed redemptions yet"
            text="Usage shows here once a trusted integration reports it."
          />
        ) : (
          <DataTable
            title="Confirmed redemptions"
            columns={columns}
            rows={redemptions.data}
            rowKey={(row) => row.id}
            density="list"
            minWidth={640}
            stacked={{
              title: (row) => `Redemption ${row.referenceId}`,
              status: "status",
              facts: ["reference", "used"],
              headingLevel: 3,
            }}
            pager={{
              page,
              pageSize,
              total: redemptions.total,
              onPageChange: onPage,
              onPageSizeChange: onPageSize,
            }}
          />
        )}
      </section>

      {canRecord ? (
        <RecordRedemption
          couponId={couponId}
          receipt={receipt}
          onReceipt={onReceipt}
          onRecorded={() => onPage(1)}
        />
      ) : null}
    </>
  );
}

function RecordRedemption({
  couponId,
  receipt,
  onReceipt,
  onRecorded,
}: {
  couponId: string;
  receipt: Receipt | null;
  onReceipt: (receipt: Receipt | null) => void;
  onRecorded: () => void;
}) {
  const idBase = useId();
  const queryClient = useQueryClient();
  const [reference, setReference] = useState("");
  const [when, setWhen] = useState(() => nowInputValue());
  const [problem, setProblem] = useState<string | null>(null);
  const [whenProblem, setWhenProblem] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [checkWords, setCheckWords] = useState<string | null>(null);
  const checkRef = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (checkWords) checkRef.current?.focus();
  }, [checkWords]);
  const referenceId = `${idBase}-reference`;
  const recordKey = [...insightKey(couponId), "record"];
  // One redemption at a time, across leaving and coming back too: the lock
  // is the running mutation, not this form's state (#7483 review).
  const writing = useIsMutating({ mutationKey: recordKey }) > 0;
  // A save with no clear answer holds what it sent until the list is read
  // again; only that same redemption can go again meanwhile.
  const held = useHeldRedemption(couponId);

  const record = useMutation({
    mutationKey: recordKey,
    mutationFn: async (input: RecordCouponRedemptionInput) => {
      const answer = await recordCouponRedemption(couponId, input);
      // The totals and the list are read again before the page says so.
      await queryClient.invalidateQueries({ queryKey: insightKey(couponId) });
      return answer;
    },
    onMutate: () => onReceipt(null),
    onError: (error, input) => noteRedemptionFailure(couponId, input, error),
    onSuccess: ({ recorded }, input) => {
      releaseRedemption(couponId);
      setReference("");
      setWhen(nowInputValue());
      onReceipt({
        key: Date.now(),
        text: recordedWords(recorded, input.referenceId),
      });
      onRecorded();
    },
  });

  // A rate limit or going offline resends on its own (ErrorLine): keep the
  // fields as they were sent until it does (#7483 review).
  const waitingRetry =
    record.isError &&
    ["rateLimited", "offline"].includes(
      describeError(record.error, { op: "write" }).kind,
    );
  // A redemption a rate limit turned away on an earlier visit: not recorded,
  // and no resend is running for it now. It stays until sent or set aside.
  const turnedAway = useTurnedAwayRedemption(couponId);
  const turnedAwayHere =
    turnedAway !== null && !writing && !waitingRetry ? turnedAway : null;
  const locked =
    writing || held !== null || waitingRetry || turnedAwayHere !== null;
  const shown = held ?? turnedAwayHere;

  /**
   * Read the list again. Only a read that really came back and shows the held
   * reference releases it: absent from the page read, it may still have been
   * recorded elsewhere in the list, or not at all, so the same redemption is
   * sent again instead, which its reference keeps from counting twice
   * (#7483 review).
   */
  async function checkList() {
    const sent = held;
    if (!sent || checking || writing) return;
    setChecking(true);
    setCheckWords(null);
    // The pages this check reads, fixed now: a revisit while it runs may show
    // another page, and that page's rows never answer for this check.
    const queried = queryClient
      .getQueryCache()
      .findAll({ queryKey: insightKey(couponId), type: "active" });
    const before = new Map(
      queried.map((query) => [query, query.state.dataUpdateCount]),
    );
    try {
      await queryClient.refetchQueries(
        { queryKey: insightKey(couponId), type: "active" },
        { throwOnError: true },
      );
    } catch {
      // The list's own error line says the read failed; the hold stays.
      setChecking(false);
      return;
    }
    setChecking(false);
    const read = queried.filter(
      (query) => query.state.dataUpdateCount > (before.get(query) ?? 0),
    );
    // Offline, the read is held and resolves without reading.
    if (read.length === 0) {
      setCheckWords(
        `The list could not be read (you may be offline), so it is still not known whether ${sent.referenceId} was recorded.`,
      );
      return;
    }
    const found = read.some((query) =>
      (
        query.state.data as CouponInsightsResponse | undefined
      )?.redemptions.data.some((row) => row.referenceId === sent.referenceId),
    );
    if (!found) {
      record.reset();
      setCheckWords(
        `${sent.referenceId} is not on this page of the list. Send it again: the same reference never counts twice.`,
      );
      return;
    }
    // Only the attempt this check started from: a revisit may have settled
    // it and held another redemption meanwhile (#7483 review).
    if (!releaseHeldAttempt(couponId, sent)) return;
    record.reset();
    setReference("");
    setWhen(nowInputValue());
    onReceipt({
      key: Date.now(),
      text: `${sent.referenceId} is in the list, so it was recorded.`,
    });
  }

  function resendHeld() {
    if (writing || checking || !held) return;
    setCheckWords(null);
    record.mutate(held);
  }

  function submit() {
    if (locked) return;
    const trimmed = reference.trim();
    const why = referenceProblem(trimmed);
    if (why) {
      setProblem(why);
      document.getElementById(referenceId)?.focus();
      return;
    }
    const at = new Date(when);
    if (!when || Number.isNaN(at.getTime())) {
      setProblem(null);
      setWhenProblem("Enter the date and time of the redemption.");
      document.getElementById(`${idBase}-when`)?.focus();
      return;
    }
    setProblem(null);
    setWhenProblem(null);
    record.mutate({ referenceId: trimmed, occurredAt: at.toISOString() });
  }

  return (
    <form
      aria-labelledby={`${idBase}-title`}
      className={CARD}
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2
          id={`${idBase}-title`}
          className="text-ggc-card-title text-ggc-ink m-0 font-bold"
        >
          Record a confirmed redemption
        </h2>
        <p className="text-ggc-caption text-ggc-ink-muted m-0">
          Shown to admins with Coupon manage only.
        </p>
      </div>
      {receipt ? (
        <ReceiptNotice receipt={receipt}>{receipt.text}</ReceiptNotice>
      ) : null}
      <div className="flex flex-wrap items-start gap-4">
        <FormField
          id={referenceId}
          className="min-w-0 flex-[2_1_320px]"
          label="Reference ID"
          mono
          autoComplete="off"
          placeholder="merchant-order-123"
          value={shown ? shown.referenceId : reference}
          disabled={locked}
          state={problem ? "invalid" : "default"}
          help={
            problem ??
            "The merchant order or operations reference. Reusing it never counts usage twice."
          }
          onChange={(event) => {
            setReference(event.target.value);
            setProblem(null);
          }}
        />
        <FormField
          id={`${idBase}-when`}
          className="min-w-0 flex-[1_1_220px]"
          label="Redemption time"
          type="datetime-local"
          value={shown ? nowInputValue(new Date(shown.occurredAt)) : when}
          disabled={locked}
          state={whenProblem ? "invalid" : "default"}
          help={whenProblem ?? undefined}
          onChange={(event) => {
            setWhen(event.target.value);
            setWhenProblem(null);
          }}
        />
      </div>
      <div>
        <Button type="submit" variant="primary" disabled={locked}>
          {writing ? "Recording…" : "Record redemption"}
        </Button>
      </div>
      {turnedAwayHere && !held ? (
        <Notice tone="rule">
          <span>
            The redemption {turnedAwayHere.referenceId} was not recorded: the
            server was busy and asked to wait. Send it again, or set it aside to
            record another.
          </span>
          <span className="mt-2 flex flex-wrap gap-2">
            <Button
              type="button"
              variant="secondary"
              onClick={() => record.mutate(turnedAwayHere)}
            >
              Send it again
            </Button>
            <Button
              type="button"
              variant="secondary"
              onClick={() => {
                // The form opens again at once, so focus can land on it.
                flushSync(() => dropTurnedAway(couponId));
                document.getElementById(referenceId)?.focus();
              }}
            >
              Set it aside
            </Button>
          </span>
        </Notice>
      ) : null}
      {held && !writing ? (
        // Says why writes are off, on this visit and after coming back. The
        // error line, while it shows, already offers Try again.
        <Notice tone="rule">
          <span>
            The redemption {held.referenceId} got no clear answer, so it may
            have been recorded. Read the list again to check, or send the same
            redemption again: its reference never counts twice.
          </span>
          {checkWords ? (
            <span ref={checkRef} tabIndex={-1} className="mt-2 block font-bold">
              {checkWords}
            </span>
          ) : null}
          <span className="mt-2 flex flex-wrap gap-2">
            <Button
              type="button"
              variant="secondary"
              disabled={checking}
              onClick={() => void checkList()}
            >
              {checking ? "Reading…" : "Read the list again"}
            </Button>
            {record.error ? null : (
              <Button
                type="button"
                variant="secondary"
                disabled={checking}
                onClick={resendHeld}
              >
                Send it again
              </Button>
            )}
          </span>
        </Notice>
      ) : null}
      <ErrorLine
        error={record.error}
        op="write"
        about="Could not record the redemption."
        fields={{ referenceId: "Reference ID", occurredAt: "Redemption time" }}
        onFixField={(field) => {
          if (field === "referenceId") {
            document.getElementById(referenceId)?.focus();
          }
        }}
        // The reference makes the write idempotent: the same one again
        // never counts twice, so Try again resends it as it was.
        onRetry={() => {
          if (writing || checking) return;
          const last = held ?? record.variables;
          if (last) record.mutate(last);
        }}
      />
    </form>
  );
}
