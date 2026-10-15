import type { CustomerMissingOrderClaim } from "@mobile/account/missingOrderResource";
import { GUIDE, GUIDE_EDGE } from "@mobile/design/guide/guideTokens";
import { walletLongDate, type WalletGuideLocale } from "@mobile/screens/guide/wallet/walletGuideModel";
import { cutThb } from "@mobile/screens/guide/withdraw/withdrawGuideModel";

type ClaimStatus = CustomerMissingOrderClaim["status"];

/**
 * The status as a coloured 12 word, as the Wallet rows draw it (owner, 2026-10-14).
 * Sent on to the partner still reads "Pending" to the member (owner, 2026-09-26).
 */
export function missingStatus(status: ClaimStatus): { color: string; word: string } {
  if (status === "approved") return { color: GUIDE.greenText, word: "Approved" };
  if (status === "rejected") return { color: GUIDE.red, word: "Rejected" };
  return { color: GUIDE.amber, word: "Pending" };
}

/** The list's status chips; the server reads "pending" as both waiting statuses. */
export const MISSING_GUIDE_STATUS_FILTERS: ReadonlyArray<{ label: string; value: string }> = [
  { label: "All", value: "all" },
  { label: "Pending", value: "pending" },
  { label: "Approved", value: "approved" },
  { label: "Rejected", value: "rejected" },
];

function localDay(year: number, month: number, day: number): number | null {
  const date = new Date(year, month - 1, day);
  return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day ? date.getTime() : null;
}

/** "2026-09-15…" → "15 ก.ย. 2026". Read as a calendar day, so no time zone can move it. */
export function missingDateFromIso(iso: string, locale: WalletGuideLocale): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso.trim());
  const ts = match ? localDay(Number(match[1]), Number(match[2]), Number(match[3])) : null;
  return ts === null ? "" : walletLongDate(ts, locale);
}

/** The form's "15-09-2026" → "15 ก.ย. 2026". */
export function missingDateFromDmy(dmy: string, locale: WalletGuideLocale): string {
  const match = /^(\d{2})-(\d{2})-(\d{4})$/.exec(dmy.trim());
  const ts = match ? localDay(Number(match[3]), Number(match[2]), Number(match[1])) : null;
  return ts === null ? "" : walletLongDate(ts, locale);
}

/** A moment the server stamped (sent, resolved) → its day in the member's own time. */
function stampedDay(stamp: string | null, locale: WalletGuideLocale): string {
  if (!stamp) return "";
  const ts = new Date(stamp).getTime();
  return Number.isFinite(ts) ? walletLongDate(ts, locale) : "";
}

/** "1,250.99 THB": cut to 2 decimals, never rounded (money rules). */
export function missingAmount(amount: number, currency: string): string {
  return `${cutThb(amount)} ${currency}`;
}

/** Row line 2 (owner, 2026-10-14): order ID · purchase date · amount. */
export function missingRowLine(
  claim: Pick<CustomerMissingOrderClaim, "currency" | "orderAmount" | "orderId" | "purchaseDate">,
  locale: WalletGuideLocale,
): string {
  return [claim.orderId, missingDateFromIso(claim.purchaseDate, locale), missingAmount(claim.orderAmount, claim.currency)]
    .filter(Boolean)
    .join(" · ");
}

export type MissingStep = {
  readonly state: "done" | "now" | "todo";
  /** English; the screen translates it. */
  readonly title: string;
  /** Already a date, or English to translate (`metaIsWords`). */
  readonly meta: string;
  readonly metaIsWords: boolean;
  readonly metaColor: string;
  readonly dotColor: string;
  /** The grey "what happens now" box under the step. */
  readonly explain: boolean;
};

function step(state: MissingStep["state"], title: string, meta: string, extra: Partial<MissingStep> = {}): MissingStep {
  return {
    dotColor: state === "todo" ? GUIDE.lineStrong : GUIDE.green,
    explain: false,
    meta,
    metaColor: GUIDE.ink3,
    metaIsWords: false,
    state,
    title,
    ...extra,
  };
}

/**
 * The three steps in the details pop-up, C dots (owner, 2026-10-14). While the
 * partner checks, the middle step is now; once it is decided, the last step
 * names the result and its day.
 */
export function missingClaimSteps(
  claim: Pick<CustomerMissingOrderClaim, "resolvedAt" | "status" | "submittedDate">,
  locale: WalletGuideLocale,
  sentMeta = stampedDay(claim.submittedDate, locale),
): MissingStep[] {
  const sent = step("done", "Claim sent", sentMeta);
  if (claim.status === "approved" || claim.status === "rejected") {
    const tone = claim.status === "approved" ? { dot: GUIDE.green, meta: GUIDE.greenText } : { dot: GUIDE.red, meta: GUIDE.red };
    return [
      sent,
      step("done", "Partner has checked", ""),
      step("now", missingStatus(claim.status).word, stampedDay(claim.resolvedAt, locale), { dotColor: tone.dot, metaColor: tone.meta }),
    ];
  }
  return [
    sent,
    step("now", "Partner is checking", "You are here", { explain: true, metaColor: GUIDE.amber, metaIsWords: true }),
    step("todo", "Result", "Approved or rejected", { metaIsWords: true }),
  ];
}

/** Photos 3 to a row (owner, 2026-10-15), 12 between, filling the page inside its 16 edges. */
export function missingPhotoTile(screenWidth: number): number {
  return Math.floor((screenWidth - GUIDE_EDGE * 2 - 12 * 2) / 3);
}
