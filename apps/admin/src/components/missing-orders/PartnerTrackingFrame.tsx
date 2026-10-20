"use client";

import toast from "react-hot-toast";

import type {
  MissingOrderClaim,
  MissingOrderPartnerTracking,
} from "@gogocash/contracts";

import SecondaryButton from "@/components/ui/button/SecondaryButton";
import CopyButton from "@/components/ui/CopyButton";
import StatusTag from "@/components/ui/StatusTag";
import { formatMoney } from "@/lib/currencyFormat";
import { formatDate, formatDateTime } from "@/lib/dateFormat";

import {
  failedTapCountText,
  failedTapText,
  failureReasonText,
  partnerOfferLabel,
  sendPackFields,
  sendPackText,
  submittedLine,
  tapCountText,
  tapDayWording,
} from "./partnerTrackingText";

const FRAME_CLASS =
  "text-head-sm rounded-2xl border border-gray-200 bg-white p-5 text-gray-800 dark:border-gray-800 dark:bg-white/[0.03] dark:text-gray-300";
const TERM_CLASS = "text-head-sm-desc text-gray-600 dark:text-gray-400";
const CAPTION_CLASS = "text-head-sm-desc text-gray-600 dark:text-gray-400";
const GRID_CLASS = "grid grid-cols-2 gap-x-4 gap-y-3";

function privateEvidenceUrl(ref: string): string {
  return `/api/backend/admin/stored-media/stream?ref=${encodeURIComponent(ref)}`;
}

function copyAll(text: string) {
  navigator.clipboard.writeText(text).then(
    () => toast.success("Copied all fields", { duration: 1500 }),
    () => toast.error("Clipboard access denied", { duration: 1500 }),
  );
}

function TrackingFacts({
  claim,
  tracking,
}: {
  claim: MissingOrderClaim;
  tracking: MissingOrderPartnerTracking;
}) {
  const shop = claim.merchantName;
  const offerLabel = partnerOfferLabel(tracking);
  const dayWording = tapDayWording(tracking.lastTapAt, claim.purchaseDate);
  const failedText = failedTapText(tracking);
  const failedReasons = failureReasonText(tracking.failureCodes);
  return (
    <dl className={`mt-3 ${GRID_CLASS}`}>
      <div>
        <dt className={TERM_CLASS}>Partner</dt>
        <dd className="mt-0.5 font-medium text-gray-900 dark:text-white">
          {tracking.partner ?? "—"}
        </dd>
        {tracking.partnerFrom === "customer_pick" ? (
          <dd className={CAPTION_CLASS}>From the customer&apos;s pick</dd>
        ) : null}
      </div>
      <div>
        <dt className={TERM_CLASS}>Programme</dt>
        <dd className="mt-0.5 font-medium text-gray-900 dark:text-white">
          {tracking.programme ?? "—"}
        </dd>
        {offerLabel ? (
          <dd className={`font-mono ${CAPTION_CLASS}`}>{offerLabel}</dd>
        ) : null}
      </div>
      <div>
        <dt className={TERM_CLASS}>Last {shop} tap</dt>
        {tracking.lastTapAt ? (
          <dd className="mt-0.5 text-gray-800 dark:text-gray-300">
            {formatDateTime(tracking.lastTapAt, { seconds: false })}
          </dd>
        ) : (
          <dd className="mt-0.5 text-red-600 dark:text-red-300">None found</dd>
        )}
        {dayWording ? <dd className={CAPTION_CLASS}>{dayWording}</dd> : null}
      </div>
      <div>
        <dt className={TERM_CLASS}>{shop} taps before purchase</dt>
        <dd className="mt-0.5 text-gray-800 dark:text-gray-300">
          {tapCountText(tracking)}
        </dd>
      </div>
      {failedText !== null ? (
        <div>
          <dt className={TERM_CLASS}>Failed {shop} taps</dt>
          <dd
            className={`mt-0.5 ${
              (tracking.failedTapCount ?? 0) > 0
                ? "text-red-600 dark:text-red-300"
                : "text-gray-800 dark:text-gray-300"
            }`}
          >
            {failedText}
          </dd>
          {tracking.failedTapCountCapped ? (
            <dd className={CAPTION_CLASS}>
              At least this many: some older failed taps may not be counted
            </dd>
          ) : null}
          {failedReasons ? (
            <dd className={CAPTION_CLASS}>{failedReasons}</dd>
          ) : null}
        </div>
      ) : null}
    </dl>
  );
}

function NoTrackingNotice({ shop }: { shop: string }) {
  return (
    <div className="text-head-sm-desc mt-4 rounded-lg border border-red-200 bg-red-50 p-3 text-red-800 dark:border-red-900/60 dark:bg-red-900/20 dark:text-red-300">
      <p className="font-semibold">
        No {shop} tracking found in the programme&apos;s tracking window before
        this purchase.
      </p>
      <p className="mt-1">
        The partner will most likely reject this claim, so there is nothing to
        send.
      </p>
    </div>
  );
}

/**
 * #3096 — the customer DID tap Shop Now, but no tracking link was made, so the
 * partner has no click to match. Replaces the "no tracking found" notice,
 * which reads as a customer who never shopped through GoGoCash.
 */
function FailedTapNotice({
  shop,
  tracking,
}: {
  shop: string;
  tracking: MissingOrderPartnerTracking;
}) {
  const reasons = failureReasonText(tracking.failureCodes);
  return (
    <div className="text-head-sm-desc mt-4 rounded-lg border border-red-200 bg-red-50 p-3 text-red-800 dark:border-red-900/60 dark:bg-red-900/20 dark:text-red-300">
      <p className="font-semibold">
        The customer tapped Shop Now but the link failed.
      </p>
      <p className="mt-1">
        {failedTapCountText(tracking, shop)} in the programme&apos;s tracking
        window before this purchase
        {reasons ? ` (${reasons})` : ""}. No tracking link was made, so the
        partner has no click to match this purchase to.
      </p>
    </div>
  );
}

function SendPack({
  claim,
  tracking,
}: {
  claim: MissingOrderClaim;
  tracking: MissingOrderPartnerTracking;
}) {
  return (
    <div className="mt-4 rounded-lg border border-gray-200 bg-gray-50 p-3 dark:border-gray-800 dark:bg-white/[0.02]">
      <div className="flex items-center justify-between gap-3">
        <span className="text-head-sm-desc font-semibold text-gray-800 dark:text-gray-300">
          For {tracking.partner} · Missing Conversion Tool
        </span>
        <SecondaryButton onClick={() => copyAll(sendPackText(claim, tracking))}>
          Copy all
        </SecondaryButton>
      </div>
      <dl className={`mt-3 ${GRID_CLASS}`}>
        {sendPackFields(claim, tracking).map((field) => (
          <div key={field.label}>
            <dt className={TERM_CLASS}>{field.label}</dt>
            <dd
              className={`mt-0.5 flex items-center text-gray-900 dark:text-white ${
                field.label === "Advertiser"
                  ? "font-medium"
                  : field.label === "Order ID"
                    ? "font-mono"
                    : field.label === "Sale amount"
                      ? "tabular-nums"
                      : ""
              }`}
            >
              <span>{field.value}</span>
              <CopyButton
                value={field.copyValue}
                title={`Copy ${field.label.toLowerCase()}`}
              />
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

function OrderDetails({ claim }: { claim: MissingOrderClaim }) {
  return (
    <dl className={`mt-4 ${GRID_CLASS}`}>
      <div>
        <dt className={TERM_CLASS}>Order ID</dt>
        <dd className="mt-0.5 flex items-center font-mono text-gray-900 dark:text-white">
          <span>{claim.orderId}</span>
          <CopyButton value={claim.orderId} title="Copy order ID" />
        </dd>
      </div>
      <div>
        <dt className={TERM_CLASS}>Purchase date</dt>
        <dd className="mt-0.5 text-gray-900 dark:text-white">
          {formatDate(claim.purchaseDate)}
        </dd>
      </div>
      <div>
        <dt className={TERM_CLASS}>Amount</dt>
        <dd className="mt-0.5 text-gray-900 tabular-nums dark:text-white">
          {formatMoney(claim.orderAmount)}
        </dd>
      </div>
    </dl>
  );
}

/**
 * Which partner and programme tracked the customer's last tap before the
 * purchase, the fields that partner's missing-conversion tool asks for, the
 * customer's own proof and note, and — once sent — who submitted it.
 */
export default function PartnerTrackingFrame({
  claim,
  onUndo,
  undoPending,
  evidenceUploadsOff = false,
}: {
  claim: MissingOrderClaim;
  onUndo: () => void;
  undoPending: boolean;
  /**
   * The API reported customer proof uploads switched off. An empty proof list
   * then means the customer could not attach any, not that they chose not to.
   */
  evidenceUploadsOff?: boolean;
}) {
  const tracking = claim.partnerTracking ?? null;
  const shop = claim.merchantName;
  const found = tracking?.found === true;
  // With no tap, the programme the customer picked still names the partner,
  // so admin has everything the partner's claim tool asks for.
  const canSend = Boolean(tracking?.partner && tracking.programme);
  // #3096 — no link was made, but the customer did try: say so.
  const linkFailed = !found && (tracking?.failedTapCount ?? 0) > 0;
  return (
    <section aria-labelledby="partner-tracking-heading" className={FRAME_CLASS}>
      <div className="flex items-center justify-between gap-3">
        <h3
          id="partner-tracking-heading"
          className="text-head-sm font-semibold text-gray-900 dark:text-white"
        >
          Partner tracking
        </h3>
        {tracking && !found ? (
          <StatusTag className="bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-300">
            no tracking found
          </StatusTag>
        ) : null}
      </div>

      {tracking ? <TrackingFacts claim={claim} tracking={tracking} /> : null}
      {tracking && linkFailed ? (
        <FailedTapNotice shop={shop} tracking={tracking} />
      ) : null}
      {tracking && !canSend && !linkFailed ? (
        <NoTrackingNotice shop={shop} />
      ) : null}
      {tracking && canSend ? (
        <SendPack claim={claim} tracking={tracking} />
      ) : (
        <OrderDetails claim={claim} />
      )}

      <dl className="mt-4 flex flex-col gap-3">
        <div>
          <dt className={TERM_CLASS}>Proof of purchase</dt>
          <dd className="mt-1">
            {claim.evidence.length > 0 ? (
              <div className="flex flex-wrap gap-2">
                {claim.evidence.map((src, i) => (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    key={i}
                    src={privateEvidenceUrl(src)}
                    alt=""
                    className="h-24 rounded border border-gray-200 dark:border-gray-800"
                  />
                ))}
              </div>
            ) : (
              <span className="text-gray-600 dark:text-gray-400">
                {evidenceUploadsOff
                  ? "Customers can't attach proof yet, so this claim has none. Judge it on the order details and partner tracking."
                  : "No proof attached."}
              </span>
            )}
          </dd>
        </div>
        <div>
          <dt className={TERM_CLASS}>Note from customer</dt>
          <dd className="mt-0.5">
            {claim.remarks?.trim() ? claim.remarks : "—"}
          </dd>
        </div>
      </dl>

      {claim.status === "under_review" ? (
        <div className="mt-4 flex items-center justify-between gap-3">
          <span className="text-gray-800 dark:text-gray-300">
            {submittedLine(claim)}
          </span>
          <SecondaryButton onClick={onUndo} disabled={undoPending}>
            Undo
          </SecondaryButton>
        </div>
      ) : null}
    </section>
  );
}
