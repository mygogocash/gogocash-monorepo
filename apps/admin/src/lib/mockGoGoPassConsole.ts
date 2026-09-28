/**
 * Fixture-only GoGoPass console for Admin mock mode (no NEXT_PUBLIC_API_URL).
 * Read-only like the real `/admin/gogopass/*` API: any other method is 405.
 * Every person here is fictional (example.com); money is integer satang.
 */

type Input = {
  method: string;
  path: string[];
  searchParams: URLSearchParams;
  body: unknown | undefined;
};
type Result = { status: number; body: unknown };

const USER_A = "64f000000000000000000a01";
const USER_B = "64f000000000000000000b02";

const members = [
  {
    membershipId: "64f0000000000000000m0001",
    userId: USER_A,
    email: "member.one@example.com",
    username: "Member One",
    status: "active",
    providerStatus: "active",
    store: "app_store",
    productId: "gogopass_annual_thb_v2",
    environment: "production",
    periodType: "normal",
    willRenew: true,
    startDate: "2026-09-01T00:00:00.000Z",
    endDate: "2027-09-01T00:00:00.000Z",
    originalPurchaseAt: "2026-09-01T00:00:00.000Z",
    lastVerifiedAt: "2026-09-27T01:00:00.000Z",
    benefitsTerminatedAt: null,
    verificationStale: false,
  },
  {
    membershipId: "64f0000000000000000m0002",
    userId: USER_B,
    email: "member.two@example.com",
    username: "Member Two",
    status: "active",
    providerStatus: "grace_period",
    store: "play_store",
    productId: "gogopass_monthly_thb_v2",
    environment: "production",
    periodType: "trial",
    willRenew: true,
    startDate: "2026-09-10T00:00:00.000Z",
    endDate: "2026-10-10T00:00:00.000Z",
    originalPurchaseAt: "2026-09-10T00:00:00.000Z",
    lastVerifiedAt: "2026-09-25T08:00:00.000Z",
    benefitsTerminatedAt: null,
    verificationStale: true,
  },
];

const ledger = [
  {
    id: "64f0000000000000000l0002",
    eventType: "refund",
    providerEventType: "CANCELLATION",
    store: "app_store",
    storeTransactionId: "2000000000000002",
    originalTransactionId: "2000000000000001",
    productId: "gogopass_monthly_thb_v2",
    newProductId: null,
    periodType: "normal",
    environment: "production",
    priceMinor: -4900,
    currency: "THB",
    reason: "customer_support",
    purchasedAt: "2026-09-02T00:00:00.000Z",
    expiresAt: "2026-10-02T00:00:00.000Z",
    observedAt: "2026-09-12T00:00:00.000Z",
    receivedAt: "2026-09-12T00:00:02.000Z",
    userId: USER_A,
  },
  {
    id: "64f0000000000000000l0001",
    eventType: "initial",
    providerEventType: "INITIAL_PURCHASE",
    store: "play_store",
    storeTransactionId: "GPA.0000-0000-0000-00001",
    originalTransactionId: "GPA.0000-0000-0000-00001",
    productId: "gogopass_monthly_thb_v2",
    newProductId: null,
    periodType: "trial",
    environment: "production",
    priceMinor: 0,
    currency: "THB",
    reason: null,
    purchasedAt: "2026-09-10T00:00:00.000Z",
    expiresAt: "2026-10-10T00:00:00.000Z",
    observedAt: "2026-09-10T00:00:00.000Z",
    receivedAt: "2026-09-10T00:00:01.000Z",
    userId: null,
  },
];

const inbox = [
  {
    id: "64f0000000000000000i0001",
    eventId: "mock-evt-0001",
    eventType: "RENEWAL",
    kind: "failed",
    inboxStatus: "failed",
    failureCode: "ServiceUnavailableException",
    receivedAt: "2026-09-26T03:00:00.000Z",
    updatedAt: "2026-09-26T03:00:05.000Z",
    processingStartedAt: null,
    processingExpiresAt: null,
  },
];

const redemptions = [
  {
    id: "64f0000000000000000r0001",
    userId: USER_A,
    membershipId: "64f0000000000000000m0001",
    withdrawId: "64f0000000000000000w0001",
    benefitKey: "withdraw_fee_waiver_v1",
    slot: 1,
    periodStart: "2026-09-01T00:00:00.000Z",
    periodEnd: "2026-10-01T00:00:00.000Z",
    baseFeeMinor: 3000,
    discountMinor: 2000,
    finalFeeMinor: 1000,
    satangSource: "stored",
    policyVersion: "gogopass-v1",
    createdAt: "2026-09-05T00:00:00.000Z",
  },
];

function paged(rows: unknown[], searchParams: URLSearchParams): Result {
  const page = Math.max(1, Number(searchParams.get("page")) || 1);
  const limit = Math.min(
    100,
    Math.max(1, Number(searchParams.get("limit")) || 20),
  );
  const start = (page - 1) * limit;
  return {
    status: 200,
    body: {
      data: rows.slice(start, start + limit),
      page,
      limit,
      total: rows.length,
      totalPages: Math.ceil(rows.length / limit),
    },
  };
}

export function tryMockGoGoPassConsoleRequest(input: Input): Result | null {
  const { method, path, searchParams } = input;
  if (path[0] !== "admin" || path[1] !== "gogopass") return null;
  if (method.toUpperCase() !== "GET") {
    return {
      status: 405,
      body: { message: "The GoGoPass console is read-only." },
    };
  }
  switch (path[2]) {
    case "summary":
      return {
        status: 200,
        body: {
          members: { active: members.length, cancelled: 0, expired: 0 },
          staleVerification: members.filter((m) => m.verificationStale).length,
          inboxFailures: { failed: inbox.length, unmatched: 0, stuck: 0 },
          generatedAt: new Date().toISOString(),
        },
      };
    case "members":
      return paged(members, searchParams);
    case "stale-verification":
      return paged(
        members.filter((m) => m.verificationStale),
        searchParams,
      );
    case "ledger":
      return paged(ledger, searchParams);
    case "inbox-failures":
      return paged(inbox, searchParams);
    case "redemptions":
      return paged(redemptions, searchParams);
    default:
      return { status: 404, body: { message: "Not found" } };
  }
}
