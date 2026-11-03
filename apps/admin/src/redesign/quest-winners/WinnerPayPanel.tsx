"use client";

import { useState, type ChangeEvent } from "react";

import type { QuestLeaderboardRow } from "@/types/quest";

import DetailPanel from "../ui/DetailPanel";
import FormField from "../ui/FormField";
import KeyValueList, { type KeyValueItem } from "../ui/KeyValueList";
import Notice from "../ui/Notice";
import StateBlock from "../ui/StateBlock";
import StatusPill from "../ui/StatusPill";
import TickConfirm from "../ui/TickConfirm";
import { memberWords } from "../ui/memberWords";
import { prizeWords, QUEST_PRIZE_REASON_LIVE } from "./questWinnersModel";

const PAY_PANEL_TITLE = "Pay a prize into the wallet";
const REASON_LABEL = "Reason";
const REASON_HELP = "Saved to Platform activity";

type Props = {
  /** The row as the admin saw it when they pressed Pay into wallet. */
  row: QuestLeaderboardRow;
  questLabel: string;
  /**
   * Why Pay is off, in one line: the list is reloading or failed to reload, or
   * it no longer shows this member on this rank, unpaid, with this prize. Null
   * when the list as last loaded still does.
   */
  hold: string | null;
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
  hold,
  busy,
  error,
  attempt,
  onPay,
  onClose,
}: Props) {
  const [reason, setReason] = useState("");
  // D3 (#3667): the Member line is the username, trimmed. With none, only the
  // User ID line shows, as the kit's member cell does, and the sentences name
  // the user ID instead.
  const username = typeof row.username === "string" ? row.username.trim() : "";
  const who = memberWords(row.username, row.user_id);
  const member: KeyValueItem[] = username
    ? [{ label: "Member", value: username }]
    : [];
  const prize = prizeWords(row);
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
          text={`I checked that ${who} holds rank ${row.rank} and the prize is ${prize}`}
          actionLabel={busy ? "Paying…" : `Pay ${prize} into the wallet`}
          onAction={() => onPay(reason)}
          resetKey={`${row.rank}:${row.user_id}:${attempt}`}
          disabled={busy || hold !== null || reasonMissing}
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
              ...member,
              {
                label: "User ID",
                value: row.user_id,
                mono: true,
                copy: {
                  text: row.user_id,
                  label: username
                    ? `Copy user ID of ${username}`
                    : "Copy user ID",
                },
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
      {hold === null ? null : <Notice tone="rule">{hold}</Notice>}
      {error ? (
        <p role="alert" className="text-ggc-body text-ggc-danger m-0">
          {error}
        </p>
      ) : null}
    </DetailPanel>
  );
}
