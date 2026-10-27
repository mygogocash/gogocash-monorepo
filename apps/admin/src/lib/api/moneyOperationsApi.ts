import client from "@/lib/axios/client";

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
 */
export type HeldReleaseRefusal =
  | "already_released"
  | "not_quarantined"
  | "fx_pending"
  | "wrong_flag_reason"
  | "original_status_missing"
  | "original_status_not_releasable"
  | "integrity_hold"
  | "refused_earlier";

export type HeldConversionRow = {
  conversion_id: string | number;
  offer_id: number | null;
  offer_name: string | null;
  member_ref: string;
  market: string | null;
  payout: string | null;
  currency: string | null;
  flag_reason: HeldReason | string | null;
  awaiting_fx: boolean;
  held_since: string | null;
  evidence: EvidenceBucket;
  open_hold: boolean;
  original_conversion_status: string | null;
  release: {
    possible: boolean;
    restores_to: string | null;
    refusal: HeldReleaseRefusal | null;
  };
  release_refused_reason: string | null;
  kept: { at: string; by: string | null; note: string | null } | null;
};

export type HeldConversionList = {
  rows: HeldConversionRow[];
  total: number;
  truncated: boolean;
  evidence: Record<EvidenceBucket, number>;
  by_reason: Record<string, number>;
  payout_by_currency: MoneyAmounts;
};

export type HeldConversionPreview = HeldConversionRow & {
  keep: { possible: boolean; effect: string };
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
  newly_approved: { count: number; payout_by_currency: MoneyAmounts };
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

const BASE = "/admin/money-operations";

/** A fresh id for one confirm attempt; resent only when no answer came back. */
export function newIdempotencyKey(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 14)}-${Math.random().toString(36).slice(2, 14)}`;
}

export async function listHeldConversions(): Promise<HeldConversionList> {
  const res = await client.get<HeldConversionList>(`${BASE}/held-conversions`);
  return res.data;
}

export async function previewHeldConversion(
  conversionId: string,
): Promise<Preview<HeldConversionPreview>> {
  const res = await client.post<Preview<HeldConversionPreview>>(
    `${BASE}/held-conversions/preview`,
    { conversion_id: conversionId },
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
