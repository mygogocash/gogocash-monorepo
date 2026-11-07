"use client";

import { useRef, type Ref } from "react";

import type { Referral, ReferralReceipt } from "@/types/adminModules";

import { ButtonLink } from "../ui/Button";
import DetailPanel from "../ui/DetailPanel";
import KeyValueList from "../ui/KeyValueList";
import { memberWords } from "../ui/memberWords";
import { isRefusal } from "../ui/refusal";
import StateBlock from "../ui/StateBlock";
import { bonusFacts, referralFacts, serverWords } from "./referralProgramModel";
import { RefusalWords, useTryAgainFocus } from "./tryAgainFocus";
import { useReferralReceipt } from "./useReferralProgramData";

type Props = { row: Referral | null; onClose: () => void };

function ReferralBody({
  receipt,
  error,
  refusalRef,
  onRetry,
}: {
  receipt: ReferralReceipt | undefined;
  error: unknown;
  refusalRef: Ref<HTMLParagraphElement>;
  onRetry: () => void;
}) {
  if (error) {
    return isRefusal(error) ? (
      <RefusalWords ref={refusalRef} error={error} />
    ) : (
      <StateBlock
        variant="error"
        what="this referral"
        reason={serverWords(error)}
        onRetry={onRetry}
      />
    );
  }
  if (!receipt) {
    return (
      <StateBlock
        variant="loading"
        shape="lines"
        count={6}
        label="Loading this referral"
      />
    );
  }
  return (
    <>
      <KeyValueList
        title="Referral"
        labelWidth={140}
        parts={[{ items: referralFacts(receipt) }]}
      />
      {receipt.lines.length > 0 ? (
        <KeyValueList
          title="Bonuses"
          labelWidth={140}
          parts={receipt.lines.map((line) => ({ items: bonusFacts(line) }))}
        />
      ) : (
        <StateBlock
          variant="empty"
          title="No bonus yet"
          text="The inviter earns from this friend's approved conversions."
        />
      )}
      <div>
        <ButtonLink
          href="/referral-payouts"
          variant="text"
          trailingIcon="chevronRight"
        >
          Open Referral payouts
        </ButtonLink>
      </div>
    </>
  );
}

/** Board 1E: one referral in the 440px side panel (GET /admin/referrals/:friendId/receipt). */
export default function ReferralPanel({ row, onClose }: Props) {
  const receiptQ = useReferralReceipt(row ? row.friendId : null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const refusalRef = useRef<HTMLParagraphElement>(null);
  // Try again sends focus to the refusal words or the panel itself (as on
  // open), never the page body behind it (#5281 L3).
  const pressedTryAgain = useTryAgainFocus(receiptQ.isFetching);
  return (
    <DetailPanel
      open={row !== null}
      title={row?.friendName.trim() || "Referral"}
      meta={
        row ? (
          <span className="text-ggc-caption text-ggc-ink-faint">
            {`Invited by ${memberWords(row.inviterName, row.inviterId)}`}
          </span>
        ) : null
      }
      density="roomy"
      closeLabel="Close referral"
      recordId={row?.friendId}
      onClose={onClose}
    >
      {row ? (
        // `contents` keeps the panel's own spacing; the box only finds the panel.
        <div ref={bodyRef} className="contents">
          <ReferralBody
            receipt={receiptQ.data}
            error={receiptQ.isError ? receiptQ.error : null}
            refusalRef={refusalRef}
            onRetry={() => {
              pressedTryAgain({
                home: () =>
                  bodyRef.current?.closest<HTMLElement>('[role="dialog"]') ??
                  null,
                words: () => refusalRef.current,
              });
              void receiptQ.refetch();
            }}
          />
        </div>
      ) : null}
    </DetailPanel>
  );
}
