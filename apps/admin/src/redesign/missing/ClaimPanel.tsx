"use client";

import type { MissingOrderClaim } from "@gogocash/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import {
  failureReasonText,
  partnerOfferLabel,
  tapCountText,
  tapDayWording,
} from "@/components/missing-orders/partnerTrackingText";
import {
  getMissingOrderDetail,
  postMissingOrderNote,
  putMissingOrderSubmit,
} from "@/lib/api/adminModulesApi";
import {
  featureReportedOff,
  useFeatureStatus,
} from "@/lib/api/featureStatusApi";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";

import { formatDateTimeLine, formatMoney } from "../format";
import Button from "../ui/Button";
import DetailPanel, { DetailPanelSection } from "../ui/DetailPanel";
import KeyValueList, { type KeyValueItem } from "../ui/KeyValueList";
import NotesTimeline, { type NoteItem } from "../ui/NotesTimeline";
import Notice from "../ui/Notice";
import ProgressSteps from "../ui/ProgressSteps";
import ProofPhoto, { type Proof } from "../ui/ProofPhoto";
import StatusPill from "../ui/StatusPill";
import TickConfirm from "../ui/TickConfirm";
import {
  STAGE_PILL,
  canFileWithPartner,
  claimProgress,
  claimStage,
  failedTapsText,
  fileTickText,
  memberTag,
  partnerAnswer,
  partnerName,
  proofUrl,
  purchaseDay,
  trackingNote,
} from "./claimView";

/** The react-query root every claim read and write shares with the old page. */
export const CLAIM_QUERY_ROOT = ["admin", "mo"] as const;

type Props = {
  /** The claim open in the panel, or null for a closed panel. */
  claimId: string | null;
  /** The list row for the claim, so the header shows while the detail loads. */
  row: MissingOrderClaim | undefined;
  countrySet: unknown;
  canFetch: boolean;
  /** `brands:manage`: the tick and the note box. Without it the panel reads only. */
  canWrite: boolean;
  /** The signed-in admin's name, for the record line a tick writes. */
  adminName: string | null;
  onClose: () => void;
};

/**
 * The claim side panel (page-patterns.md "The side panel"): Progress,
 * Missing conversion details, the action, Partner's answer, Member, Partner
 * tracking and Admin notes, in that order. The only action is the one-way
 * "I filed this order in <partner>'s Missing Conversion Tool" tick; nothing
 * here approves, rejects or pays.
 */
export default function ClaimPanel({
  claimId,
  row,
  countrySet,
  canFetch,
  canWrite,
  adminName,
  onClose,
}: Props) {
  const detailQ = useQuery({
    queryKey: [...CLAIM_QUERY_ROOT, "detail", claimId, countrySet],
    queryFn: () => getMissingOrderDetail(claimId!),
    enabled: canFetch && Boolean(claimId),
  });
  const claim = detailQ.data ?? row;

  return (
    <DetailPanel
      open={Boolean(claimId)}
      title={
        claim
          ? `${claim.merchantName} · ${formatMoney(claim.orderAmount, claim.currency || "THB")}`
          : "Missing conversion"
      }
      status={
        claim ? <StatusPill status={STAGE_PILL[claimStage(claim)]} /> : null
      }
      filedAt={claim?.submittedDate}
      closeLabel="Close claim"
      recordId={claimId ?? undefined}
      onClose={onClose}
    >
      {detailQ.data ? (
        <ClaimBody
          key={detailQ.data.id}
          claim={detailQ.data}
          canWrite={canWrite}
          adminName={adminName}
        />
      ) : detailQ.isError ? (
        <div className="flex flex-col items-start gap-3">
          <p role="alert" className="text-ggc-body text-ggc-danger m-0">
            {`Could not load this claim. ${getApiErrorMessage(detailQ.error)}`}
          </p>
          <Button variant="secondary" onClick={() => void detailQ.refetch()}>
            Try again
          </Button>
        </div>
      ) : (
        <p role="status" className="text-ggc-body text-ggc-ink-muted m-0">
          Loading claim…
        </p>
      )}
    </DetailPanel>
  );
}

function lowerFirst(text: string) {
  return text.charAt(0).toLowerCase() + text.slice(1);
}

function ClaimBody({
  claim,
  canWrite,
  adminName,
}: {
  claim: MissingOrderClaim;
  canWrite: boolean;
  adminName: string | null;
}) {
  const qc = useQueryClient();
  const featureStatus = useFeatureStatus();
  // A failed submit remounts the tick, so the box comes back unticked.
  const [tickKey, setTickKey] = useState(0);

  const submit = useMutation({
    mutationFn: () => putMissingOrderSubmit(claim.id),
    onSuccess: () => qc.invalidateQueries({ queryKey: CLAIM_QUERY_ROOT }),
    onError: () => setTickKey((key) => key + 1),
  });
  const addNote = useMutation({
    mutationFn: (text: string) => postMissingOrderNote(claim.id, text),
    onSuccess: () =>
      qc.invalidateQueries({
        queryKey: [...CLAIM_QUERY_ROOT, "detail", claim.id],
      }),
  });

  const stage = claimStage(claim);
  const note = trackingNote(claim);
  const tracking = claim.partnerTracking ?? null;
  const answer = partnerAnswer(claim);
  const fileable = canFileWithPartner(claim);
  // A viewer still sees what to file (the member tag), never the tick.
  const canFile = canWrite && fileable;
  const record = claim.partnerSubmittedAt
    ? {
        by: claim.partnerSubmittedByName?.trim() || "an admin",
        at: claim.partnerSubmittedAt,
      }
    : null;

  const photos: Proof[] = claim.evidence.map((ref, index) => ({
    key: `${index}-${ref}`,
    label: `Proof ${index + 1}`,
    src: proofUrl(ref),
    fileName: ref.split("/").pop() || undefined,
    uploadedAt: claim.submittedDate,
    uploadedBy: "the member",
  }));
  const uploadsOff = Boolean(
    featureReportedOff(featureStatus.data, "missing_order_evidence"),
  );

  const details: KeyValueItem[] = [
    { label: "Advertiser", value: claim.merchantName },
    { label: "Partner", value: partnerName(claim) ?? "Not known" },
    {
      label: "Order ID",
      value: claim.orderId,
      mono: true,
      copy: { text: claim.orderId, label: "Copy order ID" },
    },
    { label: "Purchase date", value: purchaseDay(claim) },
    {
      label: "Sale amount",
      value: formatMoney(claim.orderAmount, claim.currency || "THB"),
      copy: { text: String(claim.orderAmount), label: "Copy sale amount" },
    },
    ...(fileable
      ? [
          {
            label: "Member tag (Sub ID 1)",
            value: memberTag(claim),
            mono: true,
            copy: { text: memberTag(claim), label: "Copy member tag" },
          },
        ]
      : []),
    claim.remarks.trim()
      ? { label: "Member's note", value: claim.remarks.trim() }
      : { label: "Member's note", value: "No note", tone: "muted" as const },
    photos.length > 0
      ? {
          label: "Proof of purchase",
          value: <ProofPhoto photos={photos} brand={claim.merchantName} />,
        }
      : {
          label: "Proof of purchase",
          value: uploadsOff
            ? "Members can't attach proof yet, so this claim has none."
            : "No proof attached",
          tone: "muted" as const,
        },
  ];

  const answerItems: KeyValueItem[] = answer
    ? [
        {
          label: answer.conversionIds.length > 1 ? "Conversions" : "Conversion",
          value: answer.conversionIds.join(", ") || "Not known",
          mono: answer.conversionIds.length > 0,
          copy:
            answer.conversionIds.length === 1
              ? { text: answer.conversionIds[0], label: "Copy conversion ID" }
              : undefined,
        },
        ...(answer.status
          ? [{ label: "Partner status", pill: answer.status }]
          : []),
        ...(answer.date
          ? [
              {
                label: answer.dateLabel,
                value: formatDateTimeLine(answer.date),
              },
            ]
          : []),
        ...(answer.cashback
          ? [
              {
                label: "Member's cashback",
                value: answer.cashback.text,
                tone: answer.cashback.tone,
              },
            ]
          : []),
        ...(answer.reason ? [{ label: "Reason", value: answer.reason }] : []),
      ]
    : [];

  const email = claim.email?.trim();
  const phone = claim.phone?.trim();
  // D3 (#3667): the Name line is the username. With none (the API's empty
  // name), the User ID line stands alone, as the list's member cell does.
  const name = typeof claim.userName === "string" ? claim.userName.trim() : "";
  const memberItems: KeyValueItem[] = [
    ...(name ? [{ label: "Name", value: name }] : []),
    {
      label: "User ID",
      value: claim.userId,
      mono: true,
      copy: { text: claim.userId, label: "Copy user ID" },
    },
    email
      ? {
          label: "Email",
          value: email,
          copy: { text: email, label: "Copy email" },
        }
      : { label: "Email", value: "Not provided", tone: "muted" },
    phone
      ? {
          label: "Phone",
          value: phone,
          copy: { text: phone, label: "Copy phone" },
        }
      : { label: "Phone", value: "Not provided", tone: "muted" },
  ];

  const trackingItems: KeyValueItem[] = [];
  if (tracking) {
    const partner = tracking.partner?.trim();
    const fromTap = tracking.partnerFrom === "last_tap" && Boolean(partner);
    trackingItems.push({
      label: "Partner",
      value: !partner
        ? "Not known"
        : tracking.partnerFrom === "customer_pick"
          ? `${partner} · from the member's pick`
          : partner,
      pill: fromTap ? "From the last tap" : undefined,
    });
    const offer = partnerOfferLabel(tracking);
    trackingItems.push({
      label: "Program",
      value: tracking.programme
        ? [tracking.programme, offer].filter(Boolean).join(" · ")
        : "Not known",
    });
    const day = tapDayWording(tracking.lastTapAt, claim.purchaseDate);
    trackingItems.push(
      tracking.lastTapAt
        ? {
            label: `Last ${claim.merchantName} tap`,
            value: [
              formatDateTimeLine(tracking.lastTapAt),
              day ? lowerFirst(day) : null,
            ]
              .filter(Boolean)
              .join(" · "),
          }
        : {
            label: `Last ${claim.merchantName} tap`,
            value: "None found",
            tone: "muted",
          },
    );
    trackingItems.push({
      label: "Taps before purchase",
      value: tapCountText(tracking),
    });
    const failed = failedTapsText(tracking);
    if (failed) {
      const reasons = failureReasonText(tracking.failureCodes);
      trackingItems.push({
        label: "Failed taps",
        value: reasons ? `${failed} · ${reasons}` : failed,
      });
    }
  }

  const notes: NoteItem[] = [...claim.notes]
    .map((entry, index) => ({ entry, index }))
    .sort(
      (a, b) =>
        Date.parse(b.entry.timestamp) - Date.parse(a.entry.timestamp) ||
        b.index - a.index,
    )
    .map(({ entry, index }) => ({
      key: `note-${index}`,
      when: entry.timestamp,
      author: entry.adminName.trim() || "Admin",
      text: entry.note,
    }));
  notes.push({
    key: "filed",
    when: claim.submittedDate,
    author: "GoGoCash",
    text: "Claim filed by the member.",
    system: true,
  });

  return (
    <>
      <DetailPanelSection title="Progress">
        <ProgressSteps steps={claimProgress(claim)} />
      </DetailPanelSection>

      <KeyValueList
        title="Missing conversion details"
        parts={[{ items: details }]}
      />

      {canFile || (stage === "submitted" && record) ? (
        <div className="flex flex-col gap-2">
          <TickConfirm
            key={tickKey}
            mode="records"
            text={fileTickText(claim)}
            admin={adminName ? `${adminName} (you)` : "you"}
            record={record}
            disabled={submit.isPending}
            onRecord={() => submit.mutate()}
          />
          {submit.isError ? (
            <p role="alert" className="text-ggc-body text-ggc-danger m-0">
              {`Not submitted. ${getApiErrorMessage(submit.error)}`}
            </p>
          ) : null}
        </div>
      ) : stage === "new" && note === "none" ? (
        <Notice tone="rule">
          {`No ${claim.merchantName} tracking found before this purchase. The partner will most likely reject it, so there is nothing to send. Reply to the member from the inbox.`}
        </Notice>
      ) : null}

      {answerItems.length > 0 ? (
        <KeyValueList
          title="Partner's answer"
          parts={[{ items: answerItems }]}
        />
      ) : null}

      <KeyValueList title="Member" parts={[{ items: memberItems }]} />

      {trackingItems.length > 0 ? (
        <KeyValueList
          title="Partner tracking"
          parts={[{ items: trackingItems }]}
        />
      ) : null}

      <div className="flex flex-col gap-2">
        <NotesTimeline
          notes={notes}
          onAddNote={canWrite ? (text) => addNote.mutate(text) : undefined}
        />
        {addNote.isError ? (
          <p role="alert" className="text-ggc-body text-ggc-danger m-0">
            {`Note not added. ${getApiErrorMessage(addNote.error)}`}
          </p>
        ) : null}
      </div>
    </>
  );
}
