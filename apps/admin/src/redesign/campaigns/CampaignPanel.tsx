"use client";

import type { NotificationCampaign } from "@gogocash/contracts";
import { useState } from "react";

import { scheduleReviewCopy } from "@/components/notification/campaignComposerModel";

import Button from "../ui/Button";
import ConfirmDialog from "../ui/ConfirmDialog";
import DetailPanel, { DetailPanelSection } from "../ui/DetailPanel";
import IdCopy from "../ui/IdCopy";
import KeyValueList from "../ui/KeyValueList";
import Notice from "../ui/Notice";
import StateBlock from "../ui/StateBlock";
import StatusPill from "../ui/StatusPill";
import {
  approveDialog,
  approvedLine,
  audienceKey,
  audienceWords,
  bangkokLine,
  campaignPill,
  cancelDialog,
  channelWords,
  isWaitingForSecondAdmin,
  isWriterOrLastEditor,
  mayApprove,
  mayCancel,
  mayEdit,
  maySend,
  membersLine,
  readableCopies,
  sendDialog,
  serverWords,
  whenIso,
  whenWords,
  writerWords,
  type ConfirmText,
  type Viewer,
} from "./campaignsModel";
import { useCountRecipients, type CampaignWrites } from "./useCampaignsData";

type Props = {
  campaign: NotificationCampaign | null;
  viewer: Viewer;
  market: string;
  sendingEnabled: boolean;
  /** The list is being read again or a write runs: every write control waits. */
  busy: boolean;
  /** A write runs: the open question shows it is busy. */
  writing: boolean;
  writes: CampaignWrites;
  onClose: () => void;
  onEdit: (id: string) => void;
  onDone: (text: string) => void;
};

type BodyProps = Omit<Props, "campaign" | "onClose"> & {
  campaign: NotificationCampaign;
};

type Ask = "approve" | "send" | "cancel";

const MUTED = "text-ggc-body text-ggc-ink-muted m-0";

/**
 * One campaign in the 440px side panel (board 1C, and every other status):
 * what members read, who gets it and when, the second admin from the API's
 * answer for this campaign (D5), and the writes this admin may make. Each
 * write asks first in the kit ConfirmDialog and shows as done only after
 * the server answers. The panel stays mounted while another row opens, so
 * focus still returns to the row that opened it.
 */
export default function CampaignPanel({ campaign, onClose, ...rest }: Props) {
  return (
    <DetailPanel
      open={campaign !== null}
      title={campaign?.name ?? ""}
      status={campaign ? <StatusPill {...campaignPill(campaign)} /> : undefined}
      meta={
        campaign ? (
          <IdCopy
            id={campaign.id}
            copyLabel={`Copy campaign ID ${campaign.id}`}
          />
        ) : undefined
      }
      density="roomy"
      recordId={campaign?.id}
      closeLabel="Close campaign"
      onClose={onClose}
    >
      {campaign ? (
        <CampaignBody key={campaign.id} campaign={campaign} {...rest} />
      ) : null}
    </DetailPanel>
  );
}

function CampaignBody({
  campaign,
  viewer,
  market,
  sendingEnabled,
  busy,
  writing,
  writes,
  onEdit,
  onDone,
}: BodyProps) {
  const count = useCountRecipients(market);
  const [counted, setCounted] = useState<{ key: string; value: number } | null>(
    null,
  );
  const [countError, setCountError] = useState<string | null>(null);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [askError, setAskError] = useState<string | null>(null);

  // A count belongs to this audience and this saved version; any change hides it.
  const key = `${audienceKey(campaign.audience, market)}|${campaign.updated_at ?? ""}`;
  const fresh = counted !== null && counted.key === key ? counted.value : null;
  const send = maySend(campaign, viewer, sendingEnabled);
  const copies = readableCopies(campaign);
  const iso = whenIso(campaign);

  function countNow() {
    setCountError(null);
    count.mutate(campaign.audience, {
      onSuccess: (answer) => setCounted({ key, value: answer.recipient_count }),
      onError: (error) => setCountError(serverWords(error)),
    });
  }

  function askFirst(next: Ask) {
    setAskError(null);
    setAsk(next);
  }

  function confirm() {
    setAskError(null);
    const refused = (error: unknown) => setAskError(serverWords(error));
    if (ask === "approve") {
      writes.approve.mutate(
        { id: campaign.id, shownVersion: campaign.updated_at },
        { onSuccess: (saved) => onDone(approvedLine(saved)), onError: refused },
      );
    } else if (ask === "send" && fresh !== null) {
      writes.send.mutate(
        { id: campaign.id, count: fresh },
        {
          onSuccess: (saved) =>
            onDone(
              `You started sending ${saved.name} to ${membersLine(fresh)}.`,
            ),
          onError: (error) => {
            refused(error);
            setCounted(null);
          },
        },
      );
    } else if (ask === "cancel") {
      writes.cancel.mutate(campaign.id, {
        onSuccess: (saved) => onDone(`You cancelled ${saved.name}.`),
        onError: refused,
      });
    }
  }

  const dialog: ConfirmText | null =
    ask === "approve"
      ? approveDialog(campaign.name)
      : ask === "send"
        ? sendDialog(campaign.name, fresh ?? 0)
        : ask === "cancel"
          ? cancelDialog(campaign.name, campaign.status)
          : null;

  let secondAdmin;
  if (mayApprove(campaign, viewer)) {
    secondAdmin = (
      <>
        <p className={MUTED}>
          Another admin wrote this campaign. Read what members read, then
          approve it.
        </p>
        <div className="flex flex-wrap gap-2">
          <Button disabled={busy} onClick={() => askFirst("approve")}>
            Approve
          </Button>
        </div>
        <StateBlock variant="waiting">
          <Button variant="secondary">Send back with a note</Button>
        </StateBlock>
      </>
    );
  } else if (isWaitingForSecondAdmin(campaign)) {
    secondAdmin = (
      <p className={MUTED}>
        {isWriterOrLastEditor(campaign, viewer.id)
          ? "You wrote or last edited this campaign, so another admin must approve it."
          : "Waiting for a second admin with approval rights."}
      </p>
    );
  } else if (campaign.approved_by) {
    secondAdmin = (
      <p className={MUTED}>
        {`${campaign.approved_by === viewer.id ? "You" : "Another admin"} approved it on ${bangkokLine(campaign.approved_at)}. Any edit clears the approval.`}
      </p>
    );
  } else if (campaign.approval_required === true) {
    secondAdmin = (
      <p className={MUTED}>It needed a second admin and was not approved.</p>
    );
  } else {
    secondAdmin = (
      <p className={MUTED}>
        This server does not ask a second admin to approve this campaign.
      </p>
    );
  }

  return (
    <>
      {campaign.status === "review_required" ? (
        <Notice tone="rule">{scheduleReviewCopy(campaign)}</Notice>
      ) : null}
      <DetailPanelSection title="What members read">
        {copies.length === 0 ? (
          <p className={MUTED}>No text saved yet.</p>
        ) : (
          <div className="flex flex-col gap-3">
            {copies.map((copy) => (
              <div key={copy.code} className="flex flex-col gap-0.5">
                <span className="text-ggc-caption text-ggc-ink-muted">
                  {copy.language}
                </span>
                <span
                  lang={copy.code}
                  className="text-ggc-body text-ggc-ink font-medium"
                >
                  {copy.title}
                </span>
                <span
                  lang={copy.code}
                  className="text-ggc-body text-ggc-ink-muted"
                >
                  {copy.body}
                </span>
                {copy.button ? (
                  <span
                    lang={copy.code}
                    className="text-ggc-caption text-ggc-ink-muted"
                  >
                    {`Button: ${copy.button}`}
                  </span>
                ) : null}
              </div>
            ))}
          </div>
        )}
      </DetailPanelSection>
      <KeyValueList
        title="Details"
        labelWidth={128}
        parts={[
          {
            items: [
              { label: "Sent by", value: channelWords(campaign.channels) },
              {
                label: "Who gets it",
                value: audienceWords(campaign.audience, market),
              },
              {
                label: "Opens in the app",
                value: campaign.path || "Not set",
                mono: Boolean(campaign.path),
              },
              {
                label: "When",
                value: iso ? bangkokLine(iso) : whenWords(campaign),
              },
              ...(campaign.status === "sent" || campaign.status === "sending"
                ? [
                    {
                      label: "Sent to",
                      value: membersLine(campaign.recipient_count ?? 0),
                    },
                  ]
                : []),
              { label: "Written by", value: writerWords(campaign, viewer.id) },
            ],
          },
        ]}
      />
      <DetailPanelSection title="Second admin">
        {secondAdmin}
      </DetailPanelSection>
      {send === "hidden" ? null : (
        <DetailPanelSection title="Send it">
          <p className={MUTED}>
            {fresh !== null
              ? `${membersLine(fresh)} get it now.`
              : counted !== null
                ? "The campaign changed. Count again."
                : "Count who gets it before you send it."}
          </p>
          {send === "off" ? (
            <p className={MUTED}>
              Sending is switched off on this environment.
            </p>
          ) : null}
          {countError ? (
            <p role="alert" className="text-ggc-body text-ggc-danger m-0">
              {countError}
            </p>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <Button
              variant="secondary"
              disabled={busy || count.isPending}
              onClick={countNow}
            >
              Count who gets it
            </Button>
            <Button
              disabled={busy || send !== "on" || fresh === null}
              onClick={() => askFirst("send")}
            >
              Send now
            </Button>
          </div>
        </DetailPanelSection>
      )}
      {mayEdit(campaign, viewer) || mayCancel(campaign, viewer) ? (
        <div className="flex flex-wrap gap-2">
          {mayEdit(campaign, viewer) ? (
            <Button
              variant="secondary"
              disabled={busy}
              onClick={() => onEdit(campaign.id)}
            >
              Edit
            </Button>
          ) : null}
          {mayCancel(campaign, viewer) ? (
            <Button
              variant="dangerOutline"
              disabled={busy}
              onClick={() => askFirst("cancel")}
            >
              Cancel campaign
            </Button>
          ) : null}
        </div>
      ) : null}
      <ConfirmDialog
        open={dialog !== null}
        title={dialog?.title ?? ""}
        consequence={dialog?.consequence ?? ""}
        confirmLabel={dialog?.confirmLabel ?? ""}
        tone={dialog?.tone}
        check={dialog?.check}
        busy={writing}
        error={askError}
        onConfirm={() => confirm()}
        onCancel={() => setAsk(null)}
      />
    </>
  );
}
