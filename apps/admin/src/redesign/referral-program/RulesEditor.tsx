"use client";

import { useState, type ChangeEvent, type ReactNode } from "react";

import { EMPTY_VALUE } from "../format";
import Button from "../ui/Button";
import FormField, { type FormFieldOption } from "../ui/FormField";
import KeyValueList from "../ui/KeyValueList";
import Notice from "../ui/Notice";
import StatusPill from "../ui/StatusPill";
import TickConfirm from "../ui/TickConfirm";
import {
  RULE_HELP,
  fixedLines,
  rulesErrors,
  rulesPayload,
  saveRefused,
  serverWords,
  type Programme,
  type RulesDraft,
} from "./referralProgramModel";
import { useSaveProgramme } from "./useReferralProgramData";

const BONUS_OPTIONS: readonly FormFieldOption[] = [
  { value: "on", label: "On" },
  { value: "off", label: "Off" },
];

const RULES_CHECK =
  "I checked the new rules. They change what inviters earn from now on.";

/** Under a failed read's words while the editor stays open (#5281 review M1). */
const READ_PROBLEM_LINE =
  "The boxes keep the rules as you opened them. Payouts and the start date show again when a read answers.";

/**
 * The Payouts line: Running or Paused, and, only when the page passes the
 * callbacks (a Super Admin, not editing), the one way to change it.
 */
export function PayoutsValue({
  paused,
  onPause,
  onResume,
}: {
  paused: boolean | null;
  onPause?: () => void;
  onResume?: () => void;
}) {
  if (paused === null) return <>{EMPTY_VALUE}</>;
  return (
    <span className="flex flex-wrap items-center gap-2">
      <StatusPill status={paused ? "Paused" : "Running"} />
      {paused && onResume ? (
        <Button size="sm" variant="secondary" onClick={onResume}>
          Resume payouts
        </Button>
      ) : null}
      {!paused && onPause ? (
        <Button size="sm" variant="dangerOutline" onClick={onPause}>
          Pause payouts
        </Button>
      ) : null}
    </span>
  );
}

type Props = {
  programme: Programme;
  /** The saved rules as boxes (the card only opens the editor when every one loaded). */
  initial: RulesDraft;
  /**
   * The card's words for a programme read that failed while the editor is
   * open, drawn above the boxes; null once a read answers (#5281 review M1).
   */
  readProblem: ReactNode;
  /**
   * Payouts and the start date are not known: the last read failed or a read
   * is running. They show a dash until a read answers (#5281 review M1).
   */
  unknown: boolean;
  onCancel: () => void;
  onSaved: () => void;
  /** No answer in time, no answer at all, or a 5xx: the rules may still have been saved (#5244). */
  onUnconfirmed: (error: unknown) => void;
  /** A refusal (4xx). Its words stay in the card; the page drops its standing line (#5244 review R1). */
  onRefused: () => void;
  /** The rules save answered after its deadline, with the save's number (#5244 review R3, #5281). */
  onLate: (save: number) => void;
};

/**
 * Board 1B: only the lines that can change become boxes. Each changed box is
 * checked by the server's rule, the save waits for the tick, and it sends
 * only what changed (never the pause).
 */
export default function RulesEditor({
  programme,
  initial,
  readProblem,
  unknown,
  onCancel,
  onSaved,
  onUnconfirmed,
  onRefused,
  onLate,
}: Props) {
  const save = useSaveProgramme((_payload, id) => onLate(id));
  // The record the draft was made from. The live record can move while the editor is
  // open (a pause answer, another admin's save), and that must not look like an edit.
  const [base] = useState(programme);
  const [draft, setDraft] = useState<RulesDraft>(initial);
  const [failure, setFailure] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const errors = rulesErrors(draft, base);
  const payload = rulesPayload(draft, base);

  function submit() {
    if (payload === null) return;
    setFailure(null);
    save.mutate(payload, {
      onSuccess: () => onSaved(),
      onError: (error) => {
        if (!saveRefused(error)) {
          onUnconfirmed(error);
          return;
        }
        setFailure(serverWords(error));
        // Untick the box so the admin checks again before retrying.
        setAttempt((value) => value + 1);
        onRefused();
      },
    });
  }

  return (
    <div className="flex flex-col gap-4">
      {readProblem ? (
        <div className="flex flex-col gap-2">
          {readProblem}
          <p className="text-ggc-body text-ggc-ink-muted m-0">
            {READ_PROBLEM_LINE}
          </p>
        </div>
      ) : null}
      <div className="grid grid-cols-[repeat(auto-fit,minmax(240px,1fr))] items-start gap-4">
        <FormField
          label="Share of the friend's cashback (%)"
          inputMode="decimal"
          autoComplete="off"
          value={draft.percent}
          onChange={(event) =>
            setDraft({ ...draft, percent: event.target.value })
          }
          state={errors.percent ? "invalid" : "default"}
          help={RULE_HELP.percent}
        />
        <FormField
          label="Conversions that earn"
          inputMode="numeric"
          autoComplete="off"
          value={draft.maxConversions}
          onChange={(event) =>
            setDraft({ ...draft, maxConversions: event.target.value })
          }
          state={errors.maxConversions ? "invalid" : "default"}
          help={`${RULE_HELP.maxConversions} The first approved conversions of each friend that pay.`}
        />
        <FormField
          label="Bought within (days)"
          inputMode="numeric"
          autoComplete="off"
          value={draft.windowDays}
          onChange={(event) =>
            setDraft({ ...draft, windowDays: event.target.value })
          }
          state={errors.windowDays ? "invalid" : "default"}
          help={`${RULE_HELP.windowDays} From signing up. Friends already invited keep their window.`}
        />
        <FormField
          label="Most per friend (THB)"
          inputMode="decimal"
          autoComplete="off"
          value={draft.maxCap}
          onChange={(event) =>
            setDraft({ ...draft, maxCap: event.target.value })
          }
          state={errors.maxCap ? "invalid" : "default"}
          help={`${RULE_HELP.maxCap} Each bonus is cut to this.`}
        />
        <FormField
          as="select"
          label="Bonus for new sign-ups"
          value={draft.bonus}
          options={BONUS_OPTIONS}
          onChange={(event: ChangeEvent<HTMLSelectElement>) =>
            setDraft({
              ...draft,
              bonus: event.target.value === "on" ? "on" : "off",
            })
          }
          help="For friends who sign up from now on. Friends who already signed up keep the setting they joined under."
        />
      </div>
      <KeyValueList
        labelWidth={170}
        parts={[
          {
            items: [
              ...fixedLines(programme, !unknown),
              {
                label: "Payouts",
                value: (
                  <PayoutsValue paused={unknown ? null : programme.paused} />
                ),
              },
            ],
          },
        ]}
      />
      {failure ? (
        <Notice tone="rule">{`The rules were not saved: ${failure}`}</Notice>
      ) : null}
      <TickConfirm
        mode="unlocks"
        text={RULES_CHECK}
        actionLabel={save.isPending ? "Saving…" : "Save rules"}
        onAction={submit}
        resetKey={`${draft.percent}|${draft.maxConversions}|${draft.windowDays}|${draft.maxCap}|${draft.bonus}|${attempt}`}
        onClear={save.isPending ? undefined : onCancel}
        clearLabel="Cancel"
        disabled={payload === null || save.isPending}
      />
    </div>
  );
}
