import type {
  HeldConversionList,
  HeldConversionRow,
} from "@/lib/api/moneyOperationsApi";

/**
 * Held conversions as GET /admin/money-operations/held-conversions sends them
 * (#2889), for page 17's tests and the mock's `held-conversions:board` state
 * (#4202). Rows 90411, 90418, 90452 and 90467 match mockApiCore's own list in
 * shop, payout, reason, click proof and release.
 */
export function heldRow(
  overrides: Partial<HeldConversionRow> = {},
): HeldConversionRow {
  return {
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
    ...overrides,
  };
}

/** The boards' ten rows in the server's order (oldest held first). */
export const BOARD_ROWS: readonly HeldConversionRow[] = [
  heldRow({
    conversion_id: "90401",
    member_ref: "...7c1d03",
    payout: "1290.00",
    held_since: "2026-10-12T02:00:00.000Z",
  }),
  heldRow({ conversion_id: "90411" }),
  heldRow({
    conversion_id: "90418",
    offer_id: 1102,
    offer_name: "Lazada TH",
    member_ref: "...b83e10",
    payout: "96.20",
    held_since: "2026-10-22T05:30:00.000Z",
  }),
  heldRow({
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
  }),
  heldRow({
    conversion_id: "90452",
    offer_id: 1301,
    offer_name: "Agoda",
    member_ref: "...d2e7b5",
    payout: "141.00",
    held_since: "2026-10-26T09:00:00.000Z",
  }),
  heldRow({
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
  }),
  heldRow({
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
  }),
  heldRow({
    conversion_id: "90467",
    offer_id: 1501,
    offer_name: "Klook",
    member_ref: "...3b7d6f",
    payout: "47.00",
    held_since: "2026-10-29T12:05:00.000Z",
  }),
  heldRow({
    conversion_id: "90488",
    offer_id: 1402,
    offer_name: "JD Central",
    member_ref: "...e41c27",
    payout: "75.25",
    flag_reason: "unconfirmed_first_approval",
    evidence: "same_brand_other_offer",
    held_since: "2026-10-30T13:30:00.000Z",
  }),
  heldRow({
    conversion_id: "90480",
    offer_id: 1601,
    offer_name: "Booking.com",
    member_ref: "...8d0a54",
    payout: "18.50",
    currency: "USD",
    awaiting_fx: true,
    held_since: "2026-10-31T14:50:00.000Z",
    release: { possible: false, restores_to: null, refusal: "fx_pending" },
  }),
];

/** The list answer for BOARD_ROWS; mockHeldConversions.test.ts checks the totals. */
export const boardList: HeldConversionList = {
  rows: [...BOARD_ROWS],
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
};

/** Nothing held: the shape the server sends for zero rows. */
export const emptyList: HeldConversionList = {
  rows: [],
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
};
