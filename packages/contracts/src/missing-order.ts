/**
 * Missing Conversions (missing-order claim) contract shared by the API
 * response DTO, the admin table, and the customer app (issue #19, P4-1).
 *
 * The API's serializer may narrow fields. `expectedCashback` stays null until
 * a linked conversion can be priced (#3502); literal null is assignable here.
 */
export const MISSING_ORDER_STATUSES = [
  "pending",
  "under_review",
  "approved",
  "rejected",
] as const;

export type MissingOrderStatus = (typeof MISSING_ORDER_STATUSES)[number];

/**
 * Why a partner rejected a member's claim, in the reasons the owner worded
 * (13 Nov 2026). The member's words live in the app catalogue. The API keeps
 * its own copy (`apps/api/src/offer/missing-order-rejection-reason.ts`); a
 * parity spec keeps the two identical.
 */
export const MISSING_ORDER_REJECTION_REASONS = [
  "no_matching_click",
  "cancelled_or_returned",
  "terms_not_met",
  "cannot_track",
  "campaign_stopped",
  "wrong_details",
  "past_window",
  "already_tracked",
] as const;

export type MissingOrderRejectionReason =
  (typeof MISSING_ORDER_REJECTION_REASONS)[number];

export function isMissingOrderRejectionReason(
  value: unknown,
): value is MissingOrderRejectionReason {
  return (
    typeof value === "string" &&
    (MISSING_ORDER_REJECTION_REASONS as readonly string[]).includes(value)
  );
}

/**
 * One selectable brand in the Missing Conversions claim form (#1093).
 *
 * The claim form must offer EVERY brand, live or not: a user files a claim for a
 * past purchase, and the brand may have gone offline since. Public browse
 * (`GET /offer`) deliberately hides non-live offers, so this list comes from its
 * own authenticated route with a name-only projection — no tracking links, no
 * commission data, nothing a browse card would need.
 *
 * `live` is advisory for the UI (a "no longer live" hint); it never filters.
 */
export interface MissingOrderBrandOption {
  id: string;
  brand: string;
  live: boolean;
}

export interface MissingOrderNote {
  adminId: string;
  adminName: string;
  note: string;
  timestamp: string;
}

/** One Shopee-style programme the customer tapped before the purchase. */
export interface MissingOrderPartnerTap {
  partner: string;
  programme: string;
  lastTapAt: string;
}

/**
 * Which partner and programme a claim's purchase was most likely tracked
 * through, read from the customer's own taps before the purchase day. Admin
 * only — the customer app never receives it.
 */
export interface MissingOrderPartnerTracking {
  /** True when the customer tapped this shop before the purchase. */
  found: boolean;
  /**
   * Where partner / programme come from: the customer's last tap, or — when
   * there was no tap — the programme the customer picked in the claim form, so
   * admin always has what the partner's claim tool asks for. Null only when
   * neither exists.
   */
  partnerFrom: "last_tap" | "customer_pick" | null;
  partner: string | null;
  partnerSource: string | null;
  programme: string | null;
  providerOfferId: number | null;
  lastTapAt: string | null;
  tapCount: number;
  /** One entry per programme tapped, oldest latest-tap first. */
  programmeTaps: MissingOrderPartnerTap[];
  /**
   * #3096 — Shop Now taps on this shop, inside the same window, whose
   * tracking link failed. They never count toward `found`, `lastTapAt` or
   * `tapCount`. Absent when the failed taps are not known: the read failed,
   * or the count would be a lower bound of zero (see `failedTapCountCapped`).
   * So absent is "not known", never zero. A failed tap with no resolvable
   * offer (no offer id on the record, or an offer that is gone) cannot be
   * tied to this shop and is not counted.
   */
  failedTapCount?: number;
  /**
   * True when `failedTapCount` is a lower bound, so older failures on this
   * shop may exist: the member's failed-tap read hit its cap (the newest 200
   * failed taps on any shop), or the tap log does not reach back to the
   * window's start (rows expire after 90 days, and none exist from before tap
   * recording started). Only sent with a count above zero; absent when the
   * count is exact.
   */
  failedTapCountCapped?: boolean;
  lastFailedTapAt?: string | null;
  /** Distinct machine codes, newest first, at most 3. Never error text. */
  failureCodes?: string[];
}

/**
 * #3094 — repeat claims. `POST /offer/saveMissingOrder` answers 409 with one
 * of these codes instead of filing a claim the partner would reject as a
 * duplicate:
 * - `MISSING_ORDER_ALREADY_TRACKED`: the member already has this order as one
 *   of their own conversions. Carries `tracked_status`, one of
 *   `MISSING_ORDER_TRACKED_STATUSES`.
 * - `MISSING_ORDER_ALREADY_CLAIMED`: the member already has an open claim for
 *   this order number, under any programme of the shop. Code only.
 * Both lookups read only the claimant's own rows; nothing about another
 * member is ever part of the answer.
 */
export const MISSING_ORDER_ALREADY_TRACKED_CODE =
  "MISSING_ORDER_ALREADY_TRACKED";
export const MISSING_ORDER_ALREADY_CLAIMED_CODE =
  "MISSING_ORDER_ALREADY_CLAIMED";

export const MISSING_ORDER_REPEAT_CLAIM_ERROR_CODES = [
  MISSING_ORDER_ALREADY_TRACKED_CODE,
  MISSING_ORDER_ALREADY_CLAIMED_CODE,
] as const;

/**
 * The closed set a tracked order's status is reported in: approved (or paid),
 * pending, or rejected (rejected, cancelled, reversed or declined by the shop).
 */
export const MISSING_ORDER_TRACKED_STATUSES = [
  "pending",
  "approved",
  "rejected",
] as const;

export type MissingOrderTrackedStatus =
  (typeof MISSING_ORDER_TRACKED_STATUSES)[number];

export function isMissingOrderTrackedStatus(
  value: unknown,
): value is MissingOrderTrackedStatus {
  return (
    typeof value === "string" &&
    (MISSING_ORDER_TRACKED_STATUSES as readonly string[]).includes(value)
  );
}

/**
 * Admin only: one of the claimant's own conversions that is already this
 * claim's order. Never sent to the customer app.
 */
export interface MissingOrderTrackedConversion {
  conversionId: string;
  /** Canonical stored status, lower case (`paid` reads as `approved`). */
  status: string;
  offerName: string;
  convertedAt: string | null;
}

/**
 * Admin only (#3115): the partner's own record for a claim's order, linked
 * automatically because the record's member tag is the claimant. Its status
 * decides the claim: approved makes the claim approved (the member reads
 * "Confirmed"), rejected makes it rejected, pending leaves it waiting.
 */
export interface MissingOrderPartnerRecord {
  status: MissingOrderTrackedStatus;
  conversionIds: string[];
  linkedAt: string | null;
}

/**
 * Partner payment words the claim panel can show (#3502). `paid` is the
 * partner's own settled word (Involve `paid`, AccessTrade `success`, Optimise
 * `validated`) when that word is still on the conversion. Ingest stores those
 * as canonical `approved`, so a row that only says `approved` is not claimed
 * as Paid.
 */
export const MISSING_ORDER_PARTNER_PAYMENTS = [
  "pending",
  "approved",
  "paid",
  "rejected",
] as const;

export type MissingOrderPartnerPayment =
  (typeof MISSING_ORDER_PARTNER_PAYMENTS)[number];

/**
 * Admin only (#3502): the partner conversion behind a claim. Cashback is the
 * member net the wallet would pay. `withdrawable` is that gate, which can be
 * true for a folded `approved` row while `partnerPaid` is false.
 */
export interface MissingOrderPartnerSettlement {
  payment: MissingOrderPartnerPayment;
  /** False when a folded `approved` row no longer has the partner's word. */
  paymentKnown: boolean;
  /** True only when `payment` is `paid` and that word is still known. */
  partnerPaid: boolean;
  conversionIds: string[];
  /** When the partner status last changed, if the conversion recorded it. */
  updatedAt: string | null;
  /** Sum of the order's line nets. Null when any line cannot be priced. */
  cashback: number | null;
  currency: string | null;
  withdrawable: boolean;
}

export interface MissingOrderClaim {
  id: string;
  userId: string;
  userName: string;
  email: string | null;
  phone: string | null;
  merchantId: string;
  merchantName: string;
  offerSource: string;
  providerOfferId: number | null;
  orderId: string;
  orderAmount: number;
  currency: string;
  purchaseDate: string;
  /**
   * Member net of the linked conversion (#3502), in major units. Null when
   * the order is not tracked or a line cannot be priced. Not an estimate.
   */
  expectedCashback: number | null;
  overrideCashback: number | null;
  submittedDate: string;
  remarks: string;
  status: MissingOrderStatus;
  assignedTo: string | null;
  evidence: string[];
  notes: MissingOrderNote[];
  resolutionNote: string | null;
  rejectionReason: string | null;
  resolvedAt: string | null;
  /** Customer read: why the partner rejected the claim (owner wording, 13 Nov 2026). */
  rejectionReasonType?: MissingOrderRejectionReason | null;
  schemaVersion: number;
  /** Admin only: which partner and programme the purchase went through. */
  partnerTracking?: MissingOrderPartnerTracking | null;
  /** Admin only: when an admin sent the claim to the partner (status Submitted). */
  partnerSubmittedAt?: string | null;
  partnerSubmittedByName?: string | null;
  partnerSubmittedTo?: string | null;
  /**
   * Admin only (#3094): the claimant's own conversions that are already this
   * claim's order. When any exist, Submit is refused: the partner would reject
   * the claim as a repeat.
   */
  trackedConversions?: MissingOrderTrackedConversion[];
  /** Admin only (#3115): the partner record linked to this claim, if any. */
  partnerRecord?: MissingOrderPartnerRecord | null;
  /**
   * Admin only (#3502): paid vs approved, cashback and whether the wallet
   * would pay it, from the claimant's own conversion for this order.
   */
  partnerSettlement?: MissingOrderPartnerSettlement | null;
  /** Admin only (#3115): `partner_record` when that record decided the claim. */
  resolvedBy?: string | null;
}
