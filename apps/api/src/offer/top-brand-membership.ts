import { BadRequestException } from '@nestjs/common';

import { MongoTopBrandMembershipAdapter } from './top-brand-membership.mongo.adapter';
import type { TopBrandMembershipPort } from './top-brand-membership.port';
import {
  MAX_TOP_BRANDS,
  normalizeTopBrandEntries,
  resolveDeviceBrandEntries,
} from './top-brand.contract';

/**
 * Keep curated Top brands config in sync with the offer Top Brand (`extra_store`)
 * toggle (#475). Appends to both device lists when enabled; pulls from all three
 * arrays when disabled. Throws when the curated list is full so the Brand Info
 * toggle cannot silently diverge from the Top brands page.
 *
 * Over `TopBrandMembershipPort` since #6463 Part 6: the rules are here, and
 * the database calls are the port's.
 */
export async function syncTopBrandMembership(
  port: TopBrandMembershipPort,
  offerId: string,
  enabled: boolean,
): Promise<void> {
  const id = String(offerId ?? '').trim();
  if (!id) return;

  if (!enabled) {
    await port.removeOffer(id);
    return;
  }

  const config = await port.findLists();
  const desktop = resolveDeviceBrandEntries(config, 'desktop');
  const mobile = resolveDeviceBrandEntries(config, 'mobile');
  const alreadyDesktop = desktop.some((row) => row.offerId === id);
  const alreadyMobile = mobile.some((row) => row.offerId === id);
  if (alreadyDesktop && alreadyMobile) return;

  const entry = { offerId: id, cashback: '' };
  if (!alreadyDesktop && desktop.length >= MAX_TOP_BRANDS) {
    throw new BadRequestException(
      `Top brands is limited to ${MAX_TOP_BRANDS} offers. Remove one from Top brands setup before enabling Top Brand.`,
    );
  }
  if (!alreadyMobile && mobile.length >= MAX_TOP_BRANDS) {
    throw new BadRequestException(
      `Top brands is limited to ${MAX_TOP_BRANDS} offers. Remove one from Top brands setup before enabling Top Brand.`,
    );
  }

  const nextDesktop = alreadyDesktop ? desktop : [...desktop, entry];
  const nextMobile = alreadyMobile ? mobile : [...mobile, entry];

  await port.replaceLists({
    brands: nextDesktop,
    brandsDesktop: nextDesktop,
    brandsMobile: nextMobile,
  });
}

/**
 * After saving the curated list, mirror membership onto Offer.extra_store so
 * the Brand Info Top Brand toggle matches the Top brands page (#475). The ids
 * are trimmed and counted once here; which of them name an offer is the
 * port's to decide.
 */
export async function mirrorTopBrandExtraStore(
  port: TopBrandMembershipPort,
  memberOfferIds: readonly string[],
): Promise<void> {
  await port.setExtraStoreMembers([
    ...new Set(memberOfferIds.map((id) => String(id ?? '').trim())),
  ]);
}

/**
 * Only the two methods the bridge below hands to the adapter, mirroring the
 * structural model types the helpers always took. Mongoose's `Model<T>` is
 * invariant in its filter types, so `Model<TopBrandConfig>` is not assignable
 * to `Model<TopBrandConfigLike & ...>` even though the schema satisfies the
 * contract. Depending on the shape instead keeps this helper decoupled from
 * the schema class and testable with a plain fake.
 */
type TopBrandConfigModelLike = {
  findOne: () => {
    lean: () => { exec: () => Promise<unknown> };
  };
  updateOne: (
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
    options?: Record<string, unknown>,
  ) => PromiseLike<unknown>;
};

type OfferModelLike = {
  updateMany: (
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
  ) => { exec: () => Promise<unknown> };
};

/**
 * The bridge below holds one of the two models. The call it makes never
 * reaches for the other, and this stands in for it so that a slip fails by
 * name instead of as a bare TypeError.
 */
const modelNotHeld = (name: string) =>
  new Proxy(
    {},
    {
      get() {
        throw new Error(
          `The top-brand membership bridge holds no ${name} model`,
        );
      },
    },
  ) as never;

/**
 * The model-first call `AdminService` still makes (#475). It wraps the model
 * it is given in `MongoTopBrandMembershipAdapter` and runs the rules over
 * that, so it sends the model the calls it always sent. Until #6402 moves
 * `AdminService` onto `TopBrandMembershipPort`, this keeps its callers
 * unchanged.
 */
export async function syncOfferTopBrandMembership(
  topBrandConfigModel: TopBrandConfigModelLike,
  offerId: string,
  enabled: boolean,
): Promise<void> {
  await syncTopBrandMembership(
    new MongoTopBrandMembershipAdapter(
      topBrandConfigModel as never,
      modelNotHeld('Offer'),
    ),
    offerId,
    enabled,
  );
}

/** The model-first call `AdminService` still makes, until #6402; see above. */
export async function mirrorTopBrandExtraStoreFlags(
  offerModel: OfferModelLike,
  memberOfferIds: readonly string[],
): Promise<void> {
  await mirrorTopBrandExtraStore(
    new MongoTopBrandMembershipAdapter(
      modelNotHeld('TopBrandConfig'),
      offerModel as never,
    ),
    memberOfferIds,
  );
}

/** Normalize union of device lists for mirrorTopBrandExtraStoreFlags. */
export function topBrandMemberIds(
  brandsDesktop: { offerId: string }[],
  brandsMobile: { offerId: string }[],
): string[] {
  return normalizeTopBrandEntries([...brandsDesktop, ...brandsMobile]).map(
    (row) => row.offerId,
  );
}
