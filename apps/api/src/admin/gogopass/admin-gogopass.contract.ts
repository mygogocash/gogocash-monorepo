/**
 * Wire contract for the read-only GoGoPass admin console (brief slice C1,
 * §7 "a read-only console with an audit log"). `apps/admin` mirrors these
 * shapes in `src/types/gogopassConsole.ts`; change both together.
 *
 * Money is always signed integer minor units of `currency` (satang for THB),
 * never a float. Nothing here carries a receipt, a RevenueCat app user id, a
 * payout account or a payload body.
 */

export const ADMIN_GOGOPASS_MAX_LIMIT = 100;
export const ADMIN_GOGOPASS_DEFAULT_LIMIT = 20;
export const ADMIN_GOGOPASS_MAX_PAGE = 10_000;
export const ADMIN_GOGOPASS_MAX_SEARCH_LENGTH = 100;

/** Bound on every console query so one heavy read cannot hold the primary. */
export const ADMIN_GOGOPASS_QUERY_MAX_TIME_MS = 5_000;

/**
 * A `received` inbox row that nobody claimed within the webhook lease, or a
 * `processing` row whose lease ran out, is stuck: RevenueCat will retry, but
 * ops should know it happened.
 */
export const ADMIN_GOGOPASS_INBOX_STUCK_AFTER_MS = 10 * 60 * 1_000;

export const ADMIN_GOGOPASS_MEMBER_STATUSES = [
  'active',
  'cancelled',
  'expired',
] as const;
export type AdminGoGoPassMemberStatus =
  (typeof ADMIN_GOGOPASS_MEMBER_STATUSES)[number];

export const ADMIN_GOGOPASS_INBOX_FAILURE_KINDS = [
  'failed',
  'unmatched',
  'stuck',
] as const;
export type AdminGoGoPassInboxFailureKind =
  (typeof ADMIN_GOGOPASS_INBOX_FAILURE_KINDS)[number];

export type AdminGoGoPassPage<T> = {
  data: T[];
  page: number;
  limit: number;
  total: number;
  totalPages: number;
};

export type AdminGoGoPassMemberRow = {
  membershipId: string;
  userId: string | null;
  email: string | null;
  username: string | null;
  /** Membership status: active | cancelled | expired. */
  status: string;
  /** RevenueCat view: active | billing_issue | cancelled | expired | grace_period. */
  providerStatus: string | null;
  store: string | null;
  productId: string | null;
  environment: 'production' | 'sandbox' | null;
  /** trial | intro | normal, once the projection records it. */
  periodType: string | null;
  willRenew: boolean | null;
  startDate: string | null;
  endDate: string | null;
  originalPurchaseAt: string | null;
  lastVerifiedAt: string | null;
  benefitsTerminatedAt: string | null;
  /** Active, but not verified against RevenueCat inside the 24h benefit window. */
  verificationStale: boolean;
};

export type AdminGoGoPassLedgerRow = {
  id: string;
  eventType: string;
  providerEventType: string;
  store: string;
  storeTransactionId: string;
  originalTransactionId: string | null;
  productId: string | null;
  newProductId: string | null;
  periodType: string | null;
  environment: 'production' | 'sandbox' | null;
  /** Signed integer minor units; refunds are negative; null when not reported. */
  priceMinor: number | null;
  currency: string | null;
  reason: string | null;
  purchasedAt: string | null;
  expiresAt: string | null;
  observedAt: string | null;
  receivedAt: string | null;
  /** Null when no single account held the event's app user id, or after erasure. */
  userId: string | null;
};

export type AdminGoGoPassInboxFailureRow = {
  id: string;
  eventId: string;
  eventType: string;
  kind: AdminGoGoPassInboxFailureKind;
  /** The stored inbox status the kind was derived from. */
  inboxStatus: string;
  /** Error class name recorded by the webhook, never a message or payload. */
  failureCode: string | null;
  receivedAt: string | null;
  updatedAt: string | null;
  processingStartedAt: string | null;
  processingExpiresAt: string | null;
};

export type AdminGoGoPassRedemptionRow = {
  id: string;
  userId: string | null;
  membershipId: string | null;
  withdrawId: string | null;
  benefitKey: string;
  slot: number | null;
  periodStart: string | null;
  periodEnd: string | null;
  /** Integer satang; null when the stored floats are not exact satang. */
  baseFeeMinor: number | null;
  discountMinor: number | null;
  finalFeeMinor: number | null;
  /**
   * `stored`: the satang fields were written with the row or backfilled.
   * `derived`: read exactly from the legacy float fields (never rounded).
   * `unavailable`: the floats are not exact satang or do not add up.
   */
  satangSource: 'stored' | 'derived' | 'unavailable';
  policyVersion: string | null;
  createdAt: string | null;
};

export type AdminGoGoPassSummary = {
  members: Record<AdminGoGoPassMemberStatus, number>;
  staleVerification: number;
  inboxFailures: Record<AdminGoGoPassInboxFailureKind, number>;
  generatedAt: string;
};
