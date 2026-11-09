/**
 * #4208: sample chains for Find linked records (redesign page 23), so the
 * local mock shows the two boards the general linked-search mock
 * (mockUniversalSearch.ts) cannot: a whole chain from click to payout (1A)
 * and a search where part of the chain could not be read (1E).
 *
 * Answers `POST /admin/universal-search` (and the older GET) for the two
 * sample queries below and
 * returns null for every other request, so mockUniversalSearch keeps
 * answering everything else. Sample data only: example.com emails, masked
 * contacts, ids that are no real record. Fixture-only; `/api/backend` (the
 * real API) never reaches this module.
 *
 * Types are local on purpose, as in mockUniversalSearch.ts: importing
 * `@/lib/api/universalSearchApi` would cycle through the axios client back
 * into mockApiCore.
 */

type MockApiInput = {
  method: string;
  path: string[];
  searchParams: URLSearchParams;
  body: unknown | undefined;
  role?: string;
};

type MockApiResult = { status: number; body: unknown };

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

type SampleChain = {
  member: {
    _id: string;
    username?: string;
    email?: string;
    mobile?: string;
    market?: string;
  } | null;
  member_missing: boolean;
  matched_by: MatchKind[];
  conversions: Array<{
    conversion_id: string;
    offer_name?: string;
    status?: string;
    order_number?: string;
    market?: string;
    datetime_conversion?: string;
    tap_id?: string;
  }>;
  claims: Array<{
    _id: string;
    order_id?: string;
    status?: string;
    offer_name?: string;
    purchase_date?: string;
    created_at?: string;
    partner_record_status?: string;
  }>;
  taps: Array<{
    _id: string;
    offer_id?: number;
    partner?: string;
    flow?: string;
    result?: string;
    occurred_at?: string;
  }>;
  payouts: Array<{
    _id: string;
    status?: string;
    amount_net?: number;
    currency?: string;
    market?: string;
    created_at?: string;
  }>;
  compensations: Array<{
    _id: string;
    amount?: number;
    currency?: string;
    created_at?: string;
    order_partner?: string;
    shop_offer_id?: number;
    shop_name?: string;
    order_number?: string;
  }>;
};

type SampleBody = {
  query: string;
  searched_as: QueryKind[];
  chains: SampleChain[];
  truncated: boolean;
  taps_unavailable: boolean;
  claims_unavailable: boolean;
  compensations_unavailable: boolean;
  compensations_hidden: boolean;
};

/** Board 1A: search this member ID for a whole chain, click to payout. */
export const LINKED_RECORDS_SAMPLE_MEMBER_ID = "66f1c2a9e4b07d3a1c5e8f20";

/** Board 1E: search this order number; its clicks and claims could not be read. */
export const LINKED_RECORDS_SAMPLE_PARTIAL_QUERY = "SHP-77310042";

export const LINKED_RECORDS_SAMPLE_1A: SampleBody = {
  query: LINKED_RECORDS_SAMPLE_MEMBER_ID,
  // A 24-hex value is looked up as all four id kinds (the API's classifier).
  searched_as: ["member_id", "claim_id", "tap_id", "payout_id"],
  chains: [
    {
      member: {
        _id: LINKED_RECORDS_SAMPLE_MEMBER_ID,
        username: "somchai.j",
        email: "s***@example.com",
        mobile: "***5678",
        market: "TH",
      },
      member_missing: false,
      matched_by: ["member"],
      taps: [
        {
          _id: "66f1c2a9e4b07d3a1c5e8f40",
          offer_id: 5031,
          partner: "involve",
          flow: "affiliate_tracking_link",
          result: "success",
          occurred_at: "2026-10-14T12:58:00.000Z",
        },
      ],
      conversions: [
        {
          conversion_id: "763322654",
          offer_name: "Shopee TH - CPS",
          status: "approved",
          order_number: "1234567890120001",
          market: "TH",
          datetime_conversion: "2026-10-14T13:20:00.000Z",
          tap_id: "66f1c2a9e4b07d3a1c5e8f40",
        },
      ],
      claims: [
        {
          _id: "66f1c2a9e4b07d3a1c5e8f01",
          order_id: "1234567890120001",
          status: "under_review",
          offer_name: "Shopee TH",
          purchase_date: "2026-10-14T00:00:00.000Z",
          created_at: "2026-10-14T13:41:00.000Z",
          partner_record_status: "approved",
        },
      ],
      compensations: [
        {
          _id: "66f1c2a9e4b07d3a1c5e8f70",
          amount: 50,
          currency: "THB",
          created_at: "2026-10-20T03:00:00.000Z",
          order_partner: "involve",
          shop_offer_id: 5031,
          shop_name: "Shopee TH",
          order_number: "1234567890120001",
        },
      ],
      payouts: [
        {
          _id: "66f1c2a9e4b07d3a1c5e8f60",
          status: "paid",
          amount_net: 1290,
          currency: "THB",
          market: "TH",
          created_at: "2026-10-28T09:15:00.000Z",
        },
      ],
    },
  ],
  truncated: false,
  taps_unavailable: false,
  claims_unavailable: false,
  compensations_unavailable: false,
  compensations_hidden: false,
};

export const LINKED_RECORDS_SAMPLE_1E: SampleBody = {
  query: LINKED_RECORDS_SAMPLE_PARTIAL_QUERY,
  searched_as: ["order_number"],
  chains: [
    {
      member: {
        _id: "66f1c2a9e4b07d3a1c5e8f21",
        username: "mali.t",
        email: "m***@example.com",
        mobile: "***9012",
        market: "TH",
      },
      member_missing: false,
      matched_by: ["order_key"],
      taps: [],
      conversions: [
        {
          conversion_id: "763322688",
          offer_name: "Shopee TH - CPS",
          status: "pending",
          order_number: LINKED_RECORDS_SAMPLE_PARTIAL_QUERY,
          market: "TH",
          datetime_conversion: "2026-10-30T07:05:00.000Z",
        },
      ],
      claims: [],
      compensations: [],
      payouts: [],
    },
  ],
  truncated: false,
  // The member tap read and a claims read failed: unknown, not none.
  taps_unavailable: true,
  claims_unavailable: true,
  compensations_unavailable: false,
  compensations_hidden: false,
};

/**
 * The search a linked-search request carries: the body's `q` on the POST the
 * admin sends (#5862 P-L4), or `?q=` on the older GET.
 */
function linkedSearchQueryOf(input: MockApiInput): string {
  if (input.method.toUpperCase() === "POST") {
    const q = (input.body as { q?: unknown } | null | undefined)?.q;
    return typeof q === "string" ? q.trim() : "";
  }
  return (input.searchParams.get("q") ?? "").trim();
}

export function tryMockLinkedRecordsRequest(
  input: MockApiInput,
): MockApiResult | null {
  const method = input.method.toUpperCase();
  if (method !== "GET" && method !== "POST") return null;
  if (input.path.join("/") !== "admin/universal-search") return null;
  const q = linkedSearchQueryOf(input);
  if (q.toLowerCase() === LINKED_RECORDS_SAMPLE_MEMBER_ID) {
    return { status: 200, body: LINKED_RECORDS_SAMPLE_1A };
  }
  if (q.toUpperCase() === LINKED_RECORDS_SAMPLE_PARTIAL_QUERY) {
    return { status: 200, body: LINKED_RECORDS_SAMPLE_1E };
  }
  return null;
}
