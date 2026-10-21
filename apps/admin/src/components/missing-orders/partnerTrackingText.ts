import type {
  MissingOrderClaim,
  MissingOrderPartnerTracking,
} from "@gogocash/contracts";

import { formatMoney } from "@/lib/currencyFormat";
import { formatDate, formatDateTime } from "@/lib/dateFormat";

/**
 * Admin wording for a claim's status. `pending` is a claim nobody has sent to
 * the partner yet (New); `under_review` is one an admin has sent to the
 * partner's claim tool (Sent to partner). "Submitted" stays the member's word
 * for their own filing (#3115). Approved / Rejected are the partner's answer,
 * taken from the partner's own record, and keep their names.
 */
const CLAIM_STATUS_LABELS: Record<string, string> = {
  pending: "new",
  under_review: "sent to partner",
};

export function claimStatusLabel(status: string): string {
  return CLAIM_STATUS_LABELS[status] ?? status.replace("_", " ");
}

const MILLISECONDS_PER_DAY = 24 * 60 * 60 * 1000;
/** Asia/Bangkok is UTC+7 year-round — the same day boundary the API uses. */
const BANGKOK_UTC_OFFSET_MS = 7 * 60 * 60 * 1000;

function bangkokDayNumber(at: Date): number {
  return Math.floor(
    (at.getTime() + BANGKOK_UTC_OFFSET_MS) / MILLISECONDS_PER_DAY,
  );
}

/**
 * How long before the purchase the last tap was, in days. The purchase is the
 * calendar date the customer picked (stored as UTC midnight of that date), so
 * only whole days can be compared — never hours.
 */
export function tapDayWording(
  lastTapAt: string | null,
  purchaseDate: string,
): string | null {
  if (!lastTapAt || !purchaseDate) return null;
  const tap = new Date(lastTapAt);
  const purchase = new Date(purchaseDate);
  if (Number.isNaN(tap.getTime()) || Number.isNaN(purchase.getTime())) {
    return null;
  }
  const purchaseDay = Math.floor(purchase.getTime() / MILLISECONDS_PER_DAY);
  const daysBefore = purchaseDay - bangkokDayNumber(tap);
  if (daysBefore < 0) return null;
  if (daysBefore === 0) return "Same day as purchase";
  return `${daysBefore} day${daysBefore === 1 ? "" : "s"} before purchase`;
}

export function tapCountText(tracking: MissingOrderPartnerTracking): string {
  const taps = tracking.tapCount;
  if (taps === 0) return "0";
  const tapText = `${taps} tap${taps === 1 ? "" : "s"}`;
  const programmes = tracking.programmeTaps.length;
  return programmes > 1 ? `${tapText} · ${programmes} programmes` : tapText;
}

/**
 * #3096 — "2 failed Shopee taps". A lower-bound count (the read hit its cap,
 * or the tap log does not reach back to the window's start) reads "2+ failed
 * Shopee taps".
 */
export function failedTapCountText(
  tracking: MissingOrderPartnerTracking,
  shop?: string,
): string {
  const failed = tracking.failedTapCount ?? 0;
  const capped = tracking.failedTapCountCapped === true;
  const noun = shop ? `failed ${shop} tap` : "failed tap";
  return `${failed}${capped ? "+" : ""} ${noun}${failed === 1 && !capped ? "" : "s"}`;
}

/**
 * #3096 — "2 failed taps · last 17/09/2026 21:40". Null when the failed taps
 * are not known (no count sent, or a lower bound of zero), so the row is
 * hidden rather than showing 0.
 */
export function failedTapText(
  tracking: MissingOrderPartnerTracking,
): string | null {
  const failed = tracking.failedTapCount;
  if (failed == null) return null;
  if (failed === 0) return tracking.failedTapCountCapped ? null : "0";
  const head = failedTapCountText(tracking);
  return tracking.lastFailedTapAt
    ? `${head} · last ${formatDateTime(tracking.lastFailedTapAt, { seconds: false })}`
    : head;
}

/** `OFFER_NOT_AVAILABLE` -> "Offer not available", `HTTP_502` -> "HTTP 502". */
function plainFailureReason(code: string): string {
  const http = /^HTTP_(\d{3})$/.exec(code);
  if (http) return `HTTP ${http[1]}`;
  const words = code
    .trim()
    .replace(/[_\s]+/g, " ")
    .toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/**
 * The failure codes in plain words. Matches the 06:00 ops email's reason
 * wording except for HTTP codes: `HTTP_502` reads "HTTP 502" here, where the
 * email shows "Http 502".
 */
export function failureReasonText(
  codes: readonly string[] | undefined,
): string | null {
  const reasons = (codes ?? []).map(plainFailureReason).filter(Boolean);
  return reasons.length > 0 ? reasons.join(", ") : null;
}

/** The partner's own id for the programme, e.g. "Involve offer 5031". */
export function partnerOfferLabel(
  tracking: MissingOrderPartnerTracking,
): string | null {
  if (!tracking.partner || tracking.providerOfferId == null) return null;
  const partner =
    tracking.partner === "Involve Asia" ? "Involve" : tracking.partner;
  return `${partner} offer ${tracking.providerOfferId}`;
}

type SendPackClaim = Pick<
  MissingOrderClaim,
  "userId" | "orderId" | "purchaseDate" | "orderAmount"
>;

/**
 * #3115 — the member tag our tracking links carry in Sub ID 1 (`aff_sub`).
 * Entered in the partner's tool, the partner's answer comes back tagged to
 * the claimant, so the claim links to it on its own.
 */
export function memberTag(userId: string): string {
  return `user_id:${userId.trim()}`;
}

/** The fields a partner's missing-conversion tool asks for. */
export function sendPackFields(
  claim: SendPackClaim,
  tracking: MissingOrderPartnerTracking,
): Array<{ label: string; value: string; copyValue: string }> {
  return [
    {
      label: "Advertiser",
      value: tracking.programme ?? "",
      copyValue: tracking.programme ?? "",
    },
    { label: "Order ID", value: claim.orderId, copyValue: claim.orderId },
    {
      label: "Purchase date",
      value: formatDate(claim.purchaseDate),
      copyValue: formatDate(claim.purchaseDate),
    },
    {
      label: "Sale amount",
      value: formatMoney(claim.orderAmount),
      copyValue: String(claim.orderAmount),
    },
    {
      label: "Member tag (Sub ID 1)",
      value: memberTag(claim.userId),
      copyValue: memberTag(claim.userId),
    },
  ];
}

export function sendPackText(
  claim: SendPackClaim,
  tracking: MissingOrderPartnerTracking,
): string {
  return sendPackFields(claim, tracking)
    .map((field) => `${field.label}: ${field.value}`)
    .join("\n");
}

type SubmittedClaim = Pick<
  MissingOrderClaim,
  "partnerSubmittedTo" | "partnerSubmittedAt" | "partnerSubmittedByName"
>;

/**
 * "Sent to Involve Asia · 19/09/2026 10:20 · by Ploy". Claims moved to under
 * review before sends were recorded have none of the three, and still read
 * "Sent to partner".
 */
export function submittedLine(claim: SubmittedClaim): string {
  const head = claim.partnerSubmittedTo
    ? `Sent to ${claim.partnerSubmittedTo}`
    : "Sent to partner";
  const parts = [head];
  if (claim.partnerSubmittedAt) {
    parts.push(formatDateTime(claim.partnerSubmittedAt, { seconds: false }));
  }
  if (claim.partnerSubmittedByName) {
    parts.push(`by ${claim.partnerSubmittedByName}`);
  }
  return parts.join(" · ");
}
