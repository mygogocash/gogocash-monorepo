"use client";

import { useState, type ChangeEvent } from "react";

import type { QuestLeaderboardRow } from "@/types/quest";

import { formatMoney } from "../format";
import DetailPanel from "../ui/DetailPanel";
import FormField from "../ui/FormField";
import KeyValueList from "../ui/KeyValueList";
import Notice from "../ui/Notice";
import StateBlock from "../ui/StateBlock";
import StatusPill from "../ui/StatusPill";
import TickConfirm from "../ui/TickConfirm";
import { QUEST_PRIZE_REASON_LIVE } from "./questWinnersModel";

const PAY_PANEL_TITLE = "Pay a prize into the wallet";
const REASON_LABEL = "Reason";
const REASON_HELP = "Saved to Platform activity";

type Props = {
  /** The row as the admin saw it when they pressed Pay into wallet. */
  row: QuestLeaderboardRow;
  questLabel: string;
  /** The row still holds this rank, unpaid, on the list as last loaded. */
  stillPayable: boolean;
  busy: boolean;
  /** The server's refusal, as it came. */
  error: string | null;
  /** Changes after each refusal, so the tick clears and can be ticked again. */
  attempt: number;
  onPay: (reason: string) => void;
  onClose: () => void;
};

/**
 * Board 1C: one unpaid prize, paid into the winner's wallet. The reason box
 * waits on #4368; the tick unlocks the one final button, and the server
 * checks the rank, the member and the amount again before anything moves.
 */
export default function WinnerPayPanel({
  row,
  questLabel,
  stillPayable,
  busy,
  error,
  attempt,
  onPay,
  onClose,
}: Props) {
  const [reason, setReason] = useState("");
  const name = row.username || "Unknown member";
  const prize = formatMoney(row.reward, row.currency || "THB");
  const reasonMissing = QUEST_PRIZE_REASON_LIVE && reason.trim() === "";

  const reasonBox = (
    <FormField
      as="textarea"
      label={REASON_LABEL}
      help={REASON_HELP}
      rows={3}
      value={QUEST_PRIZE_REASON_LIVE ? reason : ""}
      readOnly={!QUEST_PRIZE_REASON_LIVE}
      disabled={!QUEST_PRIZE_REASON_LIVE || busy}
      onChange={(event: ChangeEvent<HTMLTextAreaElement>) =>
        setReason(event.target.value)
      }
    />
  );

  return (
    <DetailPanel
      open
      density="roomy"
      title={PAY_PANEL_TITLE}
      status={<StatusPill label="Unpaid" tone="warning" />}
      closeLabel="Close prize"
      recordId={`${row.rank}:${row.user_id}`}
      onClose={() => {
        if (!busy) onClose();
      }}
      footer={
        <TickConfirm
          mode="unlocks"
          text={`I checked that ${name} holds rank ${row.rank} and the prize is ${prize}`}
          actionLabel={busy ? "Paying…" : `Pay ${prize} into the wallet`}
          onAction={() => onPay(reason)}
          resetKey={`${row.rank}:${row.user_id}:${attempt}`}
          disabled={busy || !stillPayable || reasonMissing}
        />
      }
    >
      <KeyValueList
        title="Prize"
        labelWidth={128}
        parts={[
          {
            items: [
              { label: "Quest", value: questLabel },
              { label: "Rank", value: String(row.rank) },
              { label: "Member", value: name },
              {
                label: "User ID",
                value: row.user_id,
                mono: true,
                copy: { text: row.user_id, label: `Copy user ID of ${name}` },
              },
              { label: "Prize", value: prize, tone: "accent" },
            ],
          },
        ]}
      />
      <Notice tone="rule">
        This writes an approved quest conversion into the member&apos;s wallet.
        It cannot be undone from this page.
      </Notice>
      {QUEST_PRIZE_REASON_LIVE ? (
        reasonBox
      ) : (
        <StateBlock variant="waiting">{reasonBox}</StateBlock>
      )}
      {stillPayable ? null : (
        <Notice tone="rule">
          The list changed since you opened this prize. Close this panel and
          pick the row again.
        </Notice>
      )}
      {error ? (
        <p role="alert" className="text-ggc-body text-ggc-danger m-0">
          {error}
        </p>
      ) : null}
    </DetailPanel>
  );
}
