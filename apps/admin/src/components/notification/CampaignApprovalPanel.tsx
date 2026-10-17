"use client";

import type { NotificationCampaign } from "@gogocash/contracts";

import Badge from "@/components/ui/badge/Badge";
import Button from "@/components/ui/button/Button";

import { formatIct } from "./campaignComposerModel";
import {
  HINT_CLASS,
  INSET_CLASS,
  LEGEND_CLASS,
  TEXT_CLASS,
  WARNING_BOX_CLASS,
} from "./campaignComposerStyles";

/**
 * Second-admin approval of a campaign that needs one (promotional, or in-app
 * copy that makes a claim).
 *
 * The API decides: it refuses the author and the last editor (403
 * `SELF_APPROVAL_FORBIDDEN`) and pins the approval to the saved content, so
 * any later edit clears it. The checks here only stop an operator clicking a
 * button the API will refuse, and say why. `adminId` is the signed-in admin's
 * id from the session; when it is unknown the button stays available and the
 * API has the last word. `stale` means the list holds a newer version than the
 * copy in the editor; approval waits until the editor is reloaded.
 */
export default function CampaignApprovalPanel({
  campaign,
  adminId,
  mayApprove,
  dirty,
  stale,
  busy,
  confirming,
  onStart,
  onConfirm,
  onKeep,
}: {
  campaign: NotificationCampaign;
  adminId: string | null;
  mayApprove: boolean;
  dirty: boolean;
  stale: boolean;
  busy: boolean;
  confirming: boolean;
  onStart: () => void;
  onConfirm: () => void;
  onKeep: () => void;
}) {
  const why =
    campaign.category === "promotional"
      ? "This campaign is promotional, so"
      : "This in-app update makes a claim (a number, %, ฿/THB/บาท or “up to”), so";

  if (campaign.approved_by) {
    return (
      <div className={`space-y-1 ${INSET_CLASS}`}>
        <div className="flex flex-wrap items-center gap-2">
          <p className={LEGEND_CLASS}>Second-admin approval</p>
          <Badge size="sm" color="success">
            Approved
          </Badge>
        </div>
        <p className={TEXT_CLASS}>
          {campaign.approved_by === adminId
            ? "You approved"
            : "Another admin approved"}{" "}
          this campaign as saved
          {campaign.approved_at ? ` on ${formatIct(campaign.approved_at)}` : ""}
          . Saving any edit clears the approval.
        </p>
      </div>
    );
  }

  const isAuthor =
    adminId !== null &&
    (adminId === campaign.created_by || adminId === campaign.updated_by);

  return (
    <div className={`space-y-2 ${INSET_CLASS}`}>
      <div className="flex flex-wrap items-center gap-2">
        <p className={LEGEND_CLASS}>Second-admin approval</p>
        <Badge size="sm" color="warning">
          Needs approval
        </Badge>
      </div>
      <p className={TEXT_CLASS}>
        {why} an admin other than its author and last editor must approve it
        before it is sent.
      </p>
      {!mayApprove ? (
        <p className={HINT_CLASS}>
          Ask an admin with approval rights to review and approve it.
        </p>
      ) : confirming && !stale ? (
        <div
          aria-label={`Confirm approving ${campaign.name}`}
          className={`space-y-2 ${WARNING_BOX_CLASS}`}
          role="alertdialog"
        >
          <p>
            Approve &quot;{campaign.name}&quot; as it is saved now? You are
            signing off its copy in every language, the claims checklist, its
            channels, audience, button and end date.
          </p>
          <div className="flex gap-3">
            <Button size="sm" disabled={busy} onClick={onConfirm}>
              Yes, approve
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={onKeep}
            >
              Not yet
            </Button>
          </div>
        </div>
      ) : (
        <>
          <Button
            size="sm"
            variant="outline"
            disabled={busy || dirty || stale || isAuthor}
            onClick={onStart}
          >
            Approve campaign
          </Button>
          {isAuthor ? (
            <p className={HINT_CLASS}>
              You wrote or last edited this campaign, so another admin must
              approve it.
            </p>
          ) : stale ? (
            <p className={HINT_CLASS}>
              Reload the latest version first: an approval covers the copy you
              reviewed, and a newer one has been saved.
            </p>
          ) : dirty ? (
            <p className={HINT_CLASS}>
              Save or discard the visible edits first: an approval covers the
              saved campaign.
            </p>
          ) : null}
        </>
      )}
    </div>
  );
}
