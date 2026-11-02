"use client";

import { REFERRAL_STEP_LABELS } from "@/components/referral/referralFunnelLabels";

import { EMPTY_VALUE } from "../format";
import DetailPanel from "../ui/DetailPanel";
import FilterBar from "../ui/FilterBar";
import KeyValueList, { type KeyValueItem } from "../ui/KeyValueList";
import StateBlock from "../ui/StateBlock";
import { DRAWN_STEPS } from "./inviteFunnelModel";

/** The drawn steps, each with no time: the panel shows no data until its read lands. */
const STEP_ROWS: KeyValueItem[] = DRAWN_STEPS.map((step) => ({
  label: REFERRAL_STEP_LABELS[step] ?? step,
  value: EMPTY_VALUE,
  tone: "muted",
}));

/** The drawn search box does nothing: it sits greyed and cannot be focused. */
function noSearch() {}

/**
 * Board 1B, One friend's journey: search one invite code, then read one
 * friend's steps with their times, in the 440px side panel. Its read is
 * BE-19 (#4971: joined friends only, Thailand only), not built yet, so the
 * whole body is drawn greyed with "Waiting on the server": it cannot be used
 * or focused, and it shows no friend and no time. When BE-19 and its type
 * (#4377) land, the 1B card replaces the StateBlock with the read.
 */
export default function JourneyPanel({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  return (
    <DetailPanel
      open={open}
      title="One friend's journey"
      density="roomy"
      onClose={onClose}
      closeLabel="Close one friend's journey"
    >
      <StateBlock variant="waiting">
        <div className="flex flex-col gap-4">
          <FilterBar
            searchLabel="Invite code"
            searchPlaceholder="Search an invite code"
            searchValue=""
            onSearchChange={noSearch}
            height={36}
          />
          <KeyValueList
            title="Steps"
            labelWidth={170}
            parts={[{ items: STEP_ROWS }]}
          />
        </div>
      </StateBlock>
    </DetailPanel>
  );
}
