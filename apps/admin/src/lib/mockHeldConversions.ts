/**
 * Admin mock for Held conversions, redesign page 17 (#4202). Fixture-only;
 * `/api/backend` (the real API) never reaches this module.
 *
 * Switch only. GET /admin/money-operations/held-conversions answers from here
 * only when NEXT_PUBLIC_ADMIN_V2_MOCK names `held-conversions`; otherwise this
 * returns null and mockApiCore's own four-row list answers, which the Platform
 * dashboard reads and mockApiCore.test.ts pins (THB only).
 *
 * NEXT_PUBLIC_ADMIN_V2_MOCK is a comma list of <key>:<state>, read on every
 * request. States for `held-conversions`:
 *   board    the boards' ten rows: three reasons, a kept row, a partner-rejected
 *            row and a USD row waiting for the day's exchange rate (1A, 1C)
 *   empty    nothing held (1E)
 *   error    500 in the API's envelope (1F)
 *   refused  403 in the API's envelope, with the API's HQ-only words
 * "*" applies empty, error and refused; an exact key wins over "*". Unknown
 * states are ignored. Example:
 *   NEXT_PUBLIC_ADMIN_V2_MOCK="held-conversions:board" npm run dev
 */
// The boards' data lives here, not in the page's fixtures, so this module
// imports nothing: mockApiCore imports it, and every lib/api module imports
// the axios client, which imports mockApiCore (no-circular-deps.test.ts).
// redesign/held/heldFixtures.ts types every value below against
// moneyOperationsApi at compile time.

/** A held row as the API sends it; each board row overrides some fields. */
export const HELD_ROW_DEFAULTS = {
  conversion_id: "90411",
  offer_id: 1101,
  offer_name: "Shopee TH",
  member_ref: "...4f2a91",
  market: "TH",
  payout: "128.40",
  currency: "THB",
  flag_reason: "unmatched_attribution",
  awaiting_fx: false,
  held_since: "2026-10-20T03:15:00.000Z",
  evidence: "same_offer",
  open_hold: true,
  original_conversion_status: "approved",
  release: { possible: true, restores_to: "approved", refusal: null },
  release_refused_reason: null,
  kept: null,
} as const;

/** The boards' ten rows in the server's order (oldest held first). */
export const HELD_BOARD_ROW_OVERRIDES = [
  {
    conversion_id: "90401",
    member_ref: "...7c1d03",
    payout: "1290.00",
    held_since: "2026-10-12T02:00:00.000Z",
  },
  { conversion_id: "90411" },
  {
    conversion_id: "90418",
    offer_id: 1102,
    offer_name: "Lazada TH",
    member_ref: "...b83e10",
    payout: "96.20",
    held_since: "2026-10-22T05:30:00.000Z",
  },
  {
    conversion_id: "90433",
    offer_id: 1201,
    offer_name: "Trip.com",
    member_ref: "...19af4c",
    payout: "312.75",
    flag_reason: "unconfirmed_first_approval",
    held_since: "2026-10-24T07:45:00.000Z",
    original_conversion_status: "rejected",
    release: {
      possible: false,
      restores_to: null,
      refusal: "original_status_not_releasable",
    },
  },
  {
    conversion_id: "90452",
    offer_id: 1301,
    offer_name: "Agoda",
    member_ref: "...d2e7b5",
    payout: "141.00",
    held_since: "2026-10-26T09:00:00.000Z",
  },
  {
    conversion_id: "90455",
    offer_id: 1102,
    offer_name: "Lazada TH",
    member_ref: "...60c9e2",
    payout: "64.00",
    evidence: "no_deeplink",
    held_since: "2026-10-27T10:20:00.000Z",
    kept: {
      at: "2026-10-30T04:10:00.000Z",
      by: "ploy.k",
      note: "Asked the partner for the order export",
    },
  },
  {
    conversion_id: "90472",
    offer_id: 1401,
    offer_name: "Central Online",
    member_ref: "...a5f318",
    payout: "210.00",
    flag_reason: "predates_mint",
    evidence: "other_brand_only",
    held_since: "2026-10-28T11:40:00.000Z",
    original_conversion_status: "pending",
    release: { possible: true, restores_to: "pending", refusal: null },
  },
  {
    conversion_id: "90467",
    offer_id: 1501,
    offer_name: "Klook",
    member_ref: "...3b7d6f",
    payout: "47.00",
    held_since: "2026-10-29T12:05:00.000Z",
  },
  {
    conversion_id: "90488",
    offer_id: 1402,
    offer_name: "JD Central",
    member_ref: "...e41c27",
    payout: "75.25",
    flag_reason: "unconfirmed_first_approval",
    evidence: "same_brand_other_offer",
    held_since: "2026-10-30T13:30:00.000Z",
  },
  {
    conversion_id: "90480",
    offer_id: 1601,
    offer_name: "Booking.com",
    member_ref: "...8d0a54",
    payout: "18.50",
    currency: "USD",
    awaiting_fx: true,
    held_since: "2026-10-31T14:50:00.000Z",
    release: { possible: false, restores_to: null, refusal: "fx_pending" },
  },
] as const;

/** The list answer's totals for the ten board rows. */
export const HELD_BOARD_SUMMARY = {
  total: 10,
  truncated: false,
  evidence: {
    same_offer: 7,
    same_brand_other_offer: 1,
    other_brand_only: 1,
    no_deeplink: 1,
    no_user: 0,
  },
  by_reason: {
    unmatched_attribution: 7,
    predates_mint: 1,
    unconfirmed_first_approval: 2,
  },
  payout_by_currency: { THB: "2364.60", USD: "18.50" },
} as const;

/** Nothing held: the totals the server sends for zero rows. */
export const HELD_EMPTY_SUMMARY = {
  total: 0,
  truncated: false,
  evidence: {
    same_offer: 0,
    same_brand_other_offer: 0,
    other_brand_only: 0,
    no_deeplink: 0,
    no_user: 0,
  },
  by_reason: {
    unmatched_attribution: 0,
    predates_mint: 0,
    unconfirmed_first_approval: 0,
  },
  payout_by_currency: {},
} as const;

function heldListBody(state: "board" | "empty") {
  if (state === "empty") return { ...HELD_EMPTY_SUMMARY, rows: [] };
  return {
    ...HELD_BOARD_SUMMARY,
    rows: HELD_BOARD_ROW_OVERRIDES.map((row) => ({
      ...HELD_ROW_DEFAULTS,
      ...row,
    })),
  };
}

type MockApiInput = {
  method: string;
  path: string[];
  searchParams: URLSearchParams;
  body: unknown | undefined;
  role?: string;
};

type MockApiResult = { status: number; body: unknown };

type HeldState = "board" | "empty" | "error" | "refused";

const KEY = "held-conversions";
const ROUTE = "admin/money-operations/held-conversions";
/** The API's words (AdminMoneyOperationsService, MONEY_OPERATIONS_HQ_ONLY). */
const HQ_ONLY = "Money and attribution decisions are HQ-only.";

function stateFor(): HeldState | null {
  const states = new Map<string, string>();
  for (const pair of (process.env.NEXT_PUBLIC_ADMIN_V2_MOCK ?? "").split(",")) {
    const [name = "", state = ""] = pair.split(":").map((part) => part.trim());
    if (name) states.set(name, state);
  }
  const exact = states.get(KEY);
  if (
    exact === "board" ||
    exact === "empty" ||
    exact === "error" ||
    exact === "refused"
  ) {
    return exact;
  }
  const any = states.get("*");
  if (any === "empty" || any === "error" || any === "refused") return any;
  return null;
}

/** The API's error envelope (SanitisedExceptionFilter): four keys, one message. */
function envelope(statusCode: number, message: string) {
  return {
    statusCode,
    message,
    timestamp: new Date().toISOString(),
    path: `/${ROUTE}`,
  };
}

/** Answers the held list in the drawn states; null for every other request. */
export function tryMockHeldConversionsRequest(
  input: MockApiInput,
): MockApiResult | null {
  if (input.method.toUpperCase() !== "GET") return null;
  if (input.path.join("/") !== ROUTE) return null;
  const state = stateFor();
  if (state === null) return null;
  if (state === "error") {
    return { status: 500, body: envelope(500, "Internal server error") };
  }
  if (state === "refused") {
    return { status: 403, body: envelope(403, HQ_ONLY) };
  }
  return {
    status: 200,
    body: heldListBody(state === "empty" ? "empty" : "board"),
  };
}
