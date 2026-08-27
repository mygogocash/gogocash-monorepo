import { getSharedMobileApiClient } from "@mobile/api/sharedClient";
import type { MobileSessionIdentity } from "@mobile/auth/session";
import { normalizeGoLinkUrl } from "@mobile/features/golink";

export const COMPARE_MAX_SLOTS = 3;

export type CompareItemStatus =
  "matched" | "unmatched" | "invalid_url" | "zero_commission" | "needs_price";

export type CompareRankedItem = {
  slot: number;
  status: CompareItemStatus;
  brand_token: string | null;
  shop_id: string | null;
  catalog_offer_id: number | null;
  merchant_id: number | null;
  source: string | null;
  brand_name: string | null;
  mintable: boolean;
  expected_cb_minor: number | null;
  sticker_minor: number | null;
  net_pay_minor: number | null;
  max_cap_minor: number | null;
  is_winner: boolean;
};

export type CompareRankResponse = {
  kit_id: string;
  estimates_visible: boolean;
  items: CompareRankedItem[];
};

const COMPARE_STATUSES = new Set<CompareItemStatus>([
  "matched",
  "unmatched",
  "invalid_url",
  "zero_commission",
  "needs_price",
]);

const COMPARE_SOURCES = new Set([
  "involve",
  "optimise",
  "manual",
  "accesstrade",
]);

function compareRankError(): Error {
  return new Error("Invalid compare rank response.");
}

function optionalString(value: unknown): string | null {
  if (value == null) return null;
  if (typeof value !== "string") throw compareRankError();
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function optionalInt(value: unknown): number | null {
  if (value == null) return null;
  if (typeof value !== "number" || !Number.isInteger(value)) {
    throw compareRankError();
  }
  return value;
}

function parseRankedItem(value: unknown): CompareRankedItem {
  if (!value || typeof value !== "object") {
    throw compareRankError();
  }
  const row = value as Record<string, unknown>;
  const slot = optionalInt(row.slot);
  if (slot == null || slot < 0 || slot > 2) {
    throw compareRankError();
  }
  if (
    typeof row.status !== "string" ||
    !COMPARE_STATUSES.has(row.status as CompareItemStatus)
  ) {
    throw compareRankError();
  }
  if (typeof row.mintable !== "boolean" || typeof row.is_winner !== "boolean") {
    throw compareRankError();
  }
  const sourceRaw = optionalString(row.source)?.toLowerCase() ?? null;
  const source = sourceRaw && COMPARE_SOURCES.has(sourceRaw) ? sourceRaw : null;
  const item: CompareRankedItem = {
    slot,
    status: row.status as CompareItemStatus,
    brand_token: optionalString(row.brand_token),
    shop_id: optionalString(row.shop_id),
    catalog_offer_id: optionalInt(row.catalog_offer_id),
    merchant_id: optionalInt(row.merchant_id),
    source,
    brand_name: optionalString(row.brand_name),
    mintable: row.mintable,
    expected_cb_minor: optionalInt(row.expected_cb_minor),
    sticker_minor: optionalInt(row.sticker_minor),
    net_pay_minor: optionalInt(row.net_pay_minor),
    max_cap_minor: optionalInt(row.max_cap_minor),
    is_winner: row.is_winner,
  };
  if (
    item.mintable &&
    (!item.shop_id ||
      item.catalog_offer_id == null ||
      item.merchant_id == null ||
      !item.source)
  ) {
    throw compareRankError();
  }
  return item;
}

export function parseCompareRankResponse(body: unknown): CompareRankResponse {
  if (!body || typeof body !== "object") {
    throw compareRankError();
  }
  const payload = body as Record<string, unknown>;
  const kitId = optionalString(payload.kit_id);
  if (!kitId || typeof payload.estimates_visible !== "boolean") {
    throw compareRankError();
  }
  if (
    !Array.isArray(payload.items) ||
    payload.items.length > COMPARE_MAX_SLOTS
  ) {
    throw compareRankError();
  }
  return {
    kit_id: kitId,
    estimates_visible: payload.estimates_visible,
    items: payload.items.map(parseRankedItem),
  };
}

export type CompareSlotInput = {
  url: string;
  priceBaht: string;
};

function httpsCompareUrl(value: string): string | undefined {
  const normalized = normalizeGoLinkUrl(value);
  if (!normalized) return undefined;
  const https = normalized.startsWith("http://")
    ? `https://${normalized.slice("http://".length)}`
    : normalized;
  try {
    const parsed = new URL(https);
    if (parsed.protocol !== "https:") return undefined;
    parsed.username = "";
    parsed.password = "";
    parsed.hash = "";
    return parsed.toString();
  } catch {
    return undefined;
  }
}

function stickerMinorFromBaht(value: string): number | undefined {
  const trimmed = value.trim().replace(/,/g, "");
  if (!trimmed) return undefined;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed <= 0) return undefined;
  return Math.round(parsed * 100);
}

export function buildCompareRankItems(
  slots: readonly CompareSlotInput[],
): { slot: number; url?: string; sticker_minor?: number }[] {
  const items: { slot: number; url?: string; sticker_minor?: number }[] = [];
  for (
    let slot = 0;
    slot < Math.min(slots.length, COMPARE_MAX_SLOTS);
    slot += 1
  ) {
    const url = httpsCompareUrl(slots[slot].url);
    const sticker_minor = stickerMinorFromBaht(slots[slot].priceBaht);
    if (!url && sticker_minor == null) continue;
    items.push({
      slot,
      ...(url ? { url } : {}),
      ...(sticker_minor != null ? { sticker_minor } : {}),
    });
  }
  return items;
}

export async function postCompareRankItems(args: {
  apiUrl: string;
  items: { slot: number; url?: string; sticker_minor?: number }[];
  country?: string;
  requestIdentity?: MobileSessionIdentity;
}): Promise<CompareRankResponse> {
  const client = await getSharedMobileApiClient(args.apiUrl);
  if (!client) {
    throw new Error("No mobile session store is available.");
  }
  const body = await client.post<unknown>(
    "/compare/rank",
    {
      items: args.items,
      ...(args.country ? { country: args.country } : {}),
    },
    undefined,
    args.requestIdentity
      ? { expectedSessionIdentity: args.requestIdentity }
      : undefined,
  );
  return parseCompareRankResponse(body);
}

export async function postCompareRank(args: {
  apiUrl: string;
  slots: readonly CompareSlotInput[];
  country?: string;
  requestIdentity?: MobileSessionIdentity;
}): Promise<CompareRankResponse> {
  return postCompareRankItems({
    apiUrl: args.apiUrl,
    items: buildCompareRankItems(args.slots),
    country: args.country,
    requestIdentity: args.requestIdentity,
  });
}

export function formatMinorBaht(minor: number): string {
  const baht = minor / 100;
  return `฿${baht.toLocaleString("en-TH", { maximumFractionDigits: 2 })}`;
}

/** Guest / missing-fee ranks have no คุ้มสุด; mint the first matched mintable row. */
export function firstMintableCompareItem(
  items: readonly CompareRankedItem[] | null | undefined,
): CompareRankedItem | null {
  return (
    items?.find(
      (item) =>
        item.status === "matched" && item.mintable && Boolean(item.shop_id),
    ) ?? null
  );
}
