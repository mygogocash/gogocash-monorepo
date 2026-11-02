"use client";

import { useQuery } from "@tanstack/react-query";

import { getSubscriptionDetail } from "@/lib/api/adminModulesApi";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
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
import {
  SUBSCRIPTION_QUERY_ROOT,
  failedNotice,
  memberWords,
  nextPaymentItem,
  panelSubLine,
  paymentLine,
  planLine,
  subscriptionStatusPill,
} from "./subscriptionModel";

const NO_ANSWER = "The server did not answer. Try again in a moment.";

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
          <p className="text-ggc-body text-ggc-ink-muted m-0">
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
            <ButtonLink
              variant="primary"
              href={memberLinks(row.userId, null, false).hub}
            >
              Open member
            </ButtonLink>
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
      <StateBlock
        variant="error"
        what="payments"
        reason={getApiErrorMessage(error, NO_ANSWER)}
        onRetry={onRetry}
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
