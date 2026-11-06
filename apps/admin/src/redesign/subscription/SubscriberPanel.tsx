"use client";

import { useEffect, useRef } from "react";

import type { Subscription, SubscriptionPlan } from "@/types/adminModules";

import { EMPTY_VALUE, formatDateTimeLine } from "../format";
import { memberLinks } from "../member/memberLinks";
import Button, { ButtonLink } from "../ui/Button";
import DetailPanel from "../ui/DetailPanel";
import KeyValueList from "../ui/KeyValueList";
import MemberCell from "../ui/MemberCell";
import StateBlock from "../ui/StateBlock";
import StatusPill from "../ui/StatusPill";
import {
  canCancelSubscription,
  memberWords,
  nextPaymentItem,
  panelSubLine,
  planLine,
  subscriptionStatusPill,
} from "./subscriptionModel";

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
 * from the list row. The API serves no payment history (#5286, #5514), so
 * Payments waits on the server and the panel makes no read of its own.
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
  const next = nextPaymentItem(row);
  // When it paused or was cancelled, as the server stamped it (#5286).
  const stopped = [
    ...(row.pausedAt
      ? [{ label: "Paused", value: formatDateTimeLine(row.pausedAt) }]
      : []),
    ...(row.cancelledAt
      ? [{ label: "Cancelled", value: formatDateTimeLine(row.cancelledAt) }]
      : []),
  ];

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
              ...stopped,
              {
                label: "Status",
                value: <StatusPill {...subscriptionStatusPill(row.status)} />,
              },
            ],
          },
        ]}
      />

      <Payments />
    </>
  );
}

/**
 * Drawn greyed, never "No payment recorded.": the API serves no payment
 * history, so it cannot say. A list comes back with a server that serves
 * one, read through the typed client.
 */
function Payments() {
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
