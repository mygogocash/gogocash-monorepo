/**
 * Missing Conversions (missing-order claim) contract shared by the API
 * response DTO, the admin table, and the customer app (issue #19, P4-1).
 *
 * The API's serializer may narrow fields (e.g. it currently always emits
 * `expectedCashback: null`) — literal narrowing is assignable to this shape.
 */
export const MISSING_ORDER_STATUSES = [
  "pending",
  "under_review",
  "approved",
  "rejected",
] as const;

export type MissingOrderStatus = (typeof MISSING_ORDER_STATUSES)[number];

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
  schemaVersion: number;
}
