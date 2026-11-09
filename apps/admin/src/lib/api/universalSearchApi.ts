import client from "@/lib/axios/client";
import {
  isWithdrawRejectionCode,
  type WithdrawRejectionCode,
} from "@gogocash/contracts";

/**
 * #3132 — one admin search box (`POST /admin/universal-search`, the search in
 * the body): a member, a partner record, a claim, a tap or a payout, and
 * everything linked to it, grouped by member. The API masks member email and
 * phone; this client never receives the full values.
 *
 * #5862 P-L4: a POST, so this request carries a typed email or phone number in
 * its body, not in its address, where the Railway and Cloudflare request logs
 * would keep it. Only this request: the top search box's other reads
 * (`GET /user?search=`, the offers and withdrawals lists) still send the text
 * in their addresses. The API keeps `GET /admin/universal-search?q=` for
 * older admin builds during the rollout, so the API ships first.
 */

export type UniversalSearchQueryKind =
  | "member_id"
  | "email"
  | "phone"
  | "partner_record"
  | "claim_id"
  | "order_number"
  | "tap_id"
  | "payout_id";

export type UniversalSearchMatchKind =
  | "member"
  | "partner_record"
  | "claim"
  | "order_number"
  | "tap"
  | "payout"
  | "order_key";

export type UniversalSearchMember = {
  _id: string;
  username?: string;
  /** Masked by the API (`a***@domain`). */
  email?: string;
  /** Masked by the API (`***1234`). */
  mobile?: string;
  market?: string;
};

export type UniversalSearchConversion = {
  conversion_id: string;
  offer_name?: string;
  status?: string;
  order_number?: string;
  market?: string;
  datetime_conversion?: string;
  tap_id?: string;
};

export type UniversalSearchClaim = {
  _id: string;
  order_id?: string;
  status?: string;
  offer_name?: string;
  purchase_date?: string;
  created_at?: string;
  partner_record_status?: string;
};

export type UniversalSearchTap = {
  _id: string;
  offer_id?: number;
  partner?: string;
  flow?: string;
  result?: string;
  occurred_at?: string;
};

export type UniversalSearchPayout = {
  _id: string;
  status?: string;
  /** Why the system ended the payout, when it did (#3473). */
  rejection_code?: WithdrawRejectionCode;
  amount_net?: number;
  currency?: string;
  market?: string;
  created_at?: string;
};

/** A compensation: the eight fields the API returns, never the reason or admin fields. */
export type UniversalSearchCompensation = {
  _id: string;
  amount?: number;
  currency?: string;
  created_at?: string;
  order_partner?: string;
  shop_offer_id?: number;
  shop_name?: string;
  order_number?: string;
};

export type UniversalSearchChain = {
  member: UniversalSearchMember | null;
  member_missing: boolean;
  matched_by: UniversalSearchMatchKind[];
  conversions: UniversalSearchConversion[];
  claims: UniversalSearchClaim[];
  taps: UniversalSearchTap[];
  payouts: UniversalSearchPayout[];
  compensations: UniversalSearchCompensation[];
};

export type UniversalSearchResult = {
  query: string;
  searched_as: UniversalSearchQueryKind[];
  chains: UniversalSearchChain[];
  truncated: boolean;
  taps_unavailable: boolean;
  claims_unavailable: boolean;
  compensations_unavailable: boolean;
  compensations_hidden: boolean;
  /** #3132: the order-key read failed (its index is not built yet); order numbers then match on claims only. */
  order_key_unavailable?: true;
};

const QUERY_KINDS: readonly UniversalSearchQueryKind[] = [
  "member_id",
  "email",
  "phone",
  "partner_record",
  "claim_id",
  "order_number",
  "tap_id",
  "payout_id",
];

const MATCH_KINDS: readonly UniversalSearchMatchKind[] = [
  "member",
  "partner_record",
  "claim",
  "order_number",
  "tap",
  "payout",
  "order_key",
];

export function emptyUniversalSearchResult(query = ""): UniversalSearchResult {
  return {
    query,
    searched_as: [],
    chains: [],
    truncated: false,
    taps_unavailable: false,
    claims_unavailable: false,
    compensations_unavailable: false,
    compensations_hidden: false,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}

function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : undefined;
}

function listOf<T>(value: unknown, map: (row: unknown) => T | null): T[] {
  return (Array.isArray(value) ? value : [])
    .map(map)
    .filter((row): row is T => row !== null);
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[]): T[] {
  return Array.isArray(value)
    ? value.filter((item): item is T => allowed.includes(item as T))
    : [];
}

function mapMember(value: unknown): UniversalSearchMember | null {
  if (!isRecord(value) || typeof value._id !== "string") return null;
  return {
    _id: value._id,
    username: asString(value.username),
    email: asString(value.email),
    mobile: asString(value.mobile),
    market: asString(value.market),
  };
}

function mapConversion(value: unknown): UniversalSearchConversion | null {
  if (!isRecord(value)) return null;
  const id = value.conversion_id;
  if (typeof id !== "string" && typeof id !== "number") return null;
  return {
    conversion_id: String(id),
    offer_name: asString(value.offer_name),
    status: asString(value.status),
    order_number: asString(value.order_number),
    market: asString(value.market),
    datetime_conversion: asString(value.datetime_conversion),
    tap_id: asString(value.tap_id),
  };
}

function mapClaim(value: unknown): UniversalSearchClaim | null {
  if (!isRecord(value) || typeof value._id !== "string") return null;
  return {
    _id: value._id,
    order_id: asString(value.order_id),
    status: asString(value.status),
    offer_name: asString(value.offer_name),
    purchase_date: asString(value.purchase_date),
    created_at: asString(value.created_at),
    partner_record_status: asString(value.partner_record_status),
  };
}

function mapTap(value: unknown): UniversalSearchTap | null {
  if (!isRecord(value) || typeof value._id !== "string") return null;
  return {
    _id: value._id,
    offer_id: asNumber(value.offer_id),
    partner: asString(value.partner),
    flow: asString(value.flow),
    result: asString(value.result),
    occurred_at: asString(value.occurred_at),
  };
}

function mapPayout(value: unknown): UniversalSearchPayout | null {
  if (!isRecord(value) || typeof value._id !== "string") return null;
  return {
    _id: value._id,
    status: asString(value.status),
    rejection_code: isWithdrawRejectionCode(value.rejection_code)
      ? value.rejection_code
      : undefined,
    amount_net: asNumber(value.amount_net),
    currency: asString(value.currency),
    market: asString(value.market),
    created_at: asString(value.created_at),
  };
}

function mapCompensation(value: unknown): UniversalSearchCompensation | null {
  if (!isRecord(value) || typeof value._id !== "string") return null;
  return {
    _id: value._id,
    amount: asNumber(value.amount),
    currency: asString(value.currency),
    created_at: asString(value.created_at),
    order_partner: asString(value.order_partner),
    shop_offer_id: asNumber(value.shop_offer_id),
    shop_name: asString(value.shop_name),
    order_number: asString(value.order_number),
  };
}

function mapChain(value: unknown): UniversalSearchChain | null {
  if (!isRecord(value)) return null;
  return {
    member: mapMember(value.member),
    member_missing: value.member_missing === true,
    matched_by: oneOf(value.matched_by, MATCH_KINDS),
    conversions: listOf(value.conversions, mapConversion),
    claims: listOf(value.claims, mapClaim),
    taps: listOf(value.taps, mapTap),
    payouts: listOf(value.payouts, mapPayout),
    compensations: listOf(value.compensations, mapCompensation),
  };
}

export async function universalSearch(
  q: string,
  options?: { limit?: number },
): Promise<UniversalSearchResult> {
  const search = q.trim();
  if (!search) return emptyUniversalSearchResult();
  const request: { q: string; limit?: number } = { q: search };
  if (options?.limit) request.limit = options.limit;
  const { data } = await client.post<unknown>(
    "/admin/universal-search",
    request,
  );
  const body = isRecord(data) ? data : {};
  return {
    query: asString(body.query) ?? search,
    searched_as: oneOf(body.searched_as, QUERY_KINDS),
    chains: listOf(body.chains, mapChain),
    truncated: body.truncated === true,
    taps_unavailable: body.taps_unavailable === true,
    claims_unavailable: body.claims_unavailable === true,
    compensations_unavailable: body.compensations_unavailable === true,
    compensations_hidden: body.compensations_hidden === true,
    ...(body.order_key_unavailable === true
      ? { order_key_unavailable: true as const }
      : {}),
  };
}

/**
 * Whether the API could look this text up at all: a 24-hex id, `t_<id>`, an
 * email, a phone number, a partner record id or an order-number shape. The
 * header box skips the call (and its access-log row and rate budget) for
 * anything else, such as a brand name. The API applies the same shapes.
 */
export function isLinkedSearchQuery(raw: string): boolean {
  const q = raw.trim();
  if (!q || q.length > 120) return false;
  if (/^(t_)?[0-9a-f]{24}$/i.test(q)) return true;
  if (q.includes("@")) return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(q);
  const digits = q.replace(/\D/g, "").length;
  if (/^\+?[\d\s-]+$/.test(q) && digits >= 8 && digits <= 15) return true;
  if (/^\d{1,16}$/.test(q) && Number.isSafeInteger(Number(q))) return true;
  return (
    q.length >= 4 &&
    q.length <= 64 &&
    /^[A-Za-z0-9._/-]+$/.test(q) &&
    /\d/.test(q) &&
    !/^\d{4}-\d{2}-\d{2}/.test(q)
  );
}

/** True when the search found at least one linked record. */
export function hasUniversalResults(
  result: UniversalSearchResult | null | undefined,
): boolean {
  return Boolean(result && result.chains.length > 0);
}
