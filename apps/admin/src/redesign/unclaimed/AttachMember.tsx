"use client";

import {
  useIsMutating,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ChangeEvent,
} from "react";

import {
  claimAttach,
  newIdempotencyKey,
  previewClaimAttach,
  type ClaimAttachBody,
  type ClaimAttachSummary,
  type UnclaimedRow,
} from "@/lib/api/moneyOperationsApi";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";

import { EMPTY_VALUE, formatDateTimeLine } from "../format";
import Button from "../ui/Button";
import { DetailPanelSection } from "../ui/DetailPanel";
import FormField from "../ui/FormField";
import KeyValueList from "../ui/KeyValueList";
import { useKitPartOpen } from "../ui/MotionRoot";
import RefusalLine from "../ui/RefusalLine";
import { isRefusal } from "../ui/refusal";
import StateBlock from "../ui/StateBlock";
import TickConfirm from "../ui/TickConfirm";
import {
  ATTACH_KEY,
  ATTACH_UNKNOWN,
  ATTACH_UNKNOWN_CLOSED,
  REASON_MAX,
  REASON_MIN,
  appliedRefusal,
  attachDoneWords,
  attachEffect,
  attachOutcome,
  errorStatus,
  evidenceWords,
  failedEarlier,
  hasServerAnswer,
  lockedByAnother,
  previewRequired,
  refusedBeforeRead,
  isMemberId,
  memberFixed,
  moneyText,
  attachRefusalWords,
  restoredStatusWords,
  startingMember,
  startingOrderNumber,
} from "./unclaimedModel";

export type AttachBody = Parameters<typeof claimAttach>[0];
type Attachable = Extract<ClaimAttachSummary, { attachable: true }>;

/** Leads the warning when a resend found its preview expired and no run. */
const RESEND_PREVIEW_EXPIRED =
  "This request cannot be sent again, and the member may have been attached by the first send. Check the order before you preview it again.";

/** Not under the list's key, so re-reading the list never re-previews. */
function previewKey(body: ClaimAttachBody) {
  return [
    "claim-attach-preview",
    body.conversion_id,
    body.user_id,
    body.order_id,
  ] as const;
}

type Props = {
  row: UnclaimedRow;
  /** The attach went through: the page closes the panel and shows these words. */
  onAttached: (words: string) => void;
  /** The server answered no: the page shows the words once no open panel does. */
  onProblem: (words: string, inPanel: boolean) => void;
  /** No clear answer came: the page keeps the line and the request it sent. */
  onUnknown: (words: string, inPanel: boolean, body: AttachBody | null) => void;
  /** The server answered an attach: the page reads its list again. */
  onListChanged: () => Promise<void>;
  /**
   * An attach on this order that got no clear answer, kept by the page across
   * closing and reopening the panel: the form starts locked on it and the
   * next press sends that same request again.
   */
  pending?: AttachBody | null;
};

/**
 * Attach member (#3108 slice 3) in the redesign. The admin picks the member
 * and the order number, previews (POST .../claim-attach/preview), types a
 * reason, ticks and attaches (POST .../claim-attach). The preview is bound to
 * the member and the order number it was read for: changing either drops it,
 * so the attach always sends the preview the admin saw.
 *
 * Retries follow Held conversions (#5218): after an answer (a 200 that says
 * completed or refused, or a 4xx) the next press is a new attempt with a new
 * request id; after no answer (a network failure, any 5xx, or a 200 that says
 * nothing clear) the member may have been attached, the form locks, and the
 * next press sends the same request, which the server replays, never repeats.
 * The outcome runs from the mutation's own callbacks, so it reaches the page
 * even when the panel closed while the attach ran.
 */
export default function AttachMember({
  row,
  onAttached,
  onProblem,
  onUnknown,
  onListChanged,
  pending = null,
}: Props) {
  const queryClient = useQueryClient();
  const fixed = memberFixed(row);
  const [memberId, setMemberId] = useState(
    () => pending?.user_id ?? startingMember(row),
  );
  const [orderNumber, setOrderNumber] = useState(
    () => pending?.order_id ?? startingOrderNumber(row),
  );
  /** The body the admin asked to preview; null until Preview is pressed. */
  const [asked, setAsked] = useState<ClaimAttachBody | null>(() =>
    pending
      ? {
          conversion_id: pending.conversion_id,
          user_id: pending.user_id,
          order_id: pending.order_id,
        }
      : null,
  );
  const [reason, setReason] = useState(() => pending?.reason ?? "");
  const [round, setRound] = useState(0);
  const [problem, setProblem] = useState<string | null>(() =>
    pending ? ATTACH_UNKNOWN : null,
  );
  /** The attach sent with no answer yet; the next press sends it again. */
  const [unanswered, setUnanswered] = useState<AttachBody | null>(pending);
  // A request the page saves after this form mounted (the panel was reopened
  // while the first attach still ran) is adopted the same way as one passed
  // at mount: the form locks on it and the next press resends it.
  const [adopted, setAdopted] = useState<AttachBody | null>(pending);
  if (pending && pending !== adopted) {
    setAdopted(pending);
    setUnanswered(pending);
    setMemberId(pending.user_id);
    setOrderNumber(pending.order_id);
    setReason(pending.reason);
    setProblem(ATTACH_UNKNOWN);
  }
  const problemRef = useRef<HTMLParagraphElement>(null);
  const partOpen = useKitPartOpen();
  /** False once this panel closed: its outcome then shows on the page. */
  const open = useRef(false);
  const running = useIsMutating({ mutationKey: ATTACH_KEY }) > 0;

  useLayoutEffect(() => {
    open.current = partOpen;
    return () => {
      open.current = false;
    };
  }, [partOpen]);

  const preview = useQuery({
    queryKey: asked
      ? previewKey(asked)
      : (["claim-attach-preview", "none"] as const),
    queryFn: () => previewClaimAttach(asked as ClaimAttachBody),
    // A locked form resends its saved request and never needs a preview.
    enabled: asked !== null && partOpen && unanswered === null,
    retry: false,
    staleTime: Infinity,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });

  function previewAgain() {
    if (!asked) return;
    void queryClient.resetQueries({ queryKey: previewKey(asked), exact: true });
  }

  /** `said` is the guard's own words (a 401, an uncoded 403), shown first. */
  function noAnswer(body: AttachBody, said = "") {
    const trimmed = said.trim();
    const lead = trimmed
      ? `${/[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`} `
      : "";
    setUnanswered(body);
    setProblem(`${lead}${ATTACH_UNKNOWN}`);
    onUnknown(`${lead}${ATTACH_UNKNOWN_CLOSED}`, open.current, body);
    setRound((count) => count + 1);
  }

  const attach = useMutation({
    mutationKey: ATTACH_KEY,
    mutationFn: claimAttach,
    // Every answered outcome re-reads the list first, so the words never
    // claim what the table does not show yet (await before any notice).
    onSuccess: async (result, body) => {
      const outcome = attachOutcome(result);
      if (outcome === "unknown") {
        noAnswer(body);
        return;
      }
      setUnanswered(null);
      await onListChanged();
      if (outcome === "done") {
        onAttached(attachDoneWords(body.conversion_id, body.user_id));
        return;
      }
      const words = `Not attached: ${attachRefusalWords(appliedRefusal(result))}.`;
      setProblem(words);
      onProblem(words, open.current);
      setReason("");
      setRound((count) => count + 1);
      previewAgain();
    },
    onError: async (error, body) => {
      if (!hasServerAnswer(error)) {
        noAnswer(
          body,
          refusedBeforeRead(error) ? getApiErrorMessage(error, "") : "",
        );
        return;
      }
      // A resend answered by another admin's lock answers only the resend:
      // the first send may still run, so the request is kept.
      const resend = unanswered?.idempotency_key === body.idempotency_key;
      if (resend && lockedByAnother(error)) {
        noAnswer(body, getApiErrorMessage(error, ""));
        return;
      }
      setUnanswered(null);
      // An expired preview on a resend: this id can never run now, but the
      // first send may have landed. The order's lock, the state hash and the
      // ingest fences refuse a second attach, so a new preview is safe.
      const expiredResend = resend && previewRequired(error);
      if (expiredResend || failedEarlier(error)) {
        // The server stopped this request without a recorded outcome, or
        // recorded a failure: resending it only repeats that. The page keeps
        // its warning (with no request to resend) and a new preview may start.
        const words = expiredResend
          ? `${getApiErrorMessage(error, "")} ${RESEND_PREVIEW_EXPIRED}`.trim()
          : getApiErrorMessage(error, ATTACH_UNKNOWN_CLOSED);
        setProblem(words);
        onUnknown(words, open.current, null);
        await onListChanged();
        setRound((count) => count + 1);
        previewAgain();
        return;
      }
      await onListChanged();
      const words = getApiErrorMessage(
        error,
        "The member was not attached. Nothing was written.",
      );
      setProblem(words);
      onProblem(words, open.current);
      setRound((count) => count + 1);
      previewAgain();
    },
  });

  // After an outcome the button may be gone while the preview reloads: focus
  // goes to the problem line, inside the panel, never the page body.
  useEffect(() => {
    if (round > 0) problemRef.current?.focus();
  }, [round]);

  const busy = attach.isPending || running;
  const locked = unanswered !== null;

  /** Any change to the member or the order number makes the preview stale. */
  function edit(next: { memberId?: string; orderNumber?: string }) {
    if (next.memberId !== undefined) setMemberId(next.memberId);
    if (next.orderNumber !== undefined) setOrderNumber(next.orderNumber);
    setAsked(null);
    setReason("");
    setProblem(null);
  }

  function askPreview() {
    const body: ClaimAttachBody = {
      conversion_id: row.conversion_id,
      user_id: memberId.trim().toLowerCase(),
      order_id: orderNumber,
    };
    setProblem(null);
    setReason("");
    if (
      asked &&
      asked.user_id === body.user_id &&
      asked.order_id === body.order_id
    ) {
      previewAgain();
      return;
    }
    setAsked(body);
  }

  function submit(summary: Attachable, token: string | null) {
    const trimmed = reason.trim();
    if (!token || trimmed.length < REASON_MIN) return;
    setProblem(null);
    attach.mutate(
      unanswered ?? {
        conversion_id: summary.conversion_id,
        user_id: summary.user_id,
        order_id: summary.order_id,
        reason: trimmed,
        confirm: true,
        preview_token: token,
        idempotency_key: newIdempotencyKey(),
      },
    );
  }

  const memberOk = isMemberId(memberId);
  let result = null;
  if (unanswered !== null) {
    result = (
      <ResendForm
        body={unanswered}
        busy={busy}
        resetKey={`${row.conversion_id}:${round}:resend`}
        onResend={() => {
          setProblem(null);
          attach.mutate(unanswered);
        }}
      />
    );
  } else if (asked !== null) {
    if (preview.isError) {
      // A 403 or 404 is the server's answer: trying again cannot change it.
      result = isRefusal(preview.error) ? (
        <RefusalLine
          error={preview.error}
          about="Could not preview this attach."
        />
      ) : errorStatus(preview.error) === 404 ? (
        <p role="alert" className="text-ggc-body text-ggc-danger m-0">
          {`Could not preview this attach. ${getApiErrorMessage(
            preview.error,
            "The order or the member was not found.",
          )}`}
        </p>
      ) : (
        <StateBlock
          variant="error"
          what="the preview"
          reason={getApiErrorMessage(
            preview.error,
            "The server did not answer.",
          )}
          onRetry={previewAgain}
        />
      );
    } else if (preview.isPending) {
      result = (
        <StateBlock
          variant="loading"
          shape="lines"
          count={3}
          label="Loading the preview"
        />
      );
    } else {
      const summary = preview.data.summary;
      result =
        summary.attachable === false ? (
          <p role="note" className="text-ggc-body text-ggc-ink-muted m-0">
            {`Cannot attach: ${attachRefusalWords(summary.refusal)}.`}
          </p>
        ) : (
          <PreviewForm
            summary={summary}
            token={preview.data.preview_token ?? null}
            reason={reason}
            onReason={setReason}
            busy={busy}
            locked={locked}
            resetKey={`${row.conversion_id}:${round}:${preview.data.preview_token ?? "none"}`}
            onSubmit={submit}
          />
        );
    }
  }

  return (
    <DetailPanelSection title="Attach a member">
      {problem ? (
        <p
          ref={problemRef}
          tabIndex={-1}
          role="alert"
          className="text-ggc-body text-ggc-danger m-0"
        >
          {problem}
        </p>
      ) : null}
      <FormField
        label="Member ID"
        mono
        value={memberId}
        readOnly={fixed}
        disabled={busy || locked}
        help={
          fixed
            ? "The member whose missing-order claim names this order."
            : row.claimant_ids.length === 0
              ? "No missing-order claim names this order. Type a member ID only for the single click-log match: one member within two minutes, same device."
              : "24 characters, letters a to f and numbers."
        }
        onChange={(event: ChangeEvent<HTMLInputElement>) =>
          edit({ memberId: event.target.value })
        }
      />
      <FormField
        as="select"
        label="Order number"
        value={orderNumber}
        disabled={busy || locked}
        options={row.order_numbers.map((number) => ({
          value: number,
          label: number,
        }))}
        onChange={(event: ChangeEvent<HTMLSelectElement>) =>
          edit({ orderNumber: event.target.value })
        }
      />
      <div>
        <Button
          variant="secondary"
          disabled={!memberOk || busy || locked}
          onClick={askPreview}
        >
          Preview
        </Button>
      </div>
      {result}
    </DetailPanelSection>
  );
}

/**
 * The attach that got no clear answer, sent again exactly as it was: same
 * member, order number, reason, preview token and request id. It needs no new
 * preview, so a preview that now refuses (the first send went through) can
 * never block getting the server's answer to the first send.
 */
function ResendForm({
  body,
  busy,
  resetKey,
  onResend,
}: {
  body: AttachBody;
  busy: boolean;
  resetKey: string;
  onResend: () => void;
}) {
  return (
    <>
      <KeyValueList
        title="The attach to send again"
        parts={[
          {
            items: [
              {
                label: "Member",
                value: body.user_id,
                mono: true,
                copy: { text: body.user_id, label: "Copy user ID" },
              },
              { label: "Order number", value: body.order_id, mono: true },
            ],
          },
        ]}
      />
      <FormField
        as="textarea"
        label="Reason"
        value={body.reason}
        disabled
        onChange={() => {}}
      />
      <TickConfirm
        mode="unlocks"
        text="This sends the same request again. The server applies it at most once and answers with what happened."
        actionLabel="Attach member"
        onAction={onResend}
        resetKey={resetKey}
        disabled={busy}
      />
    </>
  );
}

function PreviewForm({
  summary,
  token,
  reason,
  onReason,
  busy,
  locked,
  resetKey,
  onSubmit,
}: {
  summary: Attachable;
  token: string | null;
  reason: string;
  onReason: (reason: string) => void;
  busy: boolean;
  locked: boolean;
  resetKey: string;
  onSubmit: (summary: Attachable, token: string | null) => void;
}) {
  const currency = summary.evidence.currency ?? "";
  return (
    <>
      <KeyValueList
        title="What Attach member does"
        parts={[
          {
            items: [
              {
                label: "Member",
                value: summary.user_id,
                mono: true,
                copy: { text: summary.user_id, label: "Copy user ID" },
              },
              {
                label: "Member market",
                value: summary.after.market ?? EMPTY_VALUE,
              },
              {
                label: "Sets status to",
                value: restoredStatusWords(summary.restored_status),
              },
              { label: "Payout", value: moneyText(summary.payout, currency) },
              {
                label: "Sale amount",
                value: moneyText(summary.sale_amount, currency),
              },
              {
                label: "Ordered",
                value: summary.evidence.datetime_conversion
                  ? formatDateTimeLine(summary.evidence.datetime_conversion)
                  : EMPTY_VALUE,
              },
              {
                label: "Order refs",
                value:
                  summary.evidence.merchant_order_refs.join(" · ") ||
                  EMPTY_VALUE,
              },
              {
                label: "Evidence",
                value: evidenceWords(summary.evidence_kind),
              },
            ],
          },
        ]}
      />
      <FormField
        as="textarea"
        label="Reason"
        help="At least 10 characters. Saved in Platform activity."
        value={reason}
        maxLength={REASON_MAX}
        disabled={busy || locked}
        onChange={(event: ChangeEvent<HTMLTextAreaElement>) =>
          onReason(event.target.value)
        }
      />
      <TickConfirm
        mode="unlocks"
        text={attachEffect(summary)}
        actionLabel="Attach member"
        onAction={() => onSubmit(summary, token)}
        resetKey={resetKey}
        disabled={busy || !token || reason.trim().length < REASON_MIN}
      />
    </>
  );
}
