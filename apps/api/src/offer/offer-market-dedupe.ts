import { toIso2Server } from '../utils/country';
import {
  parsePartnerProgrammeName,
  resolveCustomerOfferName,
} from './offer-display-name';

/**
 * #2839 — one card per shop in one market's public list.
 *
 * Several partner programmes can sell the same shop in the same market
 * (Taobao "Deeplinkable" + "Non-deeplinkable" everywhere; Expedia's MY and SG
 * programmes both in SG; Shopee and Shopee KOL in TH). Two rows are the same
 * shop when their customer-facing name (see `resolveCustomerOfferName`) is
 * equal, ignoring case. Rows with no name are never grouped.
 *
 * The winner is picked by these rules, in order, so the result does not depend
 * on query order:
 *
 * 1. Mintable: `source !== 'manual'`, `offer_id > 0`, `merchant_id > 0` — the
 *    same gate the shop page applies, so the kept card can open.
 * 2. Grouped under an enabled Brand (the brand-page grouping plan in #2839).
 * 3. Programme market: its programme text names this market, over one that
 *    names no market, over one that names another market (Expedia SG in SG).
 * 4. Main programme over a narrower sub-programme (KOL, Bonus,
 *    Non-deeplinkable).
 * 5. An admin-set display name (it differs from the partner name) — the row an
 *    operator already curated.
 * 6. Higher customer rate (`commission_store`).
 * 7. Lower `offer_id`, then lower `_id`: stable final tie-break.
 *
 * Only the list card is removed. The losing offer keeps its tracking link,
 * its shop page (`GET /offer/:id`), favourites and conversions.
 */

export type MarketDedupeCandidate = {
  _id: unknown;
  offer_id?: unknown;
  merchant_id?: unknown;
  source?: unknown;
  brand_id?: unknown;
  offer_name?: unknown;
  offer_name_display?: unknown;
  commission_store?: unknown;
};

export type MarketDedupeBrand = { brand_name?: unknown };

/** Fields `selectMarketDuplicateLosers` reads, for a Mongo projection. */
export const MARKET_DEDUPE_SELECT =
  '_id offer_id merchant_id source brand_id offer_name offer_name_display commission_store';

type Ranked = {
  id: string;
  key: string;
  score: number[];
  offerId: number;
};

function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function positiveNumber(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function rank(
  row: MarketDedupeCandidate,
  market: string,
  brands: ReadonlyMap<string, MarketDedupeBrand>,
): Ranked {
  const brand =
    row.brand_id != null ? brands.get(String(row.brand_id)) : undefined;
  const brandName = text(brand?.brand_name).trim();
  const display = text(row.offer_name_display);
  const partner = text(row.offer_name);
  const name = resolveCustomerOfferName({
    brandName,
    offer_name_display: display,
    offer_name: partner,
  });
  const parsedPartner = parsePartnerProgrammeName(partner);
  const parsedDisplay = parsePartnerProgrammeName(display);
  const marketTags = new Set([
    ...parsedPartner.marketTags,
    ...parsedDisplay.marketTags,
  ]);
  const marketScore = marketTags.has(market) ? 2 : marketTags.size ? 0 : 1;
  const mintable =
    text(row.source) !== 'manual' &&
    positiveNumber(row.offer_id) > 0 &&
    positiveNumber(row.merchant_id) > 0;
  const curated = display.trim() !== '' && display.trim() !== partner.trim();
  return {
    id: String(row._id),
    key: name.toLowerCase(),
    // Higher is better, compared left to right.
    score: [
      mintable ? 1 : 0,
      brandName ? 1 : 0,
      marketScore,
      parsedPartner.limitedProgramme || parsedDisplay.limitedProgramme ? 0 : 1,
      curated ? 1 : 0,
      positiveNumber(row.commission_store),
    ],
    offerId: positiveNumber(row.offer_id) || Number.MAX_SAFE_INTEGER,
  };
}

function better(a: Ranked, b: Ranked): boolean {
  for (let i = 0; i < a.score.length; i += 1) {
    if (a.score[i] !== b.score[i]) return a.score[i] > b.score[i];
  }
  if (a.offerId !== b.offerId) return a.offerId < b.offerId;
  return a.id < b.id;
}

/**
 * The `_id`s to drop from one market's public list, as strings. Empty when no
 * market is given: an unscoped list legitimately holds one programme per
 * market under the same name.
 */
export function selectMarketDuplicateLosers(
  rows: readonly MarketDedupeCandidate[],
  country: string | null | undefined,
  brands: ReadonlyMap<string, MarketDedupeBrand> = new Map(),
): string[] {
  const market = toIso2Server(country);
  if (!market) return [];
  const winners = new Map<string, Ranked>();
  const losers: string[] = [];
  for (const row of rows) {
    const candidate = rank(row, market, brands);
    if (!candidate.key) continue;
    const current = winners.get(candidate.key);
    if (!current) {
      winners.set(candidate.key, candidate);
    } else if (better(candidate, current)) {
      losers.push(current.id);
      winners.set(candidate.key, candidate);
    } else {
      losers.push(candidate.id);
    }
  }
  return losers;
}
