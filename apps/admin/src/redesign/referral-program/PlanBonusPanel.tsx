"use client";

import { formatDateTimeLine } from "../format";
import Button from "../ui/Button";
import DetailPanel from "../ui/DetailPanel";
import FormField, { type FormFieldOption } from "../ui/FormField";
import StateBlock from "../ui/StateBlock";
import type { BonusPeriod } from "./referralProgramModel";

const PLAN_LINE =
  "Friends who join inside the period earn their inviter on purchases approved inside it. The usual rules apply again when it ends.";

const CONVERSION_CHOICES: readonly FormFieldOption[] = [
  { value: "usual", label: "The usual limit" },
  { value: "unlimited", label: "Unlimited" },
  { value: "number", label: "A number" },
];

type Props = {
  open: boolean;
  period: BonusPeriod | null;
  percent: number | null;
  onClose: () => void;
};

function choiceOf(maxConversions: number | null): string {
  if (maxConversions === null) return "usual";
  return maxConversions === 0 ? "unlimited" : "number";
}

/**
 * Board 1C, drawn and greyed. The API refuses every bonus period field on save
 * today (SaveReferralProgrammeDto declares none of the four and the global
 * pipe forbids undeclared keys), and a period has no rate of its own on the
 * server at all, so the whole form waits on the server.
 */
export default function PlanBonusPanel({
  open,
  period,
  percent,
  onClose,
}: Props) {
  const starts = period?.startsAt ?? null;
  const ends = period?.endsAt ?? null;
  const cap = period?.maxCap ?? null;
  return (
    <DetailPanel
      open={open}
      title="Plan a bonus period"
      density="roomy"
      closeLabel="Close bonus period"
      onClose={onClose}
    >
      <p className="text-ggc-body text-ggc-ink-muted m-0">{PLAN_LINE}</p>
      <StateBlock variant="waiting">
        <div className="flex flex-col gap-4">
          <FormField
            label="Starts"
            icon="calendar"
            placeholder="dd/mm/yyyy · hh:mm"
            value={starts ? formatDateTimeLine(starts) : ""}
            disabled
          />
          <FormField
            label="Ends"
            icon="calendar"
            placeholder="dd/mm/yyyy · hh:mm"
            value={ends ? formatDateTimeLine(ends) : ""}
            disabled
          />
          <FormField
            label="Rate (%)"
            placeholder={percent === null ? "" : `The usual ${percent}%`}
            value=""
            disabled
          />
          <FormField
            as="select"
            label="Conversions that count"
            value={choiceOf(period?.maxConversions ?? null)}
            options={CONVERSION_CHOICES}
            disabled
          />
          <FormField
            label="Max cap (THB)"
            value={cap === null ? "" : String(cap)}
            disabled
          />
          <Button disabled>Save bonus period</Button>
        </div>
      </StateBlock>
    </DetailPanel>
  );
}
