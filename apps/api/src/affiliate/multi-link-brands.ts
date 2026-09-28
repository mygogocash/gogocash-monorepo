/**
 * Which shops have more than one live partner tracking link in the same
 * country — the ones a partner auto-pick will choose between, so their rates
 * must be fresh every day.
 *
 * Production has no populated Brand grouping, so a "brand" is derived: live
 * partner links in one country that share a shop domain OR the same shop name
 * once programme labels are stripped ("Shopee TH (KOL) - CPS" → "shopee").
 * The two joins chain, so A~B by domain and B~C by name is one brand of three.
 *
 * A worldwide link (INTERNATIONAL / GLOBAL / `is_global`) is listed in every
 * market, so it joins each market's links; worldwide links that only match
 * each other form one INTERNATIONAL brand (#2881).
 */

import { tokensFromOffer } from 'src/admin/scope/admin-geo-scope';
import { isCashbackAllowedOffer } from 'src/offer/cashback-allowed';

export interface MultiLinkCandidate {
  _id: unknown;
  source?: string | null;
  offer_id?: number;
  offer_name?: string;
  offer_name_display?: string;
  merchant_domains?: string[];
  countries_iso?: string[];
  /** Free-text country name(s), e.g. "Thailand"; read when there are no codes. */
  countries?: string | null;
  /** Worldwide offer, shown in every market (see `globalOrCountryIsoClause`). */
  is_global?: boolean;
  /** Live Involve campaign of a relinked card (catalogue `offer_id` stays). */
  provider_offer_id?: number;
  provider_merchant_id?: number;
  disabled?: boolean;
  status?: string;
  partner_availability?: string;
  /** #2874: `false` when the partner does not allow cashback here. */
  cashback_allowed?: boolean;
}

export interface MultiLinkBrand {
  country: string;
  name: string;
  offers: MultiLinkCandidate[];
}

const PARTNER_SOURCES = new Set(['involve', 'optimise', 'accesstrade']);

/** Programme labels and market codes that vary between links to one shop. */
const MARKET_WORDS = /\b(th|sg|my|id|ph|vn|tw|sea|global)\b/g;

function shopName(offer: MultiLinkCandidate): string {
  return String(offer.offer_name_display || offer.offer_name || '')
    .toLowerCase()
    .replace(/\s+[-–—]\s+(cps|cpa|cpl|cpi|cpo)\b.*$/, '')
    .replace(/\([^)]*\)/g, ' ')
    .replace(MARKET_WORDS, ' ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

function shopDomain(value: string): string {
  return String(value)
    .trim()
    .toLowerCase()
    .replace(/^[a-z]+:\/\//, '')
    .replace(/^www\./, '')
    .split(/[/?#]/)[0];
}

/** Country tokens that mean "every market" rather than one country (#728). */
const WORLDWIDE_TOKENS = new Set(['INTERNATIONAL', 'GLOBAL']);
/** The bucket for groups made only of worldwide links. */
const WORLDWIDE = 'INTERNATIONAL';

function countriesOf(offer: MultiLinkCandidate): string[] {
  return [
    ...new Set(
      tokensFromOffer(offer)
        .filter(Boolean)
        .map((country) => country.trim().toUpperCase()),
    ),
  ];
}

/**
 * Worldwide links are listed in every market by the shop list (#728, the
 * `is_global` flag or an INTERNATIONAL / GLOBAL token), so in each market they
 * compete with that market's own links to the same shop.
 */
function isWorldwide(offer: MultiLinkCandidate): boolean {
  return (
    offer.is_global === true ||
    countriesOf(offer).some((country) => WORLDWIDE_TOKENS.has(country))
  );
}

/** Same rule as ACTIVE_OFFER_FILTER: shown to members and able to mint. */
function isLivePartnerLink(offer: MultiLinkCandidate): boolean {
  return (
    offer.disabled !== true &&
    offer.status !== 'pending_review' &&
    offer.status !== 'rejected' &&
    offer.partner_availability !== 'unavailable' &&
    isCashbackAllowedOffer(offer) &&
    PARTNER_SOURCES.has(String(offer.source))
  );
}

/** Union-find over one country's links, joined by shared domain or name. */
function groupWithinCountry(
  links: readonly MultiLinkCandidate[],
): MultiLinkCandidate[][] {
  const parent = links.map((_, index) => index);
  const root = (index: number): number =>
    parent[index] === index ? index : (parent[index] = root(parent[index]));
  const firstByKey = new Map<string, number>();
  links.forEach((link, index) => {
    const name = shopName(link);
    const keys = [
      ...(name ? [`name:${name}`] : []),
      ...(link.merchant_domains ?? [])
        .map(shopDomain)
        .filter(Boolean)
        .map((domain) => `domain:${domain}`),
    ];
    for (const key of keys) {
      const first = firstByKey.get(key);
      if (first === undefined) firstByKey.set(key, index);
      else parent[root(index)] = root(first);
    }
  });

  const groups = new Map<number, MultiLinkCandidate[]>();
  links.forEach((link, index) => {
    const key = root(index);
    groups.set(key, [...(groups.get(key) ?? []), link]);
  });
  return [...groups.values()];
}

export function multiLinkBrands(
  offers: readonly MultiLinkCandidate[],
): MultiLinkBrand[] {
  const live = offers.filter(isLivePartnerLink);
  const worldwide = live.filter(isWorldwide);
  const worldwideSet = new Set(worldwide);

  // Each market holds its own links plus every worldwide link.
  const byCountry = new Map<string, MultiLinkCandidate[]>();
  for (const offer of live) {
    if (worldwideSet.has(offer)) continue;
    for (const country of countriesOf(offer)) {
      byCountry.set(country, [...(byCountry.get(country) ?? []), offer]);
    }
  }
  for (const [country, links] of byCountry) {
    byCountry.set(country, [...links, ...worldwide]);
  }
  const brands: MultiLinkBrand[] = [];
  const push = (country: string, group: MultiLinkCandidate[]) =>
    brands.push({
      country,
      name: String(group[0].offer_name_display || group[0].offer_name || ''),
      offers: group,
    });
  for (const [country, links] of byCountry) {
    for (const group of groupWithinCountry(links)) {
      // A group of only worldwide links is the same in every market; it is
      // listed once, under INTERNATIONAL, below.
      if (group.length < 2 || group.every((l) => worldwideSet.has(l))) continue;
      push(country, group);
    }
  }
  const inMarketBrand = new Set(brands.flatMap((brand) => brand.offers));
  for (const group of groupWithinCountry(worldwide)) {
    // Skip it when a market brand already holds all of its links.
    if (group.length < 2 || group.every((l) => inMarketBrand.has(l))) continue;
    push(WORLDWIDE, group);
  }
  return brands.sort(
    (a, b) =>
      a.country.localeCompare(b.country) || a.name.localeCompare(b.name),
  );
}
