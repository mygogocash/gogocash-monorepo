/**
 * Which brands have more than one live partner link serving the same country:
 * the countries where the brand page asks the admin to choose a main link, and
 * where a partner auto-pick (#2879) will choose between links. Their rates must
 * be fresh every day.
 *
 * A brand is main's Brand grouping (`brand_id`, #2875). The country rules are
 * the brand page's own (`programmeView`, `brandCountries`, `serving`): a link
 * serves the countries it lists, and a worldwide link (INTERNATIONAL / GLOBAL /
 * `is_global`) serves every market tab. So the links refreshed here are exactly
 * the links the brand page offers as main-link choices. Loose links with no
 * `brand_id` have no brand page and no main link, so they are left to the
 * monthly sync.
 */

import {
  brandCountries,
  programmeView,
  serving,
} from 'src/admin/brand-pages/brand-page.util';
import { isCashbackAllowedOffer } from 'src/offer/cashback-allowed';

export interface MultiLinkCandidate {
  _id: unknown;
  brand_id?: unknown;
  source?: string | null;
  offer_id?: number;
  offer_name?: string;
  offer_name_display?: string;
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
  /** #2874: `false` when the partner does not allow cashback on it. */
  cashback_allowed?: boolean;
}

/** One brand in one country with two or more live partner links. */
export interface MultiLinkBrand {
  brand_id: string;
  country: string;
  name: string;
  offers: MultiLinkCandidate[];
}

export const MULTI_LINK_PARTNER_SOURCES = [
  'involve',
  'optimise',
  'accesstrade',
] as const;

const PARTNER_SOURCES = new Set<string>(MULTI_LINK_PARTNER_SOURCES);

/**
 * Same rule as `ACTIVE_OFFER_FILTER`, `cashback_allowed` included: shown to
 * members and able to mint. A link the partner does not allow cashback on can
 * never be picked, so it is neither refreshed nor counted as a choice.
 */
function isLivePartnerLink(offer: MultiLinkCandidate): boolean {
  return (
    offer.brand_id != null &&
    PARTNER_SOURCES.has(String(offer.source)) &&
    programmeView(offer).state === 'live' &&
    isCashbackAllowedOffer(offer)
  );
}

export function multiLinkBrands(
  offers: readonly MultiLinkCandidate[],
): MultiLinkBrand[] {
  const byBrand = new Map<string, MultiLinkCandidate[]>();
  for (const offer of offers.filter(isLivePartnerLink)) {
    const brandId = String(offer.brand_id);
    byBrand.set(brandId, [...(byBrand.get(brandId) ?? []), offer]);
  }

  const brands: MultiLinkBrand[] = [];
  for (const [brandId, links] of byBrand) {
    const views = links.map((link) => programmeView(link));
    const byId = new Map(links.map((link) => [String(link._id), link]));
    for (const country of brandCountries(views)) {
      const choices = serving(views, country);
      if (choices.length < 2) continue;
      brands.push({
        brand_id: brandId,
        country,
        name: choices[0].name,
        offers: choices.map((view) => byId.get(view.offer_id)!),
      });
    }
  }
  return brands.sort(
    (a, b) =>
      a.country.localeCompare(b.country) ||
      a.name.localeCompare(b.name) ||
      a.brand_id.localeCompare(b.brand_id),
  );
}
