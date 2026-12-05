import { Types, type Model } from 'mongoose';

import type { Brand } from 'src/brand/schemas/brand.schema';

import { MongoBrandReadAdapter } from 'src/brand/brand-read.mongo.adapter';
import type { BrandNameLookupPort } from './brand-name-lookup.port';
import { resolveCustomerOfferName } from './offer-display-name';

/*
 * #2839 follow-up, re-landed for #2872: the customer-facing shop name for
 * surfaces that read offers outside `OfferService.projectLinkedBrandPresentation`
 * (coupons, quests, the missing-order claim form). Same rule as the browse and
 * shop reads: the linked, enabled Brand's name wins, else the display or partner
 * name with the programme text stripped (`offer-display-name.ts`).
 *
 * Read time only. Admin reads never call this, so editors keep seeing the
 * stored `offer_name` / `offer_name_display`.
 */

/** The only part of a Brand model these helpers use. */
type LinkedBrandNameReader = {
  find(filter: Record<string, unknown>): {
    select(fields: string): { lean(): PromiseLike<unknown> };
  };
};

/** Linked Brand id -> brand_name, for enabled brands with a name only. */
export type LinkedBrandNames = ReadonlyMap<string, string>;

const NO_BRAND_NAMES: LinkedBrandNames = new Map();

function brandIdOf(offer: unknown): string | null {
  if (!offer || typeof offer !== 'object') return null;
  const raw = (offer as { brand_id?: unknown }).brand_id;
  if (raw === null || raw === undefined || raw === '') return null;
  const value =
    typeof raw === 'object' && '_id' in (raw as object)
      ? (raw as { _id: unknown })._id
      : raw;
  const text =
    value instanceof Types.ObjectId ? value.toHexString() : String(value);
  return Types.ObjectId.isValid(text) ? text : null;
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

/**
 * One query for the enabled Brands the given offers link to. Offers without a
 * valid `brand_id`, and a missing model, cost nothing and yield no names.
 */
export async function loadLinkedBrandNames(
  brandModel: LinkedBrandNameReader | null | undefined,
  offers: Iterable<unknown>,
): Promise<LinkedBrandNames> {
  if (!brandModel) return NO_BRAND_NAMES;
  return loadLinkedBrandNamesFrom(
    MongoBrandReadAdapter.forPublicReads(brandModel as unknown as Model<Brand>),
    offers,
  );
}

/**
 * `loadLinkedBrandNames` over the brand-name port, for a caller that holds the
 * port and no model (`OfferService`, #6463 Part 13). The same single query for
 * the same ids, in the order the offers name them.
 */
export async function loadLinkedBrandNamesFrom(
  lookup: BrandNameLookupPort,
  offers: Iterable<unknown>,
): Promise<LinkedBrandNames> {
  const ids = new Set<string>();
  for (const offer of offers) {
    const id = brandIdOf(offer);
    if (id) ids.add(id);
  }
  if (ids.size === 0) return NO_BRAND_NAMES;
  const rows = await lookup.findEnabledBrandNames([...ids]);
  const names = new Map<string, string>();
  for (const row of rows) {
    const name = text(row.brand_name)?.trim();
    if (row.id && name) names.set(row.id, name);
  }
  return names;
}

/** The name a customer sees for this offer. '' only when every source is. */
export function customerOfferName(
  offer: unknown,
  brandNames: LinkedBrandNames = NO_BRAND_NAMES,
): string {
  if (!offer || typeof offer !== 'object') return '';
  const row = offer as {
    offer_name_display?: unknown;
    offer_name?: unknown;
  };
  const brandId = brandIdOf(offer);
  return resolveCustomerOfferName({
    brandName: brandId ? brandNames.get(brandId) : undefined,
    offer_name_display: text(row.offer_name_display),
    offer_name: text(row.offer_name),
  });
}

/**
 * A copy of the offer whose `offer_name_display` is the customer-facing name.
 * `offer_name` stays the stored partner name, as on the browse reads.
 */
export function withCustomerOfferName<T extends object>(
  offer: T,
  brandNames: LinkedBrandNames = NO_BRAND_NAMES,
): T {
  return { ...offer, offer_name_display: customerOfferName(offer, brandNames) };
}
