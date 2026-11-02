"use client";

import { useState } from "react";

import DetailPanel, { DetailPanelSection } from "../ui/DetailPanel";
import FormField from "../ui/FormField";
import Notice from "../ui/Notice";
import StateBlock from "../ui/StateBlock";
import TickConfirm from "../ui/TickConfirm";
import { serverWords, type Programme } from "./referralProgramModel";
import { useSaveProgramme } from "./useReferralProgramData";

/** What the hold does, in the server's own terms (referral-reward-settings.ts, the DTO's description). */
const HELD_LINES = [
  "Every referral bonus payment waits. None is settled while payouts are paused.",
  "Nothing owed is lost. Held bonuses are paid on the first nightly run after payouts resume.",
  "Who qualifies does not change.",
] as const;

const PAUSE_CHECK =
  "I checked: every referral bonus payment waits until payouts resume.";

type Props = {
  open: boolean;
  /** A resume save is running: the panel stays open until its answer shows. */
  busy: boolean;
  onClose: () => void;
  /** The server's answer to the pause, as saved. */
  onDone: (programme: Programme) => void;
};

/**
 * Board 1D: Pause payouts asks first. It sends `{ referral_bonus_paused: true }`
 * and nothing else. The drawn reason is greyed: the server saves the switch
 * with no reason until #3960.
 */
export default function PausePanel({ open, busy, onClose, onDone }: Props) {
  const save = useSaveProgramme();
  const [failure, setFailure] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  // While a save runs, the panel cannot close, so its outcome always shows here.
  const saving = save.isPending || busy;

  function close() {
    if (saving) return;
    setFailure(null);
    onClose();
  }

  function pause() {
    setFailure(null);
    save.mutate(
      { referral_bonus_paused: true },
      {
        onSuccess: (programme) => onDone(programme),
        onError: (error) => {
          setFailure(serverWords(error));
          setAttempt((value) => value + 1);
        },
      },
    );
  }

  return (
    <DetailPanel
      open={open}
      title="Pause payouts"
      density="roomy"
      closeLabel="Close pause payouts"
      onClose={close}
      footer={
        <TickConfirm
          mode="unlocks"
          text={PAUSE_CHECK}
          actionLabel={save.isPending ? "Pausing…" : "Pause payouts"}
          onAction={pause}
          resetKey={`pause|${attempt}`}
          onClear={saving ? undefined : close}
          clearLabel="Cancel"
          disabled={save.isPending}
        />
      }
    >
      <DetailPanelSection title="What is held">
        <ul className="text-ggc-body text-ggc-ink m-0 flex list-disc flex-col gap-0.5 pl-5 tabular-nums">
          {HELD_LINES.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      </DetailPanelSection>
      <DetailPanelSection title="Reason">
        <StateBlock variant="waiting">
          <FormField
            as="textarea"
            label="Reason"
            optional
            help="Saved to Platform activity"
            value=""
            disabled
          />
        </StateBlock>
      </DetailPanelSection>
      {failure ? (
        <Notice tone="rule">{`Payouts were not paused: ${failure}`}</Notice>
      ) : null}
    </DetailPanel>
  );
}
