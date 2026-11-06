"use client";

import type { Referral, ReferralReceipt } from "@/types/adminModules";

import { refusalWords } from "../referral-payouts/referralPayoutsModel";
import { ButtonLink } from "../ui/Button";
import DetailPanel from "../ui/DetailPanel";
import KeyValueList from "../ui/KeyValueList";
import { memberWords } from "../ui/memberWords";
import StateBlock from "../ui/StateBlock";
import {
  bonusFacts,
  isRefusal,
  referralFacts,
  serverWords,
} from "./referralProgramModel";
import { useReferralReceipt } from "./useReferralProgramData";

type Props = { row: Referral | null; onClose: () => void };

function ReferralBody({
  receipt,
  error,
  onRetry,
}: {
  receipt: ReferralReceipt | undefined;
  error: unknown;
  onRetry: () => void;
}) {
  if (error) {
    return isRefusal(error) ? (
      <p className="text-ggc-body text-ggc-ink-muted m-0">
        {refusalWords(error)}
      </p>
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
        <ReferralBody
          receipt={receiptQ.data}
          error={receiptQ.isError ? receiptQ.error : null}
          onRetry={() => void receiptQ.refetch()}
        />
      ) : null}
    </DetailPanel>
  );
}
