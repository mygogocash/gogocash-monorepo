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

export type HeldConversionRow = {
  conversion_id: string | number;
  offer_id: number | null;
  offer_name: string | null;
  member_ref: string;
  market: string | null;
  payout: string | null;
  currency: string | null;
  held_since: string | null;
  evidence: EvidenceBucket;
  open_hold: boolean;
  /** Machine quarantine reason — distinguishes Release-eligible holds (#3095). */
  flag_reason: string | null;
  original_conversion_status: string | null;
  release: {
    possible: boolean;
    restores_to: string | null;
    refusal: string | null;
  };
  release_refused_reason: string | null;
  kept: { at: string; by: string | null; note: string | null } | null;
};

export type HeldConversionList = {
  rows: HeldConversionRow[];
  total: number;
  truncated: boolean;
  evidence: Record<EvidenceBucket, number>;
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
  enabled: boolean;
  note: string;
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
): Promise<ApplyResult> {
  const res = await client.post<ApplyResult>(
    `${BASE}/involve-refresh/apply`,
    body,
  );
  return res.data;
}

/** "THB 12.3456 · USD 7" — the server's exact strings, joined, never summed. */
export function formatAmounts(amounts: MoneyAmounts | undefined): string {
  const entries = Object.entries(amounts ?? {});
  if (entries.length === 0) return "—";
  return entries
    .map(([currency, amount]) => `${currency} ${amount}`)
    .join(" · ");
}
