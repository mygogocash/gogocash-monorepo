"use client";

import { useState, type ChangeEvent } from "react";

import Button from "../ui/Button";
import ConfirmDialog from "../ui/ConfirmDialog";
import DetailPanel from "../ui/DetailPanel";
import FormField, { type FormFieldOption } from "../ui/FormField";
import StateBlock from "../ui/StateBlock";
import TickConfirm from "../ui/TickConfirm";
import {
  CLEAR_PERIOD_PAYLOAD,
  PERIOD_HELP,
  hasPeriod,
  hasStoredPeriod,
  periodBoundaryLine,
  periodChanged,
  periodDraftFrom,
  periodEndsHelp,
  periodErrors,
  periodPayload,
  periodStartsHelp,
  saveRefused,
  serverWords,
  type BonusPeriod,
  type PeriodDraft,
  type PeriodPayload,
  type Programme,
} from "./referralProgramModel";
import { useSaveProgramme } from "./useReferralProgramData";

const PLAN_LINE =
  "Friends who join inside the period earn their inviter on purchases approved inside it. The usual rules apply again when it ends.";
const PERIOD_CHECK =
  "I checked the dates, the conversions that count and the max cap. They change what inviters earn while the period runs.";
const CLEAR_CONSEQUENCE =
  "The dates, the conversions that count and the max cap are removed, and the usual rules apply from then on.";
const CLEAR_CHECK = "I checked that this bonus period should be removed.";

const LIMIT_CHOICES: readonly FormFieldOption[] = [
  { value: "usual", label: "The usual limit" },
  { value: "none", label: "No limit" },
  { value: "number", label: "A number" },
];

function limitOf(value: string): PeriodDraft["limit"] {
  if (value === "none") return "none";
  return value === "number" ? "number" : "usual";
}

type FormProps = {
  period: BonusPeriod | null;
  percent: number | null;
  /** This panel's save or Clear is running. */
  saving: boolean;
  /** A programme read is in flight. */
  reading: boolean;
  /** Bumped after a refusal, so the tick clears. */
  attempt: number;
  onSave: (payload: PeriodPayload) => void;
  onCancel: () => void;
  onClear: () => void;
};

/**
 * The form, drawn only while the panel is open, so each opening starts from
 * the server's period. It judges changes against that opening copy, so a read
 * that lands while it is open never turns an untouched box into a change.
 */
function PeriodForm({
  period,
  percent,
  saving,
  reading,
  attempt,
  onSave,
  onCancel,
  onClear,
}: FormProps) {
  const [base] = useState<PeriodDraft>(() => periodDraftFrom(period));
  const [draft, setDraft] = useState<PeriodDraft>(base);
  // Nothing is marked until something changed.
  const errors: ReturnType<typeof periodErrors> = periodChanged(draft, base)
    ? periodErrors(draft)
    : {};
  const payload = periodPayload(draft, base);
  const off = saving || reading;

  return (
    <div className="flex flex-col gap-4">
      <p className="text-ggc-body text-ggc-ink-muted m-0">{PLAN_LINE}</p>
      {period && hasPeriod(period) ? (
        <p className="text-ggc-body text-ggc-ink-muted m-0">
          {`Saved: ${periodBoundaryLine(period.startsAt)} to ${periodBoundaryLine(period.endsAt)}`}
        </p>
      ) : null}
      <FormField
        label="Starts"
        type="date"
        value={draft.starts}
        onChange={(event: ChangeEvent<HTMLInputElement>) =>
          setDraft({ ...draft, starts: event.target.value })
        }
        state={errors.starts ? "invalid" : "default"}
        help={errors.starts ?? periodStartsHelp(draft.starts)}
      />
      <FormField
        label="Ends"
        type="date"
        value={draft.ends}
        onChange={(event: ChangeEvent<HTMLInputElement>) =>
          setDraft({ ...draft, ends: event.target.value })
        }
        state={errors.ends ? "invalid" : "default"}
        help={errors.ends ?? periodEndsHelp(draft.ends)}
      />
      <StateBlock variant="waiting">
        <FormField
          label="Rate (%)"
          placeholder={percent === null ? "" : `The usual ${percent}%`}
          value=""
          disabled
        />
      </StateBlock>
      <FormField
        as="select"
        label="Conversions that count"
        value={draft.limit}
        options={LIMIT_CHOICES}
        onChange={(event: ChangeEvent<HTMLSelectElement>) =>
          setDraft({ ...draft, limit: limitOf(event.target.value) })
        }
        help={PERIOD_HELP.limit}
      />
      {draft.limit === "number" ? (
        <FormField
          label="Number of conversions"
          inputMode="numeric"
          autoComplete="off"
          value={draft.count}
          onChange={(event: ChangeEvent<HTMLInputElement>) =>
            setDraft({ ...draft, count: event.target.value })
          }
          state={errors.count ? "invalid" : "default"}
          help={PERIOD_HELP.count}
        />
      ) : null}
      <FormField
        label="Max cap (THB)"
        inputMode="decimal"
        autoComplete="off"
        value={draft.cap}
        onChange={(event: ChangeEvent<HTMLInputElement>) =>
          setDraft({ ...draft, cap: event.target.value })
        }
        state={errors.cap ? "invalid" : "default"}
        help={PERIOD_HELP.cap}
      />
      {period && hasStoredPeriod(period) ? (
        <div>
          <Button variant="dangerOutline" disabled={off} onClick={onClear}>
            Clear bonus period
          </Button>
        </div>
      ) : null}
      <TickConfirm
        mode="unlocks"
        text={PERIOD_CHECK}
        actionLabel={saving ? "Saving…" : "Save bonus period"}
        onAction={() => {
          if (payload) onSave(payload);
        }}
        resetKey={`${draft.starts}|${draft.ends}|${draft.limit}|${draft.count}|${draft.cap}|${attempt}`}
        onClear={saving ? undefined : onCancel}
        clearLabel="Cancel"
        disabled={payload === null || off}
      />
    </div>
  );
}

type Props = {
  open: boolean;
  /** The server's period; null while the programme has not loaded. */
  period: BonusPeriod | null;
  /** The usual rate, for the greyed Rate box. */
  percent: number | null;
  /** A programme read is in flight: Save and Clear stay off until it lands (#5244). */
  reading: boolean;
  onClose: () => void;
  /** The server's answer to a save (`cleared` false) or a Clear (`cleared` true). */
  onSaved: (saved: Programme, cleared: boolean) => void;
  /** A refusal (4xx), in the server's words. */
  onRefused: (words: string, cleared: boolean) => void;
  /** No answer in time, no answer at all, or a 5xx: it may still have been saved. */
  onUnconfirmed: (error: unknown, cleared: boolean) => void;
  /** A save (`cleared` false) or a Clear (`cleared` true) answered after its deadline, with the save's number (#5244 review R3, #5281). */
  onLate: (cleared: boolean, save: number) => void;
};

/**
 * Board 1C, live since #5239 (#5244): the dates as whole Bangkok days, the
 * conversions that count and the max cap, saved after the tick with only what
 * changed and never the pause. Clear sends the four fields as null after its
 * own confirm. The rate stays greyed: a period has no rate of its own on the
 * server. The save lives here, outside the form, so its outcome still reaches
 * the page when View or Pause replaced the panel mid-save.
 */
export default function PlanBonusPanel({
  open,
  period,
  percent,
  reading,
  onClose,
  onSaved,
  onRefused,
  onUnconfirmed,
  onLate,
}: Props) {
  // Clear sends this exact constant object, so the late answer can tell a Clear from a save.
  const save = useSaveProgramme((payload, id) =>
    onLate(payload === CLEAR_PERIOD_PAYLOAD, id),
  );
  const [attempt, setAttempt] = useState(0);
  const [clearOpen, setClearOpen] = useState(false);
  const [clearError, setClearError] = useState<string | null>(null);
  const saving = save.isPending;

  function close() {
    if (saving) return;
    onClose();
  }

  function send(payload: PeriodPayload, cleared: boolean) {
    save.mutate(payload, {
      onSuccess: (saved) => {
        setClearOpen(false);
        onSaved(saved, cleared);
      },
      onError: (error) => {
        if (!saveRefused(error)) {
          setClearOpen(false);
          onUnconfirmed(error, cleared);
          return;
        }
        const words = serverWords(error);
        // Untick the box so the admin checks again before retrying.
        setAttempt((value) => value + 1);
        if (cleared) setClearError(words);
        onRefused(words, cleared);
      },
    });
  }

  return (
    <>
      <DetailPanel
        open={open}
        title="Plan a bonus period"
        density="roomy"
        closeLabel="Close bonus period"
        onClose={close}
      >
        <PeriodForm
          period={period}
          percent={percent}
          saving={saving}
          reading={reading}
          attempt={attempt}
          onSave={(payload) => send(payload, false)}
          onCancel={close}
          onClear={() => {
            setClearError(null);
            setClearOpen(true);
          }}
        />
      </DetailPanel>
      <ConfirmDialog
        open={clearOpen}
        title="Clear the special bonus period?"
        consequence={CLEAR_CONSEQUENCE}
        confirmLabel="Clear bonus period"
        tone="danger"
        check={CLEAR_CHECK}
        busy={saving}
        error={clearError}
        onConfirm={() => {
          setClearError(null);
          send(CLEAR_PERIOD_PAYLOAD, true);
        }}
        onCancel={() => setClearOpen(false)}
      />
    </>
  );
}
