"use client";

import type { NotificationCampaign } from "@gogocash/contracts";
import { useEffect, useId, useRef, useState } from "react";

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
  inAppHoldsSend,
  isWriteRefused,
  isWaitingForSecondAdmin,
  isWriterOrLastEditor,
  mayApprove,
  mayCancel,
  mayEdit,
  maySend,
  membersLine,
  promoHoldsSend,
  readableCopies,
  writeRefusalWords,
  sendDialog,
  serverWords,
  unconfirmedLine,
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
  /** `inbox_enabled` from the campaign list: while false, an In-app campaign cannot be sent (#5265). */
  inboxEnabled: boolean;
  /** `promo_updates_enabled` from the campaign list: while false, a promotional campaign cannot be sent (#5265). */
  promoUpdatesEnabled: boolean;
  /** The list is being read again or a write runs: every write control and the open question wait. */
  busy: boolean;
  writes: CampaignWrites;
  onClose: () => void;
  onEdit: (id: string) => void;
  onDone: (text: string) => void;
};

type BodyProps = Omit<Props, "campaign" | "onClose"> & {
  campaign: NotificationCampaign;
};

/** The open question. A send carries the count the admin confirmed, never a live one. */
type Ask =
  { kind: "approve" } | { kind: "send"; count: number } | { kind: "cancel" };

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

/**
 * The body is keyed by the campaign's id, so `shown` keeps the version the
 * panel opened with while the list is read again under it. What members
 * read, the details, Approve and Send act on `shown` only; a newer save is
 * offered with "Show it" and is never approved or sent unseen. Approve and
 * Send carry `shown.updated_at`, so the server also refuses (409
 * `CAMPAIGN_CHANGED`) a save this page has not read yet (#5265).
 */
function CampaignBody({
  campaign,
  viewer,
  market,
  sendingEnabled,
  inboxEnabled,
  promoUpdatesEnabled,
  busy,
  writes,
  onEdit,
  onDone,
}: BodyProps) {
  const count = useCountRecipients(market);
  const reasonId = useId();
  const [shown, setShown] = useState<NotificationCampaign>(campaign);
  const [counted, setCounted] = useState<{ key: string; value: number } | null>(
    null,
  );
  const [countError, setCountError] = useState<string | null>(null);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [panelError, setPanelError] = useState<string | null>(null);
  const errorRef = useRef<HTMLParagraphElement>(null);
  const showItRef = useRef<HTMLButtonElement>(null);

  const newer = shown.updated_at !== campaign.updated_at;
  // A count belongs to this audience and this saved version; any change hides it.
  const key = `${audienceKey(shown.audience, market)}|${shown.updated_at ?? ""}`;
  const fresh = counted !== null && counted.key === key ? counted.value : null;
  // Approve signs exactly the version on screen: never while a newer save
  // waits, and never without a version to pin (fail closed).
  const approvable =
    !newer && Boolean(shown.updated_at) && mayApprove(shown, viewer);
  // Send carries the version on screen too (#5265), so a row the server sent
  // with no save time cannot be sent here either (fail closed).
  const send = newer ? "hidden" : maySend(shown, viewer, sendingEnabled);
  // The API refuses an In-app send while In-app is off, so Send now waits
  // for the list to say it is on, before the first press too (#5265).
  const inAppOff = inAppHoldsSend(shown, inboxEnabled);
  // The same for a promotional campaign while Promotional is locked (#5265).
  const promoLocked = promoHoldsSend(shown, promoUpdatesEnabled);
  // Each reason Send now is off for, as its description (the reason is read
  // out with the control, not only seen beside it).
  const reasons = [
    send === "off" ? `${reasonId}-off` : null,
    shown.updated_at ? null : `${reasonId}-version`,
    inAppOff ? `${reasonId}-in-app` : null,
    promoLocked ? `${reasonId}-promo` : null,
  ].filter((id): id is string => id !== null);
  const copies = readableCopies(shown);
  const iso = whenIso(shown);
  // A question stays open only for the version on screen, and a send
  // question only while the count it carries is still the fresh one. A
  // cancel carries no version: it stops the latest save, so it always asks.
  const question =
    ask !== null &&
    (ask.kind === "cancel" ||
      (!newer && (ask.kind !== "send" || ask.count === fresh)))
      ? ask
      : null;
  // A newer save closed the open question.
  const shut = ask !== null && question === null;

  // A refusal or a newer save closes the question while its button is off or
  // gone, so focus goes to the server's words or to Show it, never the body.
  useEffect(() => {
    if (panelError) errorRef.current?.focus();
  }, [panelError]);
  useEffect(() => {
    if (shut) showItRef.current?.focus();
  }, [shut]);

  function countNow() {
    setCountError(null);
    count.mutate(shown.audience, {
      onSuccess: (answer) => setCounted({ key, value: answer.recipient_count }),
      onError: (error) => setCountError(serverWords(error)),
    });
  }

  function askFirst(next: Ask) {
    setPanelError(null);
    setAsk(next);
  }

  function showNewer() {
    // Show it leaves with the newer save, so focus moves to the panel, which
    // the campaign's title names, as when the panel opens (page checklist
    // rule 8), never to the page body.
    showItRef.current?.closest<HTMLElement>('[role="dialog"]')?.focus();
    setAsk(null);
    setPanelError(null);
    setShown(campaign);
  }

  function confirm() {
    if (question === null) return;
    setPanelError(null);
    const kind = question.kind;
    const name = kind === "cancel" ? campaign.name : shown.name;
    // Every failure closes the question. A refusal (a 4xx) wrote nothing, so
    // the server's words stay in the panel (an older API's refusal of the
    // send's version in plain words); with no clear answer the write may have
    // landed, so the panel says so (page checklist rule 9).
    const failed = (error: unknown) => {
      setAsk(null);
      setPanelError(
        isWriteRefused(error)
          ? writeRefusalWords(kind, error)
          : unconfirmedLine(kind, name),
      );
    };
    if (question.kind === "approve") {
      writes.approve.mutate(
        { id: shown.id, shownVersion: shown.updated_at },
        { onSuccess: (saved) => onDone(approvedLine(saved)), onError: failed },
      );
    } else if (question.kind === "send") {
      const confirmed = question.count;
      writes.send.mutate(
        { id: shown.id, count: confirmed, shownVersion: shown.updated_at },
        {
          onSuccess: (saved) =>
            onDone(
              `You started sending ${saved.name} to ${membersLine(confirmed)}.`,
            ),
          onError: (error) => {
            failed(error);
            setCounted(null);
          },
        },
      );
    } else {
      writes.cancel.mutate(campaign.id, {
        onSuccess: (saved) => onDone(`You cancelled ${saved.name}.`),
        onError: failed,
      });
    }
  }

  const dialog: ConfirmText | null =
    question === null
      ? null
      : question.kind === "approve"
        ? approveDialog(shown.name)
        : question.kind === "send"
          ? sendDialog(shown.name, question.count)
          : cancelDialog(campaign.name, campaign.status);

  let secondAdmin;
  if (approvable) {
    secondAdmin = (
      <>
        <p className={MUTED}>
          Another admin wrote this campaign. Read what members read, then
          approve it.
        </p>
        <div className="flex flex-wrap gap-2">
          <Button disabled={busy} onClick={() => askFirst({ kind: "approve" })}>
            Approve
          </Button>
        </div>
        <StateBlock variant="waiting">
          <Button variant="secondary">Send back with a note</Button>
        </StateBlock>
      </>
    );
  } else if (mayApprove(shown, viewer)) {
    // An approver who may not press Approve yet: a newer save, or no version to pin.
    secondAdmin = (
      <p className={MUTED}>
        {newer
          ? "Show the newer version first: an approval covers the version on screen."
          : "The server sent no save time for this campaign, so it cannot be approved here."}
      </p>
    );
  } else if (isWaitingForSecondAdmin(shown)) {
    secondAdmin = (
      <p className={MUTED}>
        {isWriterOrLastEditor(shown, viewer.id)
          ? "You wrote or last edited this campaign, so another admin must approve it."
          : "Waiting for a second admin with approval rights."}
      </p>
    );
  } else if (shown.approved_by) {
    secondAdmin = (
      <p className={MUTED}>
        {`${shown.approved_by === viewer.id ? "You" : "Another admin"} approved it on ${bangkokLine(shown.approved_at)}. Any edit clears the approval.`}
      </p>
    );
  } else if (shown.approval_required === true) {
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
      {newer ? (
        <div className="flex flex-col gap-2">
          <Notice tone="rule">A newer version was saved.</Notice>
          <div className="flex flex-wrap gap-2">
            <Button ref={showItRef} variant="secondary" onClick={showNewer}>
              Show it
            </Button>
          </div>
        </div>
      ) : null}
      {panelError ? (
        <p
          ref={errorRef}
          role="alert"
          tabIndex={-1}
          className="text-ggc-body text-ggc-danger m-0"
        >
          {panelError}
        </p>
      ) : null}
      {shown.status === "review_required" ? (
        <Notice tone="rule">{scheduleReviewCopy(shown)}</Notice>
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
              { label: "Sent by", value: channelWords(shown.channels) },
              {
                label: "Who gets it",
                value: audienceWords(shown.audience, market),
              },
              {
                label: "Opens in the app",
                value: shown.path || "Not set",
                mono: Boolean(shown.path),
              },
              {
                label: "When",
                value: iso ? bangkokLine(iso) : whenWords(shown),
              },
              ...(shown.status === "sent" || shown.status === "sending"
                ? [
                    {
                      label: "Sent to",
                      value: membersLine(shown.recipient_count ?? 0),
                    },
                  ]
                : []),
              { label: "Written by", value: writerWords(shown, viewer.id) },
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
            <p id={`${reasonId}-off`} className={MUTED}>
              Sending is switched off on this environment.
            </p>
          ) : null}
          {shown.updated_at ? null : (
            <p id={`${reasonId}-version`} className={MUTED}>
              The server sent no save time for this campaign, so it cannot be
              sent yet. Save it to give it one; a second admin then approves it
              again.
            </p>
          )}
          {inAppOff ? (
            <p id={`${reasonId}-in-app`} className={MUTED}>
              In-app is switched off on this environment, so this campaign
              cannot be sent until it is on.
            </p>
          ) : null}
          {promoLocked ? (
            <p id={`${reasonId}-promo`} className={MUTED}>
              Promotional updates are locked until the legal review is complete,
              so this campaign cannot be sent until they are unlocked.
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
              disabled={
                busy ||
                count.isPending ||
                send !== "on" ||
                fresh === null ||
                !shown.updated_at ||
                inAppOff ||
                promoLocked
              }
              aria-describedby={
                reasons.length > 0 ? reasons.join(" ") : undefined
              }
              onClick={() => {
                if (fresh !== null) askFirst({ kind: "send", count: fresh });
              }}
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
              onClick={() => askFirst({ kind: "cancel" })}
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
        busy={busy}
        onConfirm={() => confirm()}
        onCancel={() => setAsk(null)}
      />
    </>
  );
}
