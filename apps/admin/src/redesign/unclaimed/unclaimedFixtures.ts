import type {
  ClaimAttachSummary,
  ClaimRef,
  Preview,
  UnclaimedList,
  UnclaimedRow,
} from "@/lib/api/moneyOperationsApi";

/** Test fixtures in the API's own shapes (listUnclaimedConversions, previewClaimAttach). */

export const MEMBER_A = "64b7f0c2a1e4d5f6a7b8c9d0";
export const MEMBER_B = "64b7f0c2a1e4d5f6a7b8c9d1";

/** Local noon, so the day reads the same in Bangkok, UTC and Los Angeles. */
export const ORDERED_AT = "2026-11-20T05:00:00.000Z";

export function claimRef(over: Partial<ClaimRef> = {}): ClaimRef {
  return {
    claim_id: "c1",
    user_id: MEMBER_A,
    order_number: "240915ABCD01",
    status: "pending",
    programme: "Shopee TH",
    provider_offer_id: 5030,
    filed_at: ORDERED_AT,
    ...over,
  };
}

export function unclaimedRow(over: Partial<UnclaimedRow> = {}): UnclaimedRow {
  return {
    conversion_id: "90501",
    source: "involve",
    offer_id: 5030,
    offer_name: "Shopee TH",
    market: "TH",
    payout: "42.10",
    sale_amount: "1290.00",
    currency: "THB",
    partner_status: "approved",
    ordered_at: ORDERED_AT,
    held_since: ORDERED_AT,
    awaiting_fx: false,
    order_numbers: ["240915ABCD01"],
    claims: [claimRef()],
    claimant_ids: [MEMBER_A],
    attach_block: null,
    ...over,
  };
}

export function unclaimedList(
  over: Partial<UnclaimedList> = {},
): UnclaimedList {
  const rows = over.rows ?? [
    unclaimedRow(),
    unclaimedRow({
      conversion_id: "90512",
      payout: "18.75",
      currency: "USD",
      partner_status: "pending",
      order_numbers: ["240918EFGH02", "240918EFGH03"],
      claims: [],
      claimant_ids: [],
    }),
    unclaimedRow({
      conversion_id: "90527",
      payout: "7.30",
      claims: [
        claimRef({ claim_id: "c2", user_id: MEMBER_A }),
        claimRef({ claim_id: "c3", user_id: MEMBER_B }),
      ],
      claimant_ids: [MEMBER_A, MEMBER_B],
      attach_block: "claims_conflict",
    }),
  ];
  return {
    rows,
    page: 1,
    limit: 50,
    total: rows.length,
    claims_complete: true,
    payout_by_currency: { THB: "49.40", USD: "18.75" },
    ...over,
  };
}

export function attachablePreview(
  over: { user_id?: string; order_id?: string; token?: string } = {},
): Preview<ClaimAttachSummary> {
  const user = over.user_id ?? MEMBER_A;
  const order = over.order_id ?? "240915ABCD01";
  return {
    preview_token: over.token ?? "pt-1",
    expires_at: "2026-11-20T05:15:00.000Z",
    summary: {
      conversion_id: "90501",
      user_id: user,
      order_id: order,
      attachable: true,
      restored_status: "approved",
      evidence: {
        offer_id: 5030,
        offer_name: "Shopee TH",
        currency: "THB",
        sale_amount: "1290.00",
        payout: "42.10",
        datetime_conversion: ORDERED_AT,
        merchant_order_refs: [order],
      },
      before: {
        conversion_status: "quarantined",
        flag_reason: "unattributed_link",
        flagged: true,
        user_id: null,
        attribution_source: null,
        market: null,
      },
      after: {
        conversion_status: "approved",
        flag_reason: null,
        flagged: false,
        user_id: user,
        attribution_source: "claim_attach",
        market: "TH",
      },
      payout: "42.10",
      sale_amount: "1290.00",
      order_numbers: [order],
      claims: [claimRef()],
      evidence_kind: "member_claim",
    },
  };
}

export function refusedPreview(
  refusal: "claimed_by_other_member" | "user_disabled" = "user_disabled",
): Preview<ClaimAttachSummary> {
  return {
    summary: {
      conversion_id: "90501",
      user_id: MEMBER_A,
      order_id: "240915ABCD01",
      attachable: false,
      refusal,
    },
  };
}
