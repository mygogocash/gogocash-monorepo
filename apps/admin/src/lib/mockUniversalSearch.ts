/**
 * #3132 — mock `GET /admin/universal-search`.
 *
 * Preview-only. Exact conversion id and order-number key matches (from the
 * mock partner row's `adv_sub2`), with a linked-chain shape that matches the
 * live API: every chain carries `compensations` (and empty claims/taps/
 * payouts). Email/phone stay masked. Compensations never include reason,
 * reference or admin fields.
 *
 * Types are local on purpose: importing `@/lib/api/universalSearchApi` would
 * cycle through the axios client back into `mockApiCore`.
 */

export type MockUniversalSearchConversion = {
  conversion_id: number;
  offer_name?: string;
  conversion_status?: string;
  aff_sub1?: string | null;
  adv_sub2?: string | null;
  adv_sub3?: string | null;
};

type MatchKind =
  | "member"
  | "partner_record"
  | "claim"
  | "order_number"
  | "tap"
  | "payout"
  | "order_key";

type QueryKind =
  | "member_id"
  | "email"
  | "phone"
  | "partner_record"
  | "claim_id"
  | "order_number"
  | "tap_id"
  | "payout_id";

type MockCompensation = {
  _id: string;
  amount?: number;
  currency?: string;
  created_at?: string;
  order_partner?: string;
  shop_offer_id?: number;
  shop_name?: string;
  order_number?: string;
};

type MockConversionHit = {
  conversion_id: string;
  offer_name?: string;
  status?: string;
  order_number?: string;
  market?: string;
};

type MockChain = {
  member: {
    _id: string;
    username?: string;
    email?: string;
    mobile?: string;
  } | null;
  member_missing: boolean;
  matched_by: MatchKind[];
  conversions: MockConversionHit[];
  claims: [];
  taps: [];
  payouts: [];
  compensations: MockCompensation[];
};

type MockSearchBody = {
  query: string;
  searched_as: QueryKind[];
  chains: MockChain[];
  truncated: boolean;
  taps_unavailable: boolean;
  claims_unavailable: boolean;
  compensations_unavailable: boolean;
  compensations_hidden: boolean;
};

type MockResult = { status: number; body: unknown };

const ok = (body: unknown): MockResult => ({ status: 200, body });
const err = (status: number, body: unknown): MockResult => ({ status, body });

const QUERY_MAX = 120;
const RESULT_LIMIT = 5;
const CONVERSION_ID_SHAPE = /^\d{1,16}$/;
// Same character rule the API's order-number classifier uses (#3093).
const ORDER_NUMBER_SHAPE = /^[A-Za-z0-9._/-]+$/;

function looksLikeOrderNumber(value: string): boolean {
  const token = value.trim();
  if (token.length < 4 || token.length > 64) return false;
  if (!ORDER_NUMBER_SHAPE.test(token)) return false;
  if (!/\d/.test(token)) return false;
  return !/^\d{4}-\d{2}-\d{2}/.test(token);
}

/** The key the ingest would stamp from `adv_sub2` for mock partner rows. */
export function mockOrderNumberKey(
  row: MockUniversalSearchConversion,
): string | null {
  const raw = typeof row.adv_sub2 === "string" ? row.adv_sub2.trim() : "";
  if (!raw || !looksLikeOrderNumber(raw)) return null;
  return raw.toUpperCase();
}

function maskEmail(local: string): string {
  const head = local.slice(0, 1) || "m";
  return `${head}***@example.com`;
}

function compensationFor(
  memberId: string,
  orderNumber: string | undefined,
  offerName: string | undefined,
): MockCompensation {
  // Stable id so a remount does not invent a new row; never a real ObjectId.
  const suffix = (orderNumber ?? memberId).replace(/[^A-Za-z0-9]/g, "");
  return {
    _id: `mock-comp-${suffix}`.slice(0, 36),
    amount: 50,
    currency: "THB",
    created_at: "2026-10-20T00:00:00.000Z",
    order_partner: "involve",
    shop_offer_id: 520,
    shop_name: offerName,
    order_number: orderNumber,
  };
}

function toConversion(row: MockUniversalSearchConversion): MockConversionHit {
  const key = mockOrderNumberKey(row);
  return {
    conversion_id: String(row.conversion_id),
    offer_name: row.offer_name,
    status: row.conversion_status,
    order_number: key ?? undefined,
    market:
      typeof row.adv_sub3 === "string" && row.adv_sub3.trim()
        ? row.adv_sub3.trim().toUpperCase()
        : undefined,
  };
}

function chainFor(
  row: MockUniversalSearchConversion,
  matchedBy: MatchKind[],
): MockChain {
  const memberId =
    typeof row.aff_sub1 === "string" && row.aff_sub1.trim()
      ? row.aff_sub1.trim()
      : null;
  const conversion = toConversion(row);
  return {
    member: memberId
      ? {
          _id: memberId,
          username: memberId,
          email: maskEmail(memberId),
          mobile: "***0000",
        }
      : null,
    member_missing: false,
    matched_by: matchedBy,
    conversions: [conversion],
    claims: [],
    taps: [],
    payouts: [],
    // #4292 LOW: the mock linked chain always carries compensations.
    compensations: memberId
      ? [compensationFor(memberId, conversion.order_number, row.offer_name)]
      : [],
  };
}

function emptyResult(query: string, searched_as: QueryKind[]): MockSearchBody {
  return {
    query,
    searched_as,
    chains: [],
    truncated: false,
    taps_unavailable: false,
    claims_unavailable: false,
    compensations_unavailable: false,
    compensations_hidden: false,
  };
}

/** The body keys `UniversalSearchBodyDto` declares; the API refuses any other. */
const BODY_KEYS = new Set(["q", "limit"]);

/**
 * #5862 review L4: `POST /admin/universal-search` refuses the bodies the API
 * refuses before its service runs: the global ValidationPipe (whitelist +
 * forbidNonWhitelisted) and `UniversalSearchBodyDto` (`q` a string of at most
 * 120 characters; `limit`, when sent, a whole number of 1 or more). The
 * answer is the API's 400 envelope (`SanitisedExceptionFilter`): the
 * class-validator messages joined by ", ", with `timestamp` and `path`.
 * `null` when the body passes.
 */
export function mockUniversalSearchBodyRefusal(
  body: unknown,
): MockResult | null {
  const record =
    typeof body === "object" && body !== null && !Array.isArray(body)
      ? (body as Record<string, unknown>)
      : {};
  const messages = Object.keys(record)
    .filter((key) => !BODY_KEYS.has(key))
    .map((key) => `property ${key} should not exist`);
  const { q, limit } = record;
  if (typeof q !== "string" || q.length > QUERY_MAX) {
    messages.push(`q must be shorter than or equal to ${QUERY_MAX} characters`);
  }
  if (typeof q !== "string") messages.push("q must be a string");
  if (limit !== undefined && limit !== null) {
    if (typeof limit !== "number" || !(limit >= 1)) {
      messages.push("limit must not be less than 1");
    }
    if (!Number.isInteger(limit)) {
      messages.push("limit must be an integer number");
    }
  }
  if (messages.length === 0) return null;
  return err(400, {
    statusCode: 400,
    message: messages.join(", "),
    timestamp: new Date().toISOString(),
    path: "/admin/universal-search",
  });
}

/**
 * Build the mock universal-search response for one query against the mock
 * partner-record catalog.
 */
export function mockUniversalSearch(
  rawQuery: string,
  conversions: readonly MockUniversalSearchConversion[],
): MockResult {
  const query = rawQuery.trim();
  if (!query || query.length > QUERY_MAX) {
    return err(400, { message: "The search you provided is not valid." });
  }

  const isId =
    CONVERSION_ID_SHAPE.test(query) && Number.isSafeInteger(Number(query));
  const isOrder = looksLikeOrderNumber(query);
  const searched_as: QueryKind[] = [];
  if (isId) searched_as.push("partner_record");
  if (isOrder) searched_as.push("order_number");
  if (searched_as.length === 0) {
    return ok(emptyResult(query, []));
  }

  const chains: MockChain[] = [];
  const seen = new Set<string>();

  if (isId) {
    for (const row of conversions) {
      if (String(row.conversion_id) !== query) continue;
      const key = String(row.conversion_id);
      if (seen.has(key)) continue;
      seen.add(key);
      chains.push(chainFor(row, ["partner_record"]));
      if (chains.length >= RESULT_LIMIT) break;
    }
  }

  if (isOrder && chains.length < RESULT_LIMIT) {
    const want = query.toUpperCase();
    for (const row of conversions) {
      const key = mockOrderNumberKey(row);
      if (key !== want) continue;
      const id = String(row.conversion_id);
      if (seen.has(id)) continue;
      seen.add(id);
      chains.push(chainFor(row, ["order_key"]));
      if (chains.length >= RESULT_LIMIT) break;
    }
  }

  const body: MockSearchBody = {
    query,
    searched_as,
    chains,
    truncated: false,
    taps_unavailable: false,
    claims_unavailable: false,
    compensations_unavailable: false,
    compensations_hidden: false,
  };
  return ok(body);
}
