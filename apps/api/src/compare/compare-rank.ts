import {
  memberCashbackPercent,
  type MemberCashbackFields,
} from 'src/offer/member-cashback-rate';
import { cutMoneyToMinor } from 'src/withdraw/cut-money';
import { cappedConversionNet } from 'src/withdraw/withdraw-conversion-cap';
import { parseUpsizeBound } from 'src/withdraw/upsize-max-cap';
import type {
  CompetitorPlatform,
  CompetitorRate,
  CompetitorRateCaveat,
} from 'src/offer/competitor-rates';

export const COMPARE_MAX_ITEMS = 3;
const STICKER_MINOR_PER_MAJOR = 100;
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

/**
 * Customer-facing net rate: the member rate the app shows, as a number
 * (`memberCashbackPercent`, the shared #3129 rule). Never return inbound bps,
 * so a figure above 100 is no rate.
 *
 * #3129 (founder decision, 2026-10-21): an offer with no member rate is never
 * ranked by the partner's rate. It has no rate here, so `CompareService`
 * marks it `zero_commission`: no estimate, and `pickWinnerSlot` never picks
 * it. A fixed-amount member rate has no percent to rank by, as before.
 */
export function parseCustomerNetRatePercent(
  offer: MemberCashbackFields,
): number | null {
  const rate = memberCashbackPercent(offer);
  return rate != null && rate > 0 && rate <= 100 ? rate : null;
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
  // #3106: the estimate shown is cut to whole satang, never rounded up
  // (STICKER_MINOR_PER_MAJOR is 100, the satang `cutMoneyToMinor` counts).
  return Math.max(0, cutMoneyToMinor(netMajor));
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
