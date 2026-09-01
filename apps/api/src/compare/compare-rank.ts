import { cappedConversionNet } from 'src/withdraw/withdraw-conversion-cap';
import type {
  CompetitorPlatform,
  CompetitorRate,
  CompetitorRateCaveat,
} from 'src/offer/competitor-rates';

export const COMPARE_MAX_ITEMS = 3;
export const STICKER_MINOR_PER_MAJOR = 100;
export const COMPARE_KIT_PASTE = 'paste';

export type CompareItemStatus =
  'matched' | 'unmatched' | 'invalid_url' | 'zero_commission' | 'needs_price';

export type CompareRateSource = 'gogocash' | 'shopback';

export type CompareCompetitorEstimate = {
  platform: CompetitorPlatform;
  rate_percent: number;
  expected_cb_minor: number | null;
  net_pay_minor: number | null;
  as_of: string;
  caveat: CompetitorRateCaveat;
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

function parsePercent(value: unknown): number | null {
  if (value == null) return null;
  const match = String(value)
    .trim()
    .match(/([\d.]+)\s*%/);
  if (!match) return null;
  const parsed = Number(match[1]);
  return Number.isFinite(parsed) && parsed > 0 && parsed <= 100 ? parsed : null;
}

function bestPartnerPercent(commissions: unknown): number {
  if (!Array.isArray(commissions)) return 0;

  let best = 0;
  for (const row of commissions) {
    const values =
      row != null && typeof row === 'object' && !Array.isArray(row)
        ? Object.values(row as Record<string, unknown>)
        : [row];
    for (const value of values) {
      const percent = parsePercent(value);
      if (percent != null) best = Math.max(best, percent);
    }
  }
  return best;
}

/**
 * Customer-facing net rate. `commission_store` is already net; partner
 * commissions fall back to the same 30% platform share as shop labels.
 * Never return inbound bps.
 */
export function parseCustomerNetRatePercent(offer: {
  commission_store?: unknown;
  commissions?: unknown;
}): number | null {
  const storeRaw = String(offer.commission_store ?? '').trim();
  const storeMatch = storeRaw.match(/^([\d.]+)\s*%?$/);
  const storeRate = storeMatch ? Number(storeMatch[1]) : Number.NaN;
  if (Number.isFinite(storeRate) && storeRate > 0 && storeRate <= 100) {
    return storeRate;
  }
  const partnerRate = bestPartnerPercent(offer.commissions);
  return partnerRate > 0 ? partnerRate * 0.7 : null;
}

function normalizeUpsizeClock(raw: string, fallback: string): string | null {
  const source = raw.trim() || fallback;
  const match = source.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  const seconds = match[3] != null ? Number(match[3]) : 0;
  if (hours > 23 || minutes > 59 || seconds > 59) return null;
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

/** Admin upsize clocks are Bangkok wall time, not the API host timezone. */
function parseUpsizeBound(
  date: unknown,
  time: unknown,
  fallbackTime: string,
): number | null {
  if (typeof date !== 'string' || !date.trim()) return null;
  const day = date.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  const rawTime = typeof time === 'string' ? time : '';
  const clock = normalizeUpsizeClock(rawTime, fallbackTime);
  if (!clock) return null;
  const ms = Date.parse(`${day}T${clock}+07:00`);
  return Number.isFinite(ms) ? ms : null;
}

function isCompareUpsizeActive(
  offer: {
    upsize_start_date?: unknown;
    upsize_end_date?: unknown;
    upsize_start_time?: unknown;
    upsize_end_time?: unknown;
    upsize_max_cap?: unknown;
  },
  nowMs: number = Date.now(),
): boolean {
  const hasWindow = Boolean(
    offer.upsize_start_date ||
    offer.upsize_end_date ||
    offer.upsize_start_time ||
    offer.upsize_end_time ||
    (Number.isFinite(Number(offer.upsize_max_cap)) &&
      Number(offer.upsize_max_cap) > 0),
  );
  if (!hasWindow) return false;
  const start = parseUpsizeBound(
    offer.upsize_start_date,
    offer.upsize_start_time,
    '00:00:00',
  );
  const end = parseUpsizeBound(
    offer.upsize_end_date,
    offer.upsize_end_time,
    '23:59:59',
  );
  if (start != null && nowMs < start) return false;
  if (end != null && nowMs > end) return false;
  return true;
}

export function resolveOfferMaxCapMajor(
  offer: {
    max_cap?: unknown;
    upsize_max_cap?: unknown;
    upsize_start_date?: unknown;
    upsize_end_date?: unknown;
    upsize_start_time?: unknown;
    upsize_end_time?: unknown;
  },
  nowMs: number = Date.now(),
): number | null {
  if (isCompareUpsizeActive(offer, nowMs)) {
    const upsize = Number(offer.upsize_max_cap);
    if (Number.isFinite(upsize) && upsize > 0) {
      return upsize;
    }
  }
  const maxCap = Number(offer.max_cap);
  return Number.isFinite(maxCap) && maxCap > 0 ? maxCap : null;
}

/**
 * Reconstruct gross affiliate payout from the customer net rate, then apply
 * the wallet formula (`cappedConversionNet`) so Max cap matches withdraw.
 */
export function estimateCashbackMinor(args: {
  stickerMinor: number;
  netRatePercent: number;
  feeSystemPercent: number;
  maxCapMajor: number | null;
}): number {
  const stickerMajor = args.stickerMinor / STICKER_MINOR_PER_MAJOR;
  const keep = 100 - args.feeSystemPercent;
  if (
    !(args.stickerMinor > 0) ||
    !(args.netRatePercent > 0) ||
    !(keep > 0) ||
    !Number.isFinite(stickerMajor)
  ) {
    return 0;
  }
  const grossPayout = stickerMajor * (args.netRatePercent / keep);
  const maxCap =
    args.maxCapMajor != null && Number.isFinite(args.maxCapMajor)
      ? args.maxCapMajor
      : Number.POSITIVE_INFINITY;
  const netMajor = cappedConversionNet(
    grossPayout,
    args.feeSystemPercent,
    maxCap,
  );
  return Math.max(0, Math.round(netMajor * STICKER_MINOR_PER_MAJOR));
}

export function pickWinnerSlot(
  items: readonly CompareRankedItem[],
): number | null {
  const eligible = items.filter(
    (item) =>
      item.mintable &&
      item.status === 'matched' &&
      item.expected_cb_minor != null &&
      item.expected_cb_minor > 0 &&
      item.net_pay_minor != null,
  );
  if (eligible.length === 0) {
    return null;
  }
  return eligible.reduce((best, item) => {
    if (item.net_pay_minor! < best.net_pay_minor!) return item;
    if (item.net_pay_minor === best.net_pay_minor && item.slot < best.slot) {
      return item;
    }
    return best;
  }).slot;
}

export function applyWinner(
  items: readonly CompareRankedItem[],
): CompareRankedItem[] {
  const winner = pickWinnerSlot(items);
  return items.map((item) => ({ ...item, is_winner: winner === item.slot }));
}

/**
 * Same fee + Max-cap path as GoGoCash estimates. Rows with rate ≤ 0 are
 * omitted so a missing competitor column stays missing.
 */
export function buildCompetitorEstimates(args: {
  rates: readonly CompetitorRate[] | null | undefined;
  stickerMinor: number | null;
  feeSystemPercent: number | null;
  maxCapMajor: number | null;
  estimatesVisible: boolean;
}): CompareCompetitorEstimate[] {
  if (!args.estimatesVisible || !args.rates || args.rates.length === 0) {
    return [];
  }
  const out: CompareCompetitorEstimate[] = [];
  for (const row of args.rates) {
    if (!(row.net_rate_percent > 0)) continue;
    const expectedCbMinor =
      args.estimatesVisible &&
      args.feeSystemPercent != null &&
      args.stickerMinor != null
        ? estimateCashbackMinor({
            stickerMinor: args.stickerMinor,
            netRatePercent: row.net_rate_percent,
            feeSystemPercent: args.feeSystemPercent,
            maxCapMajor: args.maxCapMajor,
          })
        : null;
    const netPayMinor =
      expectedCbMinor != null && args.stickerMinor != null
        ? Math.max(0, args.stickerMinor - expectedCbMinor)
        : null;
    out.push({
      platform: row.platform,
      rate_percent: row.net_rate_percent,
      expected_cb_minor: expectedCbMinor,
      net_pay_minor: netPayMinor,
      as_of: row.as_of,
      caveat: row.caveat,
    });
  }
  return out;
}
