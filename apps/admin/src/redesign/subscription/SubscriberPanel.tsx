"use client";

import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef } from "react";

import { getSubscriptionDetail } from "@/lib/api/adminModulesApi";
import type { Subscription, SubscriptionPlan } from "@/types/adminModules";

import {
  EMPTY_VALUE,
  formatDateTimeLine,
  formatDateTimeParts,
} from "../format";
import { memberLinks } from "../member/memberLinks";
import Button, { ButtonLink } from "../ui/Button";
import DetailPanel from "../ui/DetailPanel";
import KeyValueList from "../ui/KeyValueList";
import MemberCell from "../ui/MemberCell";
import Notice from "../ui/Notice";
import StateBlock from "../ui/StateBlock";
import StatusPill from "../ui/StatusPill";
import ReadProblem, { RefreshProblem } from "./ReadProblem";
import {
  FAILED_NOTICE_WAITING,
  SUBSCRIPTION_QUERY_ROOT,
  canCancelSubscription,
  failedNotice,
  memberWords,
  nextPaymentItem,
  panelSubLine,
  paymentHistory,
  paymentLine,
  planLine,
  readRefused,
  rowCurrency,
  subscriptionStatusPill,
} from "./subscriptionModel";

type Payment = { date: string; amount: number; status: string };

/** What the Payments part draws. */
type PaymentsState =
  | { kind: "loading" }
  | { kind: "error"; error: unknown }
  /** No server for them yet: no ID to read by, or a read without them. */
  | { kind: "waiting" }
  | { kind: "list"; payments: Payment[] };

type Props = {
  /** The row whose View was pressed; null keeps the panel closed. */
  row: Subscription | null;
  plans: readonly SubscriptionPlan[];
  /** Super Admin only: the API refuses the action to every other role. */
  mayCancel: boolean;
  onCancel: () => void;
  onClose: () => void;
};

/**
 * Board 1C: one subscriber opened, in the 440px roomy panel. The facts come
 * from the list row; the payments come from one read of the subscription,
 * made only once View is pressed.
 */
export default function SubscriberPanel({
  row,
  plans,
  mayCancel,
  onCancel,
  onClose,
}: Props) {
  const name = row ? memberWords(row) : "Subscriber";
  const canCancel = row !== null && mayCancel && canCancelSubscription(row);
  const metaRef = useRef<HTMLParagraphElement>(null);

  // After a cancel, Cancel subscription goes away.
  // Focus was on it (the question hands focus back to its opener), so it
  // would fall to the page: keep it in the panel instead.
  const couldCancel = useRef(canCancel);
  useEffect(() => {
    const lostCancel = couldCancel.current && !canCancel;
    couldCancel.current = canCancel;
    if (!lostCancel) return;
    const active = document.activeElement;
    if (active && active !== document.body) return;
    metaRef.current?.closest<HTMLElement>('[role="dialog"]')?.focus();
  }, [canCancel]);

  return (
    <DetailPanel
      open={row !== null}
      title={name}
      density="roomy"
      onClose={onClose}
      closeLabel="Close subscriber"
      recordId={row?.id}
      meta={
        row ? (
          <p ref={metaRef} className="text-ggc-body text-ggc-ink-muted m-0">
            {panelSubLine(row)}
          </p>
        ) : null
      }
      footer={
        row ? (
          <>
            {canCancel ? (
              <Button variant="secondary" size="sm" onClick={onCancel}>
                Cancel subscription
              </Button>
            ) : null}
            {/* No user ID in the read: no member page to open. */}
            {row.userId ? (
              <ButtonLink
                variant="primary"
                href={memberLinks(row.userId, null, false).hub}
              >
                Open member
              </ButtonLink>
            ) : null}
          </>
        ) : null
      }
    >
      {row ? <SubscriberFacts row={row} plans={plans} /> : null}
    </DetailPanel>
  );
}

function SubscriberFacts({
  row,
  plans,
}: {
  row: Subscription;
  plans: readonly SubscriptionPlan[];
}) {
  // A row with no ID has nothing to read by: no request to /undefined.
  const hasId = Boolean(row.id);
  const detailQ = useQuery({
    queryKey: [...SUBSCRIPTION_QUERY_ROOT, "detail", row.id],
    queryFn: () => getSubscriptionDetail(row.id),
    enabled: hasId,
  });
  let payments: PaymentsState;
  if (!hasId) payments = { kind: "waiting" };
  else if (detailQ.isPending) payments = { kind: "loading" };
  else if (detailQ.isLoadingError) {
    payments = { kind: "error", error: detailQ.error };
  } else {
    // A read again that fails (after a cancel) keeps the payments read
    // before, under a note.
    const read = paymentHistory(detailQ.data);
    payments = read ? { kind: "list", payments: read } : { kind: "waiting" };
  }
  const next = nextPaymentItem(row, plans);

  return (
    <>
      <KeyValueList
        labelWidth={140}
        parts={[
          {
            items: [
              {
                label: "Member",
                value: <MemberCell name={row.userName} id={row.userId} />,
              },
              { label: "Plan", value: planLine(row, plans) },
              { label: "Started", value: formatDateTimeLine(row.startDate) },
              {
                label: next.label,
                // No auto-renew from the server: neither a payment nor an end.
                value: next.value ?? (
                  <StateBlock variant="waiting">{EMPTY_VALUE}</StateBlock>
                ),
              },
              {
                label: "Status",
                value: <StatusPill {...subscriptionStatusPill(row.status)} />,
              },
            ],
          },
        ]}
      />

      {row.status === "past_due" ? (
        <Notice tone="rule">
          <strong className="font-bold">Payment failed</strong>
          <FailedWords row={row} payments={payments} plans={plans} />
        </Notice>
      ) : null}

      {detailQ.isRefetchError ? (
        <RefreshProblem what="payments" error={detailQ.error} />
      ) : null}
      <Payments
        state={payments}
        currency={rowCurrency(row, plans)}
        onRetry={() => void detailQ.refetch()}
      />
    </>
  );
}

/**
 * The Payment failed note's sentence: the failure and its grace, from the
 * payments. While they load or could not load, the Payments part below says
 * so and the note names no day. Payments that name no failure (or no
 * server for them) draw the sentence as waiting: never a day taken from the
 * next payment (review r4 M1).
 */
function FailedWords({
  row,
  payments,
  plans,
}: {
  row: Subscription;
  payments: PaymentsState;
  plans: readonly SubscriptionPlan[];
}) {
  if (payments.kind === "loading" || payments.kind === "error") return null;
  const words = failedNotice(
    row,
    payments.kind === "list" ? payments.payments : null,
    plans,
  );
  if (words) {
    return (
      <>
        <br />
        {words}
      </>
    );
  }
  return (
    <div className="mt-1">
      <StateBlock variant="waiting">{FAILED_NOTICE_WAITING}</StateBlock>
    </div>
  );
}

function Payments({
  state,
  currency,
  onRetry,
}: {
  state: PaymentsState;
  currency: string;
  onRetry: () => void;
}) {
  if (state.kind === "loading") {
    return (
      <StateBlock
        variant="loading"
        shape="lines"
        count={3}
        label="Loading payments"
      />
    );
  }
  if (state.kind === "error") {
    return (
      <ReadProblem
        what="payments"
        error={state.error}
        onRetry={readRefused(state.error) ? null : onRetry}
      />
    );
  }
  if (state.kind === "waiting") {
    // Drawn greyed, never "No payment recorded.": the server cannot say yet.
    return (
      <section className="flex min-w-0 flex-col gap-2.5">
        <h3 className="text-ggc-card-title text-ggc-ink m-0 font-bold">
          Payments
        </h3>
        <StateBlock variant="waiting">
          <KeyValueList
            labelWidth={140}
            parts={[{ items: [{ label: "Last payment", value: EMPTY_VALUE }] }]}
          />
        </StateBlock>
      </section>
    );
  }
  const history = state.payments;
  if (history.length === 0) {
    return (
      <KeyValueList
        title="Payments"
        parts={[
          {
            items: [
              {
                label: "None yet",
                value: "No payment recorded.",
                tone: "muted",
              },
            ],
          },
        ]}
      />
    );
  }
  // One part per payment: two payments on one day share a label, and a
  // part is keyed by its place, not its label.
  return (
    <KeyValueList
      title="Payments"
      labelWidth={140}
      parts={history.map((payment) => ({
        items: [
          {
            label: formatDateTimeParts(payment.date).date,
            value: paymentLine(payment, currency),
          },
        ],
      }))}
    />
  );
}
