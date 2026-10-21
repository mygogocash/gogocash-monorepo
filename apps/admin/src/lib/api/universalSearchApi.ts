import client from "@/lib/axios/client";

/**
 * #3132 — one admin search box (`GET /admin/universal-search?q=`): a member,
 * a partner record, a claim, a tap or a payout, and everything linked to it,
 * grouped by member. The API masks member email and phone; this client never
 * receives the full values.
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
  "member" | "partner_record" | "claim" | "order_number" | "tap" | "payout";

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
  amount_net?: number;
  currency?: string;
  market?: string;
  created_at?: string;
};

export type UniversalSearchChain = {
  member: UniversalSearchMember | null;
  member_missing: boolean;
  matched_by: UniversalSearchMatchKind[];
  conversions: UniversalSearchConversion[];
  claims: UniversalSearchClaim[];
  taps: UniversalSearchTap[];
  payouts: UniversalSearchPayout[];
};

export type UniversalSearchResult = {
  query: string;
  searched_as: UniversalSearchQueryKind[];
  chains: UniversalSearchChain[];
  truncated: boolean;
  taps_unavailable: boolean;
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
];

export function emptyUniversalSearchResult(query = ""): UniversalSearchResult {
  return {
    query,
    searched_as: [],
    chains: [],
    truncated: false,
    taps_unavailable: false,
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
    amount_net: asNumber(value.amount_net),
    currency: asString(value.currency),
    market: asString(value.market),
    created_at: asString(value.created_at),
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
  };
}

export async function universalSearch(
  q: string,
  options?: { limit?: number },
): Promise<UniversalSearchResult> {
  const search = q.trim();
  if (!search) return emptyUniversalSearchResult();
  const params = new URLSearchParams({ q: search });
  if (options?.limit) params.set("limit", String(options.limit));
  const { data } = await client.get<unknown>(
    `/admin/universal-search?${params.toString()}`,
  );
  const body = isRecord(data) ? data : {};
  return {
    query: asString(body.query) ?? search,
    searched_as: oneOf(body.searched_as, QUERY_KINDS),
    chains: listOf(body.chains, mapChain),
    truncated: body.truncated === true,
    taps_unavailable: body.taps_unavailable === true,
  };
}

/** True when the search found at least one linked record. */
export function hasUniversalResults(
  result: UniversalSearchResult | null | undefined,
): boolean {
  return Boolean(result && result.chains.length > 0);
}
