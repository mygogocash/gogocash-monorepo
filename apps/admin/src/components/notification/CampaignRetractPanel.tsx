"use client";

import {
  CAMPAIGN_RETRACT_REASON_MAX,
  type NotificationCampaign,
} from "@gogocash/contracts";

import Button from "@/components/ui/button/Button";

import { formatIct } from "./campaignComposerModel";
import {
  HINT_CLASS,
  INPUT_CLASS,
  INSET_CLASS,
  LEGEND_CLASS,
  TEXT_CLASS,
  WARNING_BOX_CLASS,
} from "./campaignComposerStyles";

/**
 * Retract a sent in-app update: it disappears from every member's
 * Activity › Messages feed at once. Push and email already delivered cannot be
 * recalled, and the dialog says so. The reason is required, staff-only, and
 * the API audits only its length.
 */
export default function CampaignRetractPanel({
  campaign,
  mayManage,
  busy,
  confirming,
  reason,
  onReasonChange,
  onStart,
  onConfirm,
  onKeep,
}: {
  campaign: NotificationCampaign;
  mayManage: boolean;
  busy: boolean;
  confirming: boolean;
  reason: string;
  onReasonChange: (value: string) => void;
  onStart: () => void;
  onConfirm: () => void;
  onKeep: () => void;
}) {
  if (campaign.retracted_at) {
    return (
      <div className={`space-y-1 ${INSET_CLASS}`}>
        <p className={LEGEND_CLASS}>
          Retracted from members&apos; feeds on{" "}
          {formatIct(campaign.retracted_at)}
        </p>
        {campaign.retract_reason ? (
          <p className={TEXT_CLASS}>Reason: {campaign.retract_reason}</p>
        ) : null}
      </div>
    );
  }
  if (!mayManage) return null;

  if (!confirming) {
    return (
      <div className="space-y-2">
        <p className={HINT_CLASS}>
          Members see this update under Activity › Messages. Retracting hides it
          from every feed at once; push and email already delivered stay
          delivered.
        </p>
        <Button size="sm" variant="outline" disabled={busy} onClick={onStart}>
          Retract from members&apos; feeds…
        </Button>
      </div>
    );
  }

  const trimmed = reason.trim();
  return (
    <div
      aria-label={`Confirm retracting ${campaign.name}`}
      className={`space-y-2 ${WARNING_BOX_CLASS}`}
      role="alertdialog"
    >
      <p>
        Retract &quot;{campaign.name}&quot;? It disappears from every
        member&apos;s Activity › Messages feed at once. Push notifications and
        emails already delivered cannot be recalled.
      </p>
      <label className="block space-y-1">
        <span>Reason (staff only, required)</span>
        <textarea
          aria-label="Retract reason"
          className={INPUT_CLASS}
          rows={2}
          value={reason}
          maxLength={CAMPAIGN_RETRACT_REASON_MAX}
          disabled={busy}
          onChange={(event) => onReasonChange(event.target.value)}
        />
      </label>
      <p>
        {trimmed.length}/{CAMPAIGN_RETRACT_REASON_MAX} characters
      </p>
      <div className="flex gap-3">
        <Button size="sm" disabled={busy || !trimmed} onClick={onConfirm}>
          Yes, retract update
        </Button>
        <Button size="sm" variant="outline" disabled={busy} onClick={onKeep}>
          Keep it visible
        </Button>
      </div>
    </div>
  );
}
