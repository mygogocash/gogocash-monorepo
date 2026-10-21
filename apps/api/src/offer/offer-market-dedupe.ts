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
 * Hard rule: the Brand's main link for this market is never hidden. It is the
 * link the admin picked on the brand page for members to be tracked through
 * there: the market's own pick, else the pick on the All tab, each only while
 * it is in this list (so live and serving the market) and still in that Brand.
 * This is the same order as the brand page (`effectiveMainLinkId`). A main link
 * that cannot mint (a manual link) is not tracked, so it gets no protection.
 * Two protected rows with the same name are both kept.
 *
 * Every other row loses to the best row of its group, picked by these rules in
 * order, so the result does not depend on query order:
 *
 * 1. The protected main link above.
 * 2. Mintable: `source !== 'manual'`, `offer_id > 0`, `merchant_id > 0` — the
 *    same gate the shop page applies, so the kept card can open.
 * 3. Grouped under an enabled Brand (the brand-page grouping plan in #2839).
 * 4. Programme market: its programme text names this market, over one that
 *    names no market, over one that names another market (Expedia SG in SG).
 * 5. Main programme over a narrower sub-programme (KOL, Bonus,
 *    Non-deeplinkable).
 * 6. An admin-set display name (it differs from the partner name) — the row an
 *    operator already curated.
 * 7. Higher customer rate (`commission_store`).
 * 8. Lower `offer_id`, then lower `_id`: stable final tie-break.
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

/** An enabled Brand: its name and its stored main-link picks. */
export type MarketDedupeBrand = { brand_name?: unknown; main_links?: unknown };

/** Fields `selectMarketDuplicateLosers` reads, for a Mongo projection. */
export const MARKET_DEDUPE_SELECT =
  '_id offer_id merchant_id source brand_id offer_name offer_name_display commission_store';

/** Brand fields `selectMarketDuplicateLosers` reads. */
export const MARKET_DEDUPE_BRAND_SELECT = 'brand_name main_links';

/** The brand page's All tab: a pick that applies to every market. */
const ALL_MARKETS_PICK = 'ALL';

type Ranked = {
  id: string;
  key: string;
  protectedMainLink: boolean;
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

function savedAt(value: unknown): number {
  if (value == null) return 0;
  const t = new Date(value as string | number | Date).getTime();
  return Number.isFinite(t) ? t : 0;
}

/**
 * The offer id of the latest pick saved for one market (two saves at once can
 * leave two), as the brand page reads it. Null when there is none.
 */
function latestPick(mainLinks: unknown, market: string): string | null {
  if (!Array.isArray(mainLinks)) return null;
  let picked: { offerId: string; at: number } | null = null;
  for (const entry of mainLinks as Array<Record<string, unknown> | null>) {
    if (!entry || entry.country !== market || entry.offer_id == null) continue;
    const at = savedAt(entry.set_at);
    if (!picked || at >= picked.at) {
      picked = { offerId: String(entry.offer_id), at };
    }
  }
  return picked?.offerId ?? null;
}

/** `_id`s of the rows that are their Brand's main link in this market. */
function mainLinkIds(
  rows: readonly MarketDedupeCandidate[],
  market: string,
  brands: ReadonlyMap<string, MarketDedupeBrand>,
): Set<string> {
  const rowsByBrand = new Map<string, Set<string>>();
  for (const row of rows) {
    if (row.brand_id == null) continue;
    const brandId = String(row.brand_id);
    if (!brands.has(brandId)) continue;
    const ids = rowsByBrand.get(brandId) ?? new Set<string>();
    ids.add(String(row._id));
    rowsByBrand.set(brandId, ids);
  }
  const out = new Set<string>();
  for (const [brandId, ids] of rowsByBrand) {
    const links = brands.get(brandId)?.main_links;
    const main = [
      latestPick(links, market),
      latestPick(links, ALL_MARKETS_PICK),
    ].find((id) => id !== null && ids.has(id));
    if (main) out.add(main);
  }
  return out;
}

function rank(
  row: MarketDedupeCandidate,
  market: string,
  brands: ReadonlyMap<string, MarketDedupeBrand>,
  mains: ReadonlySet<string>,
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
  const id = String(row._id);
  const protectedMainLink = mintable && mains.has(id);
  const curated = display.trim() !== '' && display.trim() !== partner.trim();
  return {
    id,
    key: name.toLowerCase(),
    protectedMainLink,
    // Higher is better, compared left to right.
    score: [
      protectedMainLink ? 1 : 0,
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
 * market under the same name. Never contains a protected main link.
 */
export function selectMarketDuplicateLosers(
  rows: readonly MarketDedupeCandidate[],
  country: string | null | undefined,
  brands: ReadonlyMap<string, MarketDedupeBrand> = new Map(),
): string[] {
  const market = toIso2Server(country);
  if (!market) return [];
  const mains = mainLinkIds(rows, market, brands);
  const groups = new Map<string, Ranked[]>();
  for (const row of rows) {
    const candidate = rank(row, market, brands, mains);
    if (!candidate.key) continue;
    const group = groups.get(candidate.key);
    if (group) group.push(candidate);
    else groups.set(candidate.key, [candidate]);
  }
  const losers: string[] = [];
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const winner = group.reduce((best, c) => (better(c, best) ? c : best));
    for (const candidate of group) {
      if (candidate === winner || candidate.protectedMainLink) continue;
      losers.push(candidate.id);
    }
  }
  return losers;
}
