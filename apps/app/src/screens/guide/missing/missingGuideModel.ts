import type { MissingOrderRejectionReason } from "@gogocash/contracts";
import {
  formatMissingOrderStatus,
  type CustomerMissingOrderClaim,
} from "@mobile/account/missingOrderResource";
import {
  GUIDE,
  GUIDE_EDGE,
  type GuidePalette,
} from "@mobile/design/guide/guideTokens";
import {
  walletLongDate,
  type WalletGuideLocale,
} from "@mobile/screens/guide/wallet/walletGuideModel";
import { cutThb } from "@mobile/screens/guide/withdraw/withdrawGuideModel";

type ClaimStatus = CustomerMissingOrderClaim["status"];

/**
 * The status as a coloured 12 word, as the Wallet rows draw it (owner, 2026-10-14).
 * #3115 (owner decision 2 Oct 2026): Submitted → Reviewing → Confirmed / Rejected,
 * the same words as the claim list (formatMissingOrderStatus).
 */
export function missingStatus(status: ClaimStatus, g: GuidePalette = GUIDE): { color: string; word: string } {
  const word = formatMissingOrderStatus(status);
  if (status === "approved") return { color: g.greenText, word };
  if (status === "rejected") return { color: g.red, word };
  return { color: g.amber, word };
}

/** The list's status chips, one per status the member reads (#3115). */
export const MISSING_GUIDE_STATUS_FILTERS: ReadonlyArray<{ label: string; value: string }> = [
  { label: "All", value: "all" },
  { label: formatMissingOrderStatus("pending"), value: "pending" },
  { label: formatMissingOrderStatus("under_review"), value: "under_review" },
  { label: formatMissingOrderStatus("approved"), value: "approved" },
  { label: formatMissingOrderStatus("rejected"), value: "rejected" },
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
  /** Why the partner rejected the claim: English with "{brand}"; the screen translates it. */
  readonly reason: string | null;
};

/** The owner's line for each claim rejection reason (13 Nov 2026). */
const CLAIM_REASON_LINES: Readonly<
  Record<MissingOrderRejectionReason, string>
> = {
  no_matching_click: "Your order was tracked through another affiliate's link",
  cancelled_or_returned:
    "{brand} informed us that your order was cancelled or returned",
  terms_not_met:
    "{brand} informed us that your order doesn't match its terms and conditions",
  cannot_track: "{brand} can't track your order",
  campaign_stopped:
    "{brand} rejected it and stopped paying cashback for this campaign",
  wrong_details:
    "Wrong details. Please check the order details and submit again",
  past_window: "{brand}'s investigation period has closed",
  already_tracked: "Already tracked. Please check your order in Wallet",
};

function step(g: GuidePalette, state: MissingStep["state"], title: string, meta: string, extra: Partial<MissingStep> = {}): MissingStep {
  return {
    dotColor: state === "todo" ? g.lineStrong : g.green,
    explain: false,
    meta,
    reason: null,
    metaColor: g.ink3,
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
  claim: Pick<
    CustomerMissingOrderClaim,
    "resolvedAt" | "status" | "submittedDate"
  > & {
    readonly rejectionReasonType?: MissingOrderRejectionReason | null;
  },
  locale: WalletGuideLocale,
  sentMeta: string = stampedDay(claim.submittedDate, locale),
  /** The guide's colours for the theme; the day's when none is given. */
  g: GuidePalette = GUIDE,
): MissingStep[] {
  const sent = step(g, "done", "Claim sent", sentMeta);
  if (claim.status === "approved" || claim.status === "rejected") {
    const tone = claim.status === "approved" ? { dot: g.green, meta: g.greenText } : { dot: g.red, meta: g.red };
    return [
      sent,
      step(g, "done", "Partner has checked", ""),
      step(
        g,
        "now",
        missingStatus(claim.status, g).word,
        stampedDay(claim.resolvedAt, locale),
        {
          dotColor: tone.dot,
          metaColor: tone.meta,
          reason:
            claim.status === "rejected" && claim.rejectionReasonType
              ? CLAIM_REASON_LINES[claim.rejectionReasonType]
              : null,
        },
      ),
    ];
  }
  return [
    sent,
    step(g, "now", "Partner is checking", "You are here", { explain: true, metaColor: g.amber, metaIsWords: true }),
    step(g, "todo", "Result", "Confirmed or rejected", { metaIsWords: true }),
  ];
}

/** Photos 3 to a row (owner, 2026-10-15), 12 between, filling the page inside its 16 edges. */
export function missingPhotoTile(screenWidth: number): number {
  return Math.floor((screenWidth - GUIDE_EDGE * 2 - 12 * 2) / 3);
}
