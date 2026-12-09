import type { AdminV2MemberName } from "@gogocash/contracts";

import client from "@/lib/axios/client";
import { cryptoRandomBase36 } from "@/lib/securityPrimitives";

/**
 * Admin money operations (#2889): held conversions, contested MyCashback
 * ownership, and Involve "Refresh from partner". Every write is
 * preview → confirm → apply; the server refuses an apply that names no fresh
 * preview, and replays (never repeats) a request sent twice with the same
 * `idempotency_key`. Amounts arrive as exact decimal strings — never do
 * arithmetic on them in the browser.
 */

export type MoneyAmounts = Record<string, string>;

export type ConfirmFields = {
  reason: string;
  confirm: true;
  preview_token: string;
  idempotency_key: string;
};

export type Preview<TSummary> = {
  preview_token?: string;
  expires_at?: string;
  summary: TSummary;
};

export type ApplyResult = Record<string, unknown> & {
  operation_status: "completed" | "refused";
  replayed: boolean;
};

export type EvidenceBucket =
  | "same_offer"
  | "same_brand_other_offer"
  | "other_brand_only"
  | "no_deeplink"
  | "no_user";

/**
 * The holds the reviewed release accepts (mirror of the API's
 * `RELEASABLE_QUARANTINE_REASONS`, also in `@/lib/conversionStatus`).
 */
export type HeldReason =
  "unmatched_attribution" | "predates_mint" | "unconfirmed_first_approval";

/**
 * Why Release is not offered, in the order the server's reviewed release
 * checks. `fx_pending`: the row is still waiting for an exchange rate.
 * `click_proof_unread` (#5185, founder decision 7 Nov 2026), checked after
 * the others and sent by the preview only: the server could not read the
 * row's click proof this time, so Release stays off until a new preview
 * reads it; the decide refuses a Release on that preview with the same code.
 */
export type HeldReleaseRefusal =
  | "already_released"
  | "not_quarantined"
  | "fx_pending"
  | "wrong_flag_reason"
  | "original_status_missing"
  | "original_status_not_releasable"
  | "integrity_hold"
  | "programme_hold"
  | "refused_earlier"
  | "click_proof_unread";

/**
 * #5185: board 1B's click proof for a held row, sent only on request
 * (`include_review`). Both counts take the member's clicks in the
 * `window_days` (30) up to the earlier of the order time and the row's first
 * ingest (`held_since`), so a late Involve time cannot count taps made after
 * the order reached us: on this shop (the member's links the
 * hold itself accepts for the order: its network, merchant and offer, and an
 * Involve card's relinked identity) and on every other link of the member. A
 * count is null when the order date cannot be read. `first_link_at` is the
 * date the "Order dated before the member's first link" hold compares with;
 * null when the member has no link for this shop.
 */
export type HeldClickProof = {
  window_days: number;
  this_shop_clicks: number | null;
  other_clicks: number | null;
  first_link_at: string | null;
};

export type HeldConversionRow = {
  conversion_id: string | number;
  offer_id: number | null;
  offer_name: string | null;
  member_ref: string;
  /**
   * #5185, only when the list or the preview was asked with `include_review`
   * (page 17): the member the click proof reads, 24 hex in lower case; null
   * when the row names no member. The classic panel never asks, so it gets
   * only the masked `member_ref`.
   */
  user_id?: string | null;
  /** #5185, with `include_review` only: D3's name, the username or none. */
  memberName?: AdminV2MemberName;
  market: string | null;
  payout: string | null;
  currency: string | null;
  flag_reason: HeldReason | string | null;
  awaiting_fx: boolean;
  held_since: string | null;
  /**
   * #5185: the order date the partner sent (`datetime_conversion`), or null.
   * Absent from an API before #5370, which the page greys.
   */
  ordered_at?: string | null;
  /** #5185: the order's network; null means Involve, the schema's default. */
  source?: string | null;
  evidence: EvidenceBucket;
  /**
   * #5185, only with `include_review`: null when the row names no member
   * (`user_id` null too), or when the server could not read the member's
   * shop this time (`user_id` set; the list and the preview still answer).
   */
  click_proof?: HeldClickProof | null;
  open_hold: boolean;
  original_conversion_status: string | null;
  release: {
    possible: boolean;
    restores_to: string | null;
    refusal: HeldReleaseRefusal | null;
  };
  release_refused_reason: string | null;
  /**
   * Who kept the row and when, and the note it is kept on now. Since founder
   * option B (#5218 round 3) a second Keep changes only the note:
   * `note_updated` says who changed it last and when.
   */
  kept: {
    at: string;
    by: string | null;
    note: string | null;
    note_updated?: { by: string | null; at: string | null } | null;
  } | null;
};

export type HeldConversionList = {
  rows: HeldConversionRow[];
  total: number;
  truncated: boolean;
  evidence: Record<EvidenceBucket, number>;
  by_reason: Record<string, number>;
  payout_by_currency: MoneyAmounts;
};

/**
 * Why the server turns Keep off (#5218): the row is no longer an open hold.
 * `already_kept` is what an API before founder option B (#5218 round 3) sent
 * for a kept row.
 */
export type HeldKeepRefusal = "not_an_open_hold" | "already_kept";

export type HeldConversionPreview = HeldConversionRow & {
  keep: {
    possible: boolean;
    effect: string;
    /** Sent since #5218; an older API leaves it out. */
    refusal?: HeldKeepRefusal | null;
    /**
     * #5218 round 3 (founder option B): the row is already kept, so a Keep
     * changes only its note, which must differ from `current_note`.
     */
    note_only?: boolean;
    current_note?: string | null;
  };
};

export type StrandedAccount = {
  account_id: string;
  buyer_id: string | null;
  phone: string;
  email: string;
  balance_thb: string;
};

export type MyCashbackClaimant = {
  user_id: string;
  exists: boolean;
  mobile: string;
  email: string;
  joined_at: string | null;
  disabled: boolean;
  matches_account_contact: boolean;
  holds_this_account: boolean;
  holds_other_links: boolean;
  settled_withdrawals: number;
  settled_amount_by_currency: MoneyAmounts;
};

export type MyCashbackVerdict =
  | { ok: true; warnings: string[] }
  | { ok: false; refusal: string; message: string };

export type MyCashbackPreviewSummary = {
  account: {
    account_id: string;
    buyer_id: string | null;
    phone: string;
    email: string;
    balance_thb: string;
    owner_user_id: string | null;
  };
  claimants: MyCashbackClaimant[];
  apply_enabled: boolean;
  subject_user_id?: string;
  verdict?: MyCashbackVerdict;
};

/**
 * A count of conversions and their commission per currency, as exact decimal
 * strings. #5211 round 2: `payout_unknown`, sent only when above 0, counts
 * those whose commission the server could not read; none of it is in the
 * totals.
 */
export type CountAndCommission = {
  count: number;
  payout_by_currency: MoneyAmounts;
  payout_unknown?: number;
};

export type PartnerRefreshSummary = {
  cohort: string;
  range: { start_date: string; end_date: string };
  cohort_before: {
    total: number;
    pending: number;
    approved: number;
    rejected: number;
    held: number;
    verdict: string | null;
  };
  partner_rows: number;
  unchanged: number;
  new_rows: number;
  /**
   * #5211: the rows in `new_rows` by the status Involve gives them, before our
   * checks (the ingest may still hold some), each with its count and
   * commission per currency, the shape of `transitions`. A server before
   * #5211 PR 3 does not send it.
   */
  new_rows_by_status?: Record<string, CountAndCommission>;
  held_rows: number;
  /** Would move a final row back to open; the re-read never passes these on. */
  skipped_backwards: number;
  /** Final rows in a month older than the lookback; left alone. */
  skipped_final: number;
  /** #4157: rows never stored, in a month before the floor; not imported. */
  skipped_never_stored_before_floor?: number;
  /** #4157: the first month a never-stored row is imported, e.g. "2026-01". */
  never_stored_floor_cohort?: string;
  transitions: Record<
    string,
    { count: number; payout_by_currency: MoneyAmounts }
  >;
  newly_approved: CountAndCommission;
  samples: Array<{
    conversion_id: string;
    from: string;
    to: string;
    payout: string | null;
    currency: string | null;
  }>;
  in_lookback: boolean;
  pages_read: number;
  /** The preview stopped at its page cap; the apply reads further. */
  truncated: boolean;
  bounds: { preview_max_pages: number; apply_max_pages: number };
  enabled: boolean;
  note: string;
};

/** The answer of a month refresh, from the bounded forward-only re-read. */
export type PartnerRefreshResult = ApplyResult & {
  cohort?: string;
  ingested?: number;
  skipped_final?: number;
  skipped_backwards?: number;
  skipped_never_stored_before_floor?: number;
  never_stored_floor_cohort?: string;
  failed_rows?: number;
  truncated?: "page_cap" | "budget" | null;
  partner_read_failed?: boolean;
  deferred?: boolean;
  reason?: string;
};

/**
 * #3108 slice 3: the Unclaimed list and Attach member. The shapes mirror the
 * API's `listUnclaimedConversions`, `previewClaimAttach` and `claimAttach`.
 */

/** An open missing-order claim that names one of the order's numbers. */
export type ClaimRef = {
  claim_id: string;
  user_id: string;
  order_number: string;
  status: "pending" | "under_review" | "approved";
  programme: string | null;
  provider_offer_id: number | null;
  filed_at: string | null;
};

/** Why an Unclaimed row offers no Attach member, in the order the server checks. */
export type UnclaimedAttachBlock =
  | "not_involve"
  | "partner_rejected"
  | "partner_status_unknown"
  | "fx_pending"
  | "no_order_number"
  | "claims_unreadable"
  | "claims_conflict";

export type UnclaimedRow = {
  conversion_id: string;
  source: string | null;
  offer_id: number | null;
  offer_name: string | null;
  market: string | null;
  /** Exact decimal string from the API; never summed or rounded here. */
  payout: string | null;
  sale_amount: string | null;
  currency: string | null;
  /** The partner's own status word, as stored. */
  partner_status: string | null;
  /** ISO time of the order. */
  ordered_at: string | null;
  /** ISO time the stored row was created. */
  held_since: string | null;
  awaiting_fx: boolean;
  order_numbers: string[];
  claims: ClaimRef[];
  claimant_ids: string[];
  attach_block: UnclaimedAttachBlock | null;
};

export type UnclaimedList = {
  rows: UnclaimedRow[];
  page: number;
  limit: number;
  total: number;
  /** False when the claims could not be read; Attach member is then off. */
  claims_complete: boolean;
  /** Payout totals for the rows on this page only. */
  payout_by_currency: MoneyAmounts;
};

/** The claim fence's refusals (#3108 slice 3), checked in this order. */
type ClaimFenceRefusal =
  | "no_order_number"
  | "order_number_not_on_order"
  | "claims_unreadable"
  | "claims_conflict"
  | "claimed_by_other_member";

/** Every refusal claim-attach can give: the ingest's (#3103) and the fence's. */
export type ClaimAttachRefusal =
  | "reviewer_required"
  | "reason_required"
  | "idempotency_key_required"
  | "user_id_invalid"
  | "lifecycle_unavailable"
  | "not_found"
  | "not_involve"
  | "ambiguous_conversion_id"
  | "already_attached"
  | "already_attached_other_user"
  | "not_quarantined"
  | "wrong_flag_reason"
  | "already_has_member"
  | "already_paid"
  | "fx_pending"
  | "other_hold_recorded"
  | "original_status_missing"
  | "original_status_not_releasable"
  | "integrity_hold"
  | "programme_hold"
  | "user_not_found"
  | "user_disabled"
  | "user_deletion_pending"
  | "preview_stale"
  | "lifecycle_quarantined"
  | "lifecycle_rejected"
  | "order_compensated"
  | ClaimFenceRefusal;

/** The request a claim-attach preview and its apply are bound to. */
export type ClaimAttachBody = {
  conversion_id: string;
  user_id: string;
  order_id: string;
};

type ClaimAttachSnapshot = {
  conversion_status: string | null;
  flag_reason: string | null;
  flagged: boolean;
  user_id: string | null;
  attribution_source: string | null;
  market: string | null;
};

type ClaimAttachEvidence = {
  offer_id: number | null;
  offer_name: string | null;
  currency: string | null;
  /** The stored amounts, unformatted. The screen shows `payout` and `sale_amount`. */
  sale_amount: unknown;
  payout: unknown;
  datetime_conversion: string | null;
  merchant_order_refs: string[];
};

/**
 * A claim-attach preview's summary. A refusal carries no preview token; an
 * attachable preview carries the change the apply would make.
 */
export type ClaimAttachSummary =
  | (ClaimAttachBody & {
      attachable: false;
      refusal: ClaimAttachRefusal;
      attached_user_id?: string;
      original_status?: string;
      order_numbers?: string[];
      claims?: ClaimRef[];
    })
  | (ClaimAttachBody & {
      attachable: true;
      restored_status: string;
      evidence: ClaimAttachEvidence;
      before: ClaimAttachSnapshot;
      after: ClaimAttachSnapshot;
      payout: string;
      sale_amount: string | null;
      order_numbers: string[];
      claims: ClaimRef[];
      evidence_kind: "member_claim" | "no_claim";
    });

const BASE = "/admin/money-operations";

/** A fresh id for one confirm attempt; resent only when no answer came back. */
export function newIdempotencyKey(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }
  return `${Date.now().toString(36)}-${cryptoRandomBase36(12)}-${cryptoRandomBase36(12)}`;
}

export async function listHeldConversions(): Promise<HeldConversionList> {
  const res = await client.get<HeldConversionList>(`${BASE}/held-conversions`);
  return res.data;
}

/**
 * Page 17's held list (#5185): the same rows plus each row's member, D3 name
 * and click proof (`include_review=true`). The classic panel and the
 * dashboard keep `listHeldConversions` and never ask. A function of its own,
 * not an option: the classic panel passes `listHeldConversions` itself as a
 * `queryFn`, which TanStack calls with its query context.
 */
export async function listHeldConversionsForReview(): Promise<HeldConversionList> {
  const res = await client.get<HeldConversionList>(`${BASE}/held-conversions`, {
    params: { include_review: true },
  });
  return res.data;
}

/**
 * The held preview. Page 17 sets `includeReview` (#5185), so the summary
 * carries the member, D3's name and the click proof its panel draws; the
 * classic panel sets nothing and sends `{ conversion_id }` as before.
 */
export async function previewHeldConversion(
  conversionId: string,
  { includeReview = false }: { includeReview?: boolean } = {},
): Promise<Preview<HeldConversionPreview>> {
  const res = await client.post<Preview<HeldConversionPreview>>(
    `${BASE}/held-conversions/preview`,
    includeReview
      ? { conversion_id: conversionId, include_review: true }
      : { conversion_id: conversionId },
  );
  return res.data;
}

export async function decideHeldConversion(
  body: ConfirmFields & { conversion_id: string; decision: "release" | "keep" },
): Promise<ApplyResult> {
  const res = await client.post<ApplyResult>(
    `${BASE}/held-conversions/decide`,
    body,
  );
  return res.data;
}

export async function listUnclaimedConversions(
  params: { page?: number; limit?: number } = {},
): Promise<UnclaimedList> {
  const res = await client.get<UnclaimedList>(`${BASE}/unclaimed`, { params });
  return res.data;
}

export async function previewClaimAttach(
  body: ClaimAttachBody,
): Promise<Preview<ClaimAttachSummary>> {
  const res = await client.post<Preview<ClaimAttachSummary>>(
    `${BASE}/claim-attach/preview`,
    body,
  );
  return res.data;
}

export async function claimAttach(
  body: ConfirmFields & ClaimAttachBody,
): Promise<ApplyResult> {
  const res = await client.post<ApplyResult>(`${BASE}/claim-attach`, body);
  return res.data;
}

export async function listStrandedMyCashbackAccounts(): Promise<{
  rows: StrandedAccount[];
  total: number;
  truncated: boolean;
  total_thb: string;
}> {
  const res = await client.get(`${BASE}/mycashback/stranded`);
  return res.data;
}

export async function previewMyCashbackAdjudication(params: {
  account_id: string;
  user_id?: string;
}): Promise<Preview<MyCashbackPreviewSummary>> {
  const res = await client.post<Preview<MyCashbackPreviewSummary>>(
    `${BASE}/mycashback/preview`,
    params,
  );
  return res.data;
}

export async function adjudicateMyCashback(
  body: ConfirmFields & { account_id: string; user_id: string },
): Promise<ApplyResult> {
  const res = await client.post<ApplyResult>(
    `${BASE}/mycashback/adjudicate`,
    body,
  );
  return res.data;
}

export async function previewPartnerRefresh(
  cohort: string,
): Promise<Preview<PartnerRefreshSummary>> {
  const res = await client.post<Preview<PartnerRefreshSummary>>(
    `${BASE}/involve-refresh/preview`,
    { cohort },
  );
  return res.data;
}

export async function applyPartnerRefresh(
  body: ConfirmFields & { cohort: string },
): Promise<PartnerRefreshResult> {
  const res = await client.post<PartnerRefreshResult>(
    `${BASE}/involve-refresh/apply`,
    body,
  );
  return res.data;
}

/** One line for the toast: what the re-read did, including what it skipped. */
export function describeRefreshResult(result: PartnerRefreshResult): string {
  if (result.operation_status === "refused") {
    return `Not applied: ${result.reason ?? "refused"}.`;
  }
  const parts = [
    `${result.replayed ? "Already applied" : "Refreshed"}: ${String(result.ingested ?? 0)} rows passed on`,
  ];
  if (result.skipped_backwards) {
    parts.push(`${result.skipped_backwards} skipped (would move backwards)`);
  }
  if (result.skipped_final) {
    parts.push(`${result.skipped_final} final rows left alone`);
  }
  if (result.skipped_never_stored_before_floor) {
    parts.push(
      `${result.skipped_never_stored_before_floor} never-stored rows before ${result.never_stored_floor_cohort ?? "the floor month"} not imported`,
    );
  }
  if (result.failed_rows) {
    parts.push(`${result.failed_rows} rows failed and retry tonight`);
  }
  if (result.partner_read_failed) {
    parts.push("Involve could not be read; the nightly run retries");
  }
  if (result.truncated || result.deferred) {
    parts.push("stopped at the per-run limit; the nightly run continues");
  }
  return `${parts.join(" · ")}. Logged in activity.`;
}

/** "THB 12.3456 · USD 7" — the server's exact strings, joined, never summed. */
export function formatAmounts(amounts: MoneyAmounts | undefined): string {
  const entries = Object.entries(amounts ?? {});
  if (entries.length === 0) return "—";
  return entries
    .map(([currency, amount]) => `${currency} ${amount}`)
    .join(" · ");
}
