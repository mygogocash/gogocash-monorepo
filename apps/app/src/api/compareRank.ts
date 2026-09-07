import { parsePercentNumber } from "@mobile/api/offerCashbackFormat";
import { getSharedMobileApiClient } from "@mobile/api/sharedClient";
import type { MobileSessionIdentity } from "@mobile/auth/session";
import { normalizeGoLinkUrl } from "@mobile/features/golink";

export const COMPARE_MAX_SLOTS = 3;

export type CompareItemStatus =
  "matched" | "unmatched" | "invalid_url" | "zero_commission" | "needs_price";

export type CompareRateSource = "gogocash" | "shopback";

export type CompareCompetitorCaveat = "none" | "in_app_only" | "web_excluded";

export type CompareCompetitorEstimate = {
  platform: "shopback" | "magpie";
  rate_percent: number;
  expected_cb_minor: number | null;
  net_pay_minor: number | null;
  as_of: string;
  caveat: CompareCompetitorCaveat;
};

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
  rate_source: CompareRateSource;
  competitor_estimates: CompareCompetitorEstimate[];
  canonical_merchant_url: string | null;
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
  "impact",
]);

const COMPARE_RATE_SOURCES = new Set<CompareRateSource>([
  "gogocash",
  "shopback",
]);

const COMPARE_COMPETITOR_PLATFORMS = new Set(["shopback", "magpie"]);
const COMPARE_COMPETITOR_CAVEATS = new Set<CompareCompetitorCaveat>([
  "none",
  "in_app_only",
  "web_excluded",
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

function parseCompetitorEstimate(value: unknown): CompareCompetitorEstimate {
  if (!value || typeof value !== "object") {
    throw compareRankError();
  }
  const row = value as Record<string, unknown>;
  if (
    typeof row.platform !== "string" ||
    !COMPARE_COMPETITOR_PLATFORMS.has(row.platform)
  ) {
    throw compareRankError();
  }
  if (
    typeof row.rate_percent !== "number" ||
    !Number.isFinite(row.rate_percent)
  ) {
    throw compareRankError();
  }
  if (typeof row.as_of !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(row.as_of)) {
    throw compareRankError();
  }
  if (
    typeof row.caveat !== "string" ||
    !COMPARE_COMPETITOR_CAVEATS.has(row.caveat as CompareCompetitorCaveat)
  ) {
    throw compareRankError();
  }
  return {
    platform: row.platform as CompareCompetitorEstimate["platform"],
    rate_percent: row.rate_percent,
    expected_cb_minor: optionalInt(row.expected_cb_minor),
    net_pay_minor: optionalInt(row.net_pay_minor),
    as_of: row.as_of,
    caveat: row.caveat as CompareCompetitorCaveat,
  };
}

function isSafeCanonicalMerchantUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    if (
      parsed.protocol !== "https:" ||
      parsed.username !== "" ||
      parsed.password !== "" ||
      parsed.port !== ""
    ) {
      return false;
    }
    const host = parsed.hostname.replace(/^www\./i, "").toLowerCase();
    return host !== "shopback.co.th" && !host.endsWith(".shopback.co.th");
  } catch {
    return false;
  }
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
  const rateSourceRaw = optionalString(row.rate_source)?.toLowerCase();
  if (
    rateSourceRaw != null &&
    !COMPARE_RATE_SOURCES.has(rateSourceRaw as CompareRateSource)
  ) {
    throw compareRankError();
  }
  const rate_source: CompareRateSource =
    (rateSourceRaw as CompareRateSource | null) ?? "gogocash";
  let competitor_estimates: CompareCompetitorEstimate[] = [];
  if (row.competitor_estimates != null) {
    if (!Array.isArray(row.competitor_estimates)) {
      throw compareRankError();
    }
    competitor_estimates = row.competitor_estimates.map(
      parseCompetitorEstimate,
    );
  }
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
    rate_source,
    competitor_estimates,
    canonical_merchant_url: optionalString(row.canonical_merchant_url),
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
  if (item.rate_source === "shopback") {
    if (
      !item.canonical_merchant_url ||
      !isSafeCanonicalMerchantUrl(item.canonical_merchant_url) ||
      !item.shop_id ||
      item.catalog_offer_id == null ||
      item.merchant_id == null ||
      !item.source
    ) {
      throw compareRankError();
    }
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

const CATALOG_OFFER_ID = /^[a-fA-F0-9]{24}$/;

export type CompareSlotInput = {
  url: string;
  priceBaht: string;
  shopId?: string;
};

function catalogOfferObjectId(value: unknown): string | undefined {
  return typeof value === "string" && CATALOG_OFFER_ID.test(value)
    ? value
    : undefined;
}

export function buildCompareRankItems(
  slots: readonly CompareSlotInput[],
): { slot: number; url?: string; sticker_minor?: number; shop_id?: string }[] {
  const items: {
    slot: number;
    url?: string;
    sticker_minor?: number;
    shop_id?: string;
  }[] = [];
  for (
    let slot = 0;
    slot < Math.min(slots.length, COMPARE_MAX_SLOTS);
    slot += 1
  ) {
    const url = httpsCompareUrl(slots[slot].url);
    const sticker_minor = stickerMinorFromBaht(slots[slot].priceBaht);
    const shop_id = catalogOfferObjectId(slots[slot].shopId);
    if (!url && sticker_minor == null && !shop_id) continue;
    items.push({
      slot,
      ...(url ? { url } : {}),
      ...(sticker_minor != null ? { sticker_minor } : {}),
      ...(shop_id ? { shop_id } : {}),
    });
  }
  return items;
}

export async function postCompareRankItems(args: {
  apiUrl: string;
  items: {
    slot: number;
    url?: string;
    sticker_minor?: number;
    shop_id?: string;
  }[];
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

function hasGoGoCashMintIdentity(item: CompareRankedItem): boolean {
  return Boolean(
    item.shop_id &&
    item.catalog_offer_id != null &&
    item.merchant_id != null &&
    item.source &&
    item.canonical_merchant_url,
  );
}

/**
 * Winner Shop Now, else first mintable GoGoCash row, else a Shopback paste
 * that still carries a catalog identity + canonical merchant origin.
 */
export function compareShopNowItem(
  items: readonly CompareRankedItem[] | null | undefined,
): CompareRankedItem | null {
  const winner = items?.find((item) => item.is_winner) ?? null;
  if (winner?.mintable && winner.shop_id) return winner;
  const mintable = firstMintableCompareItem(items);
  if (mintable) return mintable;
  return (
    items?.find(
      (item) =>
        item.status === "matched" &&
        item.rate_source === "shopback" &&
        hasGoGoCashMintIdentity(item),
    ) ?? null
  );
}

export function compareMintUrl(
  item: CompareRankedItem,
  rankedPayload: readonly { slot: number; url?: string }[],
): string | null {
  if (item.rate_source === "shopback") {
    return item.canonical_merchant_url;
  }
  return (
    rankedPayload.find((row) => row.slot === item.slot)?.url ??
    item.canonical_merchant_url
  );
}

export function shopbackEstimate(
  item: CompareRankedItem,
): CompareCompetitorEstimate | null {
  return (
    item.competitor_estimates.find((row) => row.platform === "shopback") ?? null
  );
}

export function gogocashNetBeatsShopback(
  item: CompareRankedItem,
): boolean | null {
  const shopback = shopbackEstimate(item);
  if (
    item.rate_source !== "gogocash" ||
    item.net_pay_minor == null ||
    shopback?.net_pay_minor == null
  ) {
    return null;
  }
  return item.net_pay_minor < shopback.net_pay_minor;
}

export type ListedRateOutcome = "win" | "lose" | "unknown" | "no_competitor";

/**
 * Shop page: our LISTED catalog rate against Shopback's saved LISTED rate.
 * Unlike gogocashNetBeatsShopback (net baht on a sticker price, /compare),
 * this is a rate-vs-rate reading with no price involved.
 *
 * Read from the HEADLINE rate (`shop.cashback`) and nothing else, because that
 * is the number both the card and the quiet row put next to Shopback's. Judging
 * by the product-rate ceiling instead would let a shop show "Best rate now"
 * beside a headline that plainly loses.
 *
 * - no_competitor: no Shopback rate is saved for this shop
 * - unknown: the headline cannot be read (the mapper's "—" / 0% sentinel)
 * - win: our headline is at least Shopback's rate — a tie is still a best rate
 * - lose: Shopback lists more
 */
export function listedRateOutcome(input: {
  cashback: string;
  shopback: { net_rate_percent: number } | null;
}): ListedRateOutcome {
  if (!input.shopback) return "no_competitor";
  const ours = parsePercentNumber(input.cashback);
  if (ours == null || ours <= 0) return "unknown";
  return ours >= input.shopback.net_rate_percent ? "win" : "lose";
}

export function formatCompareAsOf(asOf: string): string {
  const match = asOf.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return asOf;
  return `${Number(match[3])}/${Number(match[2])}`;
}
