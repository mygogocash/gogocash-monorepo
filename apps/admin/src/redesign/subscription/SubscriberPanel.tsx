"use client";

import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef } from "react";

import { getSubscriptionDetail } from "@/lib/api/adminModulesApi";
import type { Subscription, SubscriptionPlan } from "@/types/adminModules";

import { formatDateTimeLine, formatDateTimeParts } from "../format";
import { memberLinks } from "../member/memberLinks";
import Button, { ButtonLink } from "../ui/Button";
import DetailPanel from "../ui/DetailPanel";
import KeyValueList from "../ui/KeyValueList";
import MemberCell from "../ui/MemberCell";
import Notice from "../ui/Notice";
import StateBlock from "../ui/StateBlock";
import StatusPill from "../ui/StatusPill";
import ReadProblem from "./ReadProblem";
import {
  SUBSCRIPTION_QUERY_ROOT,
  failedNotice,
  memberWords,
  nextPaymentItem,
  panelSubLine,
  paymentLine,
  planLine,
  readRefused,
  subscriptionStatusPill,
} from "./subscriptionModel";

type Payment = { date: string; amount: number; status: string };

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
  const canCancel = Boolean(row) && mayCancel && row?.status !== "cancelled";
  const metaRef = useRef<HTMLParagraphElement>(null);

  // After a cancel the row is read again and Cancel subscription goes away.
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
  const detailQ = useQuery({
    queryKey: [...SUBSCRIPTION_QUERY_ROOT, "detail", row.id],
    queryFn: () => getSubscriptionDetail(row.id),
  });
  const history: Payment[] | null = detailQ.isSuccess
    ? Array.isArray(detailQ.data?.billingHistory)
      ? detailQ.data.billingHistory
      : []
    : null;
  const next = nextPaymentItem(row);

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
              next,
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
          <br />
          {failedNotice(row, history, plans)}
        </Notice>
      ) : null}

      <Payments
        history={history}
        pending={detailQ.isPending}
        error={detailQ.isError ? detailQ.error : null}
        onRetry={() => void detailQ.refetch()}
      />
    </>
  );
}

function Payments({
  history,
  pending,
  error,
  onRetry,
}: {
  history: Payment[] | null;
  pending: boolean;
  error: unknown;
  onRetry: () => void;
}) {
  if (pending) {
    return (
      <StateBlock
        variant="loading"
        shape="lines"
        count={3}
        label="Loading payments"
      />
    );
  }
  if (error || !history) {
    return (
      <ReadProblem
        what="payments"
        error={error}
        onRetry={readRefused(error) ? null : onRetry}
      />
    );
  }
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
            value: paymentLine(payment),
          },
        ],
      }))}
    />
  );
}
