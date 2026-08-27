import { getSharedMobileApiClient } from "@mobile/api/sharedClient";
import type { MobileSessionIdentity } from "@mobile/auth/session";
import { normalizeGoLinkUrl } from "@mobile/features/golink";

export const COMPARE_MAX_SLOTS = 3;

export type CompareItemStatus =
  | "matched"
  | "unmatched"
  | "invalid_url"
  | "zero_commission"
  | "needs_price";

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

export type CompareSlotInput = {
  url: string;
  priceBaht: string;
};

function httpsCompareUrl(value: string): string | undefined {
  const normalized = normalizeGoLinkUrl(value);
  if (!normalized) return undefined;
  if (normalized.startsWith("http://")) {
    return `https://${normalized.slice("http://".length)}`;
  }
  return normalized;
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
  for (let slot = 0; slot < Math.min(slots.length, COMPARE_MAX_SLOTS); slot += 1) {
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

export async function postCompareRank(args: {
  apiUrl: string;
  slots: readonly CompareSlotInput[];
  requestIdentity?: MobileSessionIdentity;
}): Promise<CompareRankResponse> {
  const client = await getSharedMobileApiClient(args.apiUrl);
  if (!client) {
    throw new Error("No mobile session store is available.");
  }
  const items = buildCompareRankItems(args.slots);
  return client.post<CompareRankResponse>(
    "/compare/rank",
    { items },
    undefined,
    args.requestIdentity
      ? { expectedSessionIdentity: args.requestIdentity }
      : undefined,
  );
}

export function formatMinorBaht(minor: number): string {
  const baht = minor / 100;
  return `฿${baht.toLocaleString("en-TH", { maximumFractionDigits: 2 })}`;
}
