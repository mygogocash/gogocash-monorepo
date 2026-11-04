"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { useSystemFeePercent } from "@/hooks/useSystemFeePercent";
import { usePermissions } from "@/hooks/usePermissions";
import { FEE_STRUCTURE_LOADING } from "@/lib/commissionFee";
import { meetsApiRoleFloor } from "@/lib/rbac/roles";
import { fetcher } from "@/lib/axios/client";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import type { Offer } from "@/types/api";

import { formatDateTimeParts } from "../format";
import PageHeader from "../PageHeader";
import ReviewSection from "../brands/programPage/ReviewSection";
import { ButtonLink } from "../ui/Button";
import KeyValueList, { type KeyValueItem } from "../ui/KeyValueList";
import Notice from "../ui/Notice";
import StateBlock from "../ui/StateBlock";
import StatusPill from "../ui/StatusPill";
import Toast, { type ToastMessage } from "../ui/Toast";

/** The waiting list on the Brands page (#2263). */
const WAITING_LIST_HREF = "/brands?status=pending_review";

const PARTNER_WORDS: Record<NonNullable<Offer["source"]>, string> = {
  involve: "Involve Asia",
  accesstrade: "Accesstrade",
  optimise: "Optimise",
  impact: "Impact",
  manual: "Added by hand",
};

function partnerName(offer: Offer): string {
  return (
    offer.partner_display_name?.trim() ||
    (offer.source ? PARTNER_WORDS[offer.source] : "") ||
    "The partner"
  );
}

/** The partner's rate as it sent it: "2.80%", or nothing when it sent none. */
function partnerRate(offer: Offer): string | null {
  for (const entry of offer.commissions ?? []) {
    if (typeof entry === "string" && entry.trim()) return entry.trim();
    if (entry && typeof entry === "object") {
      const value =
        entry.Commission ?? entry.commission ?? Object.values(entry)[0];
      if (typeof value === "string" && value.trim()) return value.trim();
    }
  }
  return null;
}

function notFound(error: unknown): boolean {
  return (error as { status?: unknown } | null)?.status === 404;
}

/**
 * A programme waiting for review (#3513, board 2C), on the bell's link
 * `/brands/pending/[id]`, behind the `create-brand` piece. It reads
 * GET /offer/admin/:id, so a programme past the first 200 waiting rows still
 * opens. Founder, 4 Nov 2026 (decision 2, A): drawn as the board shows it, with
 * Approve and Reject kept under it, exactly as the program page's
 * ReviewSection, because automatic go-live ships off and a person still
 * decides every programme not from Involve.
 */
export default function PendingReviewPage({ offerId }: { offerId: string }) {
  const queryClient = useQueryClient();
  const { apiRole, can } = usePermissions();
  const fee = useSystemFeePercent();
  const [toast, setToast] = useState<ToastMessage | null>(null);

  const offerQuery = useQuery<Offer>({
    queryKey: ["getOffersDetailData", offerId],
    queryFn: () => fetcher(`/offer/admin/${offerId}`),
    enabled: Boolean(offerId),
    retry: false,
  });

  const canReview = meetsApiRoleFloor(apiRole, "approver", () =>
    can("brands:manage"),
  );

  if (offerQuery.isPending) {
    return (
      <div className="flex flex-col gap-5">
        <PageHeader title="Waiting for review" icon="store" />
        <StateBlock
          variant="loading"
          shape="lines"
          label="Loading the waiting programme"
        />
      </div>
    );
  }

  if (offerQuery.isError || !offerQuery.data) {
    // A 404, or an empty answer, is the queue's "no longer here"; any other
    // failure is "Could not load" with the server's words and Try again.
    if (!offerQuery.isError || notFound(offerQuery.error)) {
      return (
        <div className="flex flex-col gap-5">
          <PageHeader title="Waiting for review" icon="store" />
          <StateBlock
            variant="empty"
            title="This pending submission is no longer in the queue, or the link is invalid."
            action={
              <ButtonLink href="/brands" variant="secondary">
                Back to Brands
              </ButtonLink>
            }
          />
        </div>
      );
    }
    return (
      <div className="flex flex-col gap-5">
        <PageHeader title="Waiting for review" icon="store" />
        <StateBlock
          variant="error"
          what="this programme"
          reason={getApiErrorMessage(offerQuery.error)}
          onRetry={() => void offerQuery.refetch()}
        />
      </div>
    );
  }

  const offer = offerQuery.data;
  const name = offer.offer_name?.trim() || `Offer ${offer.offer_id}`;
  const partner = partnerName(offer);
  const applied = formatDateTimeParts(offer.datetime_created).date;
  const rate = partnerRate(offer);
  const waiting = offer.status === "pending_review";

  const fromPartner: KeyValueItem[] = [
    { label: "Program", value: name },
    { label: "Partner", value: partner },
    {
      label: "Campaign ID",
      value: String(offer.offer_id),
      mono: true,
      copy: { text: String(offer.offer_id), label: "Copy campaign ID" },
    },
    { label: "Category", value: offer.categories || "Not given" },
    { label: "Country", value: offer.countries || "Not given" },
    // commission_tracking, as on the classic pages (#5522).
    {
      label: "Tracking model",
      value: offer.commission_tracking?.trim() || "Not given",
    },
    { label: "Partner rate", value: rate ?? "Not given" },
    {
      label: "Approval days",
      value:
        offer.confirm_days != null ? `${offer.confirm_days} days` : "Not given",
    },
    {
      label: "Tracking link",
      value: offer.tracking_link || "Not given",
      mono: Boolean(offer.tracking_link),
      ...(offer.tracking_link
        ? { copy: { text: offer.tracking_link, label: "Copy tracking link" } }
        : {}),
    },
  ];

  const whenLive: KeyValueItem[] = [
    {
      label: "Members' rate",
      // #5538: no fee named while Fee Structure loads, nor the 30% fallback
      // as if configured after it failed. This page works no rate itself:
      // Approve works the member rate with the server's own Fee Structure.
      value: fee.isPending
        ? `The partner rate after GoGoCash's fee. ${FEE_STRUCTURE_LOADING}`
        : fee.isFallback
          ? "The partner rate after GoGoCash's fee. The fee could not be read here; the configured fee applies."
          : `The partner rate after GoGoCash's ${fee.feePercent}% fee`,
    },
    { label: "Main link", value: "Auto-pick decides" },
    {
      label: "Your action",
      value: canReview
        ? "Approve once the partner allows cashback, or Reject"
        : "None",
    },
  ];

  const done = (message: string) => {
    setToast({ title: message, text: name });
    void queryClient.invalidateQueries({
      queryKey: ["getOffersDetailData", offerId],
    });
    void queryClient.invalidateQueries({ queryKey: ["offers", "list"] });
    void queryClient.invalidateQueries({ queryKey: ["brand-pages"] });
    void queryClient.invalidateQueries({ queryKey: ["admin-notifications"] });
  };

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={name}
        icon="store"
        pills={
          waiting ? (
            <StatusPill status="Waiting for review" />
          ) : (
            <StatusPill label="No longer waiting" tone="neutral" />
          )
        }
        subtitle={`Applied ${applied} · tracked by ${partner}'s API`}
        actions={
          <ButtonLink href={WAITING_LIST_HREF} variant="secondary">
            Back to the waiting list
          </ButtonLink>
        }
      />

      {waiting ? (
        <>
          <Notice tone="rule">
            Waiting for {partner} to approve GoGoCash and allow cashback. Then
            an approver approves it here, and it goes Live.
          </Notice>
          <div className="flex max-w-[760px] flex-col gap-6">
            <KeyValueList
              title="From the partner"
              parts={[{ items: fromPartner }]}
            />
            <KeyValueList
              title="When it goes Live"
              parts={[{ items: whenLive }]}
            />
            <ReviewSection offer={offer} canReview={canReview} onDone={done} />
          </div>
        </>
      ) : (
        <div className="flex max-w-[760px] flex-col gap-4">
          <Notice tone="confirmation">
            This programme is no longer waiting for review.
          </Notice>
          <span>
            <ButtonLink href={`/brands/${offer._id}`} variant="secondary">
              Open the programme
            </ButtonLink>
          </span>
          <KeyValueList
            title="From the partner"
            parts={[{ items: fromPartner }]}
          />
        </div>
      )}
      <Toast message={toast} onClose={() => setToast(null)} />
    </div>
  );
}
