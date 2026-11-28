import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';
import { getDomain } from 'tldts';

import { escapeRegexLiteral } from 'src/common/escape-regex';
import { ACTIVE_OFFER_FILTER } from 'src/offer/active-offer-filter';
import { Offer } from 'src/offer/schemas/offer.schema';
import { countryEligibilityClause } from 'src/utils/country';

import { GolinkPort, type GolinkOfferRow } from './golink.port';

/**
 * Display and mint identity only. The same select GolinkResolveService
 * sent before the move.
 */
const GOLINK_OFFER_SELECT =
  '_id offer_id merchant_id source offer_name offer_name_display lookup_value ' +
  'commission_store product_type logo logo_circle logo_mobile logo_desktop banner banner_mobile';

/**
 * #2587 slice 1 — the one catalog matcher for a pasted link, shared by
 * GoGoLink's server resolver and Compare's rank. It used to live privately in
 * `CompareService`, while GoGoLink re-implemented the same decision on the
 * client.
 */

type NamedOffer = {
  offer_name?: string;
  offer_name_display?: string;
  lookup_value?: string;
};

function countryClauses(country: string | null | undefined) {
  const clause = country ? countryEligibilityClause(country) : null;
  return clause ? [clause] : [];
}

/**
 * Best live offer whose name or lookup slug contains the brand token, within
 * the country's eligible catalog. Shortest display name wins: "Shopee" beats
 * "Shopee Malaysia Campaign". Returns null when nothing matches.
 */
export async function findBrandTokenOffer<T extends NamedOffer>(
  offerModel: Model<Offer>,
  options: { brandToken: string; country?: string | null; select: string },
): Promise<T | null> {
  const safe = escapeRegexLiteral(options.brandToken);
  const rows = await offerModel
    .find({
      // The shared liveness rule, cashback guard (#2874) included.
      ...ACTIVE_OFFER_FILTER,
      // Both the eligibility clause and the brand-token match are `$or`s
      // (#2186), so they have to live in an `$and`. Spreading the country
      // clause beside a sibling `$or` key drops one of them outright — here
      // that would have widened every paste to the worldwide catalogue.
      $and: [
        ...countryClauses(options.country),
        {
          $or: [
            { offer_name: { $regex: safe, $options: 'i' } },
            { offer_name_display: { $regex: safe, $options: 'i' } },
            { lookup_value: { $regex: safe, $options: 'i' } },
          ],
        },
      ],
    })
    .select(options.select)
    .limit(20)
    .lean();

  const token = options.brandToken.toLowerCase();
  const candidates = (rows as unknown as T[]).filter((offer) =>
    [offer.offer_name_display, offer.offer_name, offer.lookup_value]
      .filter(Boolean)
      .join(' ')
      .toLowerCase()
      .includes(token),
  );
  if (candidates.length === 0) {
    return null;
  }
  return [...candidates].sort(
    (a, b) =>
      (a.offer_name_display ?? a.offer_name ?? '').length -
      (b.offer_name_display ?? b.offer_name ?? '').length,
  )[0];
}

/** The exact hosts a reviewed `merchant_domains` entry may name for a paste. */
function merchantDomainCandidates(hostname: string): string[] {
  const host = hostname
    .replace(/\.$/, '')
    .replace(/^www\./i, '')
    .toLowerCase();
  if (!host) {
    return [];
  }
  const registrable = getDomain(host);
  return [
    ...new Set([host, `www.${host}`, registrable].filter(Boolean)),
  ] as string[];
}

/**
 * Live offer whose admin-reviewed `merchant_domains` names this host or its
 * registrable domain. This is merchant identity, not a name guess, so it wins
 * over the brand-token match when present. Ambiguity (two offers claiming the
 * host) resolves to no match rather than a coin flip.
 */
async function findMerchantDomainOffer<T>(
  offerModel: Model<Offer>,
  options: { hostname: string; country?: string | null; select: string },
): Promise<T | null> {
  const candidates = merchantDomainCandidates(options.hostname);
  if (candidates.length === 0) {
    return null;
  }
  const rows = await offerModel
    .find({
      ...ACTIVE_OFFER_FILTER,
      merchant_domains: { $in: candidates },
      ...(countryClauses(options.country).length
        ? { $and: countryClauses(options.country) }
        : {}),
    } as never)
    .select(options.select)
    .limit(2)
    .lean();
  const list = rows as unknown as T[];
  return list.length === 1 ? list[0] : null;
}

/**
 * `GolinkPort` on MongoDB (#6397 Part 1). Both reads are the matchers the
 * resolver called before the move, with the same select. A store error is
 * rethrown.
 */
@Injectable()
export class MongoGolinkAdapter extends GolinkPort {
  constructor(
    @InjectModel(Offer.name) private readonly offerModel: Model<Offer>,
  ) {
    super();
  }

  findBrandTokenOffer(
    brandToken: string,
    country: string | null,
  ): Promise<GolinkOfferRow | null> {
    return findBrandTokenOffer<GolinkOfferRow>(this.offerModel, {
      brandToken,
      country,
      select: GOLINK_OFFER_SELECT,
    });
  }

  findMerchantDomainOffer(
    hostname: string,
    country: string | null,
  ): Promise<GolinkOfferRow | null> {
    return findMerchantDomainOffer<GolinkOfferRow>(this.offerModel, {
      hostname,
      country,
      select: GOLINK_OFFER_SELECT,
    });
  }
}

/** The GoGoLink port, on MongoDB, for the GoGoLink module's providers. */
export const GOLINK_PORT_PROVIDER: Provider = {
  provide: GolinkPort,
  useClass: MongoGolinkAdapter,
};
