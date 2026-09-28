/**
 * GoGoPass admin console wire types. Mirrors
 * `apps/api/src/admin/gogopass/admin-gogopass.contract.ts`; change both
 * together. Money is signed integer minor units (satang for THB), never a
 * float, so it is formatted with integer arithmetic (`lib/gogopassMoney.ts`).
 */

export type GoGoPassConsolePage<T> = {
  data: T[];
  page: number;
  limit: number;
  total: number;
  totalPages: number;
};

export const GOGOPASS_MEMBER_STATUSES = [
  "active",
  "cancelled",
  "expired",
] as const;
export type GoGoPassMemberStatus = (typeof GOGOPASS_MEMBER_STATUSES)[number];

export const GOGOPASS_INBOX_FAILURE_KINDS = [
  "failed",
  "unmatched",
  "stuck",
] as const;
export type GoGoPassInboxFailureKind =
  (typeof GOGOPASS_INBOX_FAILURE_KINDS)[number];

/** Ledger event types, as `gogopass-billing-ledger.contract.ts` defines them. */
export const GOGOPASS_LEDGER_EVENT_TYPES = [
  "initial",
  "renewal",
  "product_change",
  "cancel",
  "uncancel",
  "billing_issue",
  "expiration",
  "refund",
  "refund_reversed",
  "transfer",
] as const;
export type GoGoPassLedgerEventType =
  (typeof GOGOPASS_LEDGER_EVENT_TYPES)[number];

export type GoGoPassMemberRow = {
  membershipId: string;
  userId: string | null;
  email: string | null;
  username: string | null;
  status: string;
  providerStatus: string | null;
  store: string | null;
  productId: string | null;
  environment: "production" | "sandbox" | null;
  periodType: string | null;
  willRenew: boolean | null;
  startDate: string | null;
  endDate: string | null;
  originalPurchaseAt: string | null;
  lastVerifiedAt: string | null;
  benefitsTerminatedAt: string | null;
  verificationStale: boolean;
};

export type GoGoPassLedgerRow = {
  id: string;
  eventType: string;
  providerEventType: string;
  store: string;
  storeTransactionId: string;
  originalTransactionId: string | null;
  productId: string | null;
  newProductId: string | null;
  periodType: string | null;
  environment: "production" | "sandbox" | null;
  priceMinor: number | null;
  currency: string | null;
  reason: string | null;
  purchasedAt: string | null;
  expiresAt: string | null;
  observedAt: string | null;
  receivedAt: string | null;
  userId: string | null;
};

export type GoGoPassInboxFailureRow = {
  id: string;
  eventId: string;
  eventType: string;
  kind: GoGoPassInboxFailureKind;
  inboxStatus: string;
  failureCode: string | null;
  receivedAt: string | null;
  updatedAt: string | null;
  processingStartedAt: string | null;
  processingExpiresAt: string | null;
};

export type GoGoPassRedemptionRow = {
  id: string;
  userId: string | null;
  membershipId: string | null;
  withdrawId: string | null;
  benefitKey: string;
  slot: number | null;
  periodStart: string | null;
  periodEnd: string | null;
  baseFeeMinor: number | null;
  discountMinor: number | null;
  finalFeeMinor: number | null;
  satangSource: "stored" | "derived" | "unavailable";
  policyVersion: string | null;
  createdAt: string | null;
};

export type GoGoPassConsoleSummary = {
  members: Record<GoGoPassMemberStatus, number>;
  staleVerification: number;
  inboxFailures: Record<GoGoPassInboxFailureKind, number>;
  generatedAt: string;
};
