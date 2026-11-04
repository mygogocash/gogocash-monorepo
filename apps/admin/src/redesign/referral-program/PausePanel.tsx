"use client";

import { useState } from "react";

import DetailPanel, { DetailPanelSection } from "../ui/DetailPanel";
import FormField from "../ui/FormField";
import StateBlock from "../ui/StateBlock";
import TickConfirm from "../ui/TickConfirm";
import {
  saveRefused,
  serverWords,
  type Programme,
} from "./referralProgramModel";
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
  /** A programme read is in flight: Pause stays off until it lands (#5244). */
  reading: boolean;
  onClose: () => void;
  /** The server's answer to the pause, as saved. */
  onDone: (programme: Programme) => void;
  /** A refusal (4xx), in the server's words. The page shows it whatever panel is open (#5244). */
  onRefused: (words: string) => void;
  /** No answer in time, no answer at all, or a 5xx: the pause may still have been saved (#5244). */
  onUnconfirmed: (error: unknown) => void;
  /** The pause answered after its deadline, with the save's number (#5244 review R3, #5281). */
  onLate: (save: number) => void;
};

/**
 * Board 1D: Pause payouts asks first. It sends `{ referral_bonus_paused: true }`
 * and nothing else. The drawn reason is greyed: the server saves the switch
 * with no reason until #3960. The page reports every outcome (#5244), so a
 * panel that View or Plan replaced mid-save hides nothing.
 */
export default function PausePanel({
  open,
  busy,
  reading,
  onClose,
  onDone,
  onRefused,
  onUnconfirmed,
  onLate,
}: Props) {
  const save = useSaveProgramme((_payload, id) => onLate(id));
  const [attempt, setAttempt] = useState(0);
  // While a save runs, the panel cannot close.
  const saving = save.isPending || busy;

  function close() {
    if (saving) return;
    onClose();
  }

  function pause() {
    save.mutate(
      { referral_bonus_paused: true },
      {
        onSuccess: (programme) => onDone(programme),
        onError: (error) => {
          if (!saveRefused(error)) {
            onUnconfirmed(error);
            return;
          }
          // Untick the box so the admin checks again before retrying.
          setAttempt((value) => value + 1);
          onRefused(serverWords(error));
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
          disabled={save.isPending || reading}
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
    </DetailPanel>
  );
}
