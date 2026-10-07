import client from "@/lib/axios/client";

/**
 * #3132 — one admin search across orders, partner records, claims and members
 * (`GET /admin/universal-search?q=`).
 */

export type UniversalSearchMatchKind =
  | "member"
  | "conversion_id"
  | "partner_record"
  | "order_number"
  | "order_key"
  | "claim"
  | "tap";

export type UniversalSearchMemberHit = {
  _id: string;
  email?: string;
  username?: string;
  mobile?: string;
  market?: string;
};

export type UniversalSearchConversionHit = {
  conversion_id: number | string;
  provider_conversion_id?: string;
  order_key?: string;
  offer_name?: string;
  conversion_status?: string;
  adv_sub1?: string;
  adv_sub2?: string;
  user_id?: string;
};

export type UniversalSearchClaimHit = {
  _id: string;
  order_id?: string;
  status?: string;
  user_id?: string;
  offer_name?: string;
};

export type UniversalSearchTapHit = {
  _id: string;
  tap_id?: string;
  user_id?: string;
  offer_id?: number;
  partner?: string;
  result?: string;
  occurred_at?: string;
};

export type UniversalSearchWithdrawHit = {
  _id: string;
  user_id?: string;
  status?: string;
  amount_net?: number;
  currency?: string;
};

export type UniversalSearchChain = {
  member: UniversalSearchMemberHit | null;
  conversions: UniversalSearchConversionHit[];
  claims: UniversalSearchClaimHit[];
  taps: UniversalSearchTapHit[];
  withdraws: UniversalSearchWithdrawHit[];
  matched_by: UniversalSearchMatchKind[];
};

export type UniversalSearchResult = {
  query: string;
  chains: UniversalSearchChain[];
  members: UniversalSearchMemberHit[];
  conversions: UniversalSearchConversionHit[];
  claims: UniversalSearchClaimHit[];
  taps: UniversalSearchTapHit[];
  withdraws: UniversalSearchWithdrawHit[];
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}

function mapMember(value: unknown): UniversalSearchMemberHit | null {
  if (!isRecord(value) || typeof value._id !== "string") return null;
  return {
    _id: value._id,
    email: asString(value.email),
    username: asString(value.username),
    mobile: asString(value.mobile),
    market: asString(value.market),
  };
}

function mapConversion(value: unknown): UniversalSearchConversionHit | null {
  if (!isRecord(value)) return null;
  if (
    typeof value.conversion_id !== "number" &&
    typeof value.conversion_id !== "string"
  ) {
    return null;
  }
  return {
    conversion_id: value.conversion_id,
    provider_conversion_id: asString(value.provider_conversion_id),
    order_key: asString(value.order_key),
    offer_name: asString(value.offer_name),
    conversion_status: asString(value.conversion_status),
    adv_sub1: asString(value.adv_sub1),
    adv_sub2: asString(value.adv_sub2),
    user_id: asString(value.user_id),
  };
}

function mapClaim(value: unknown): UniversalSearchClaimHit | null {
  if (!isRecord(value) || typeof value._id !== "string") return null;
  return {
    _id: value._id,
    order_id: asString(value.order_id),
    status: asString(value.status),
    user_id: asString(value.user_id),
    offer_name: asString(value.offer_name),
  };
}

function mapTap(value: unknown): UniversalSearchTapHit | null {
  if (!isRecord(value) || typeof value._id !== "string") return null;
  return {
    _id: value._id,
    tap_id: asString(value.tap_id),
    user_id: asString(value.user_id),
    offer_id: typeof value.offer_id === "number" ? value.offer_id : undefined,
    partner: asString(value.partner),
    result: asString(value.result),
    occurred_at:
      typeof value.occurred_at === "string"
        ? value.occurred_at
        : value.occurred_at instanceof Date
          ? value.occurred_at.toISOString()
          : undefined,
  };
}

function mapWithdraw(value: unknown): UniversalSearchWithdrawHit | null {
  if (!isRecord(value) || typeof value._id !== "string") return null;
  return {
    _id: value._id,
    user_id: asString(value.user_id),
    status: asString(value.status),
    amount_net:
      typeof value.amount_net === "number" ? value.amount_net : undefined,
    currency: asString(value.currency),
  };
}

function mapChain(value: unknown): UniversalSearchChain | null {
  if (!isRecord(value)) return null;
  const matched = Array.isArray(value.matched_by)
    ? (value.matched_by.filter(
        (k): k is UniversalSearchMatchKind => typeof k === "string",
      ) as UniversalSearchMatchKind[])
    : [];
  return {
    member: value.member ? mapMember(value.member) : null,
    conversions: (Array.isArray(value.conversions) ? value.conversions : [])
      .map(mapConversion)
      .filter((row): row is UniversalSearchConversionHit => row !== null),
    claims: (Array.isArray(value.claims) ? value.claims : [])
      .map(mapClaim)
      .filter((row): row is UniversalSearchClaimHit => row !== null),
    taps: (Array.isArray(value.taps) ? value.taps : [])
      .map(mapTap)
      .filter((row): row is UniversalSearchTapHit => row !== null),
    withdraws: (Array.isArray(value.withdraws) ? value.withdraws : [])
      .map(mapWithdraw)
      .filter((row): row is UniversalSearchWithdrawHit => row !== null),
    matched_by: matched,
  };
}

export async function universalSearch(
  q: string,
  options?: { limit?: number },
): Promise<UniversalSearchResult> {
  const search = q.trim();
  if (!search) {
    return {
      query: "",
      chains: [],
      members: [],
      conversions: [],
      claims: [],
      taps: [],
      withdraws: [],
    };
  }
  const params = new URLSearchParams({ q: search });
  if (options?.limit) params.set("limit", String(options.limit));
  const { data } = await client.get<unknown>(
    `/admin/universal-search?${params.toString()}`,
  );
  const body = isRecord(data) ? data : {};
  return {
    query: asString(body.query) ?? search,
    chains: (Array.isArray(body.chains) ? body.chains : [])
      .map(mapChain)
      .filter((row): row is UniversalSearchChain => row !== null),
    members: (Array.isArray(body.members) ? body.members : [])
      .map(mapMember)
      .filter((row): row is UniversalSearchMemberHit => row !== null),
    conversions: (Array.isArray(body.conversions) ? body.conversions : [])
      .map(mapConversion)
      .filter((row): row is UniversalSearchConversionHit => row !== null),
    claims: (Array.isArray(body.claims) ? body.claims : [])
      .map(mapClaim)
      .filter((row): row is UniversalSearchClaimHit => row !== null),
    taps: (Array.isArray(body.taps) ? body.taps : [])
      .map(mapTap)
      .filter((row): row is UniversalSearchTapHit => row !== null),
    withdraws: (Array.isArray(body.withdraws) ? body.withdraws : [])
      .map(mapWithdraw)
      .filter((row): row is UniversalSearchWithdrawHit => row !== null),
  };
}
