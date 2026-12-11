import { Injectable, type Provider } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import { Types, type Model } from 'mongoose';
import type { Pool } from 'pg';

import { MULTI_LINK_PARTNER_SOURCES } from 'src/affiliate/multi-link-brands';
import { brandSlugTakenFilter } from 'src/brand/brand-slug';
import { Brand } from 'src/brand/schemas/brand.schema';
import { mongoSetUpdate } from 'src/common/mongo-query';
import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import {
  mongoSessionOf,
  POSTGRES_POOL_MISSING_MESSAGE,
} from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';
import { ACTIVE_OFFER_FILTER } from 'src/offer/active-offer-filter';
import { plainRows } from 'src/offer/offer-plain-rows';
import { Coupon } from 'src/offer/schemas/coupon.schema';
import { Offer } from 'src/offer/schemas/offer.schema';
import { FeeRate } from 'src/withdraw/schemas/feeRate.schema';

import { PostgresBrandPagesAdapter } from './brand-pages.postgres.adapter';

import {
  BRAND_PAGE_BRAND_FIELDS,
  BRAND_PAGE_OFFER_FIELDS,
} from './brand-page.util';
import {
  BrandPagesPort,
  type BrandInfoPatch,
  type BrandPageRow,
  type MainLinkEntry,
  type MainLinksChange,
  type ProgramInUseSnapshot,
  type ProgramOrderEntry,
  type SystemPick,
  type SystemPickGuard,
  type TakeoverBrandRow,
} from './brand-pages.port';
import { LINK_HEALTH_FIELDS } from './link-suggestion.util';

const oid = (value: string): Types.ObjectId => new Types.ObjectId(value);

const TAKEOVER_OFFER_FIELDS = `${BRAND_PAGE_OFFER_FIELDS} partner_hidden_reason`;
const AUTO_PICK_CANDIDATE_FIELDS =
  '_id brand_id source offer_name offer_name_display countries countries_iso is_global disabled status partner_availability cashback_allowed';

const orderEntryOf = (row: Record<string, unknown>): ProgramOrderEntry => {
  const offerIds = Array.isArray(row.offer_ids)
    ? (row.offer_ids as unknown[]).map((id) => String(id))
    : undefined;
  const inUse = row.in_use_offer_id;
  return {
    country: String(row.country),
    ...(offerIds ? { offer_ids: offerIds } : {}),
    in_use_offer_id:
      inUse === undefined ? undefined : inUse === null ? null : String(inUse),
    ...(typeof row.set_by === 'string' ? { set_by: row.set_by } : {}),
    ...(row.set_at instanceof Date ? { set_at: row.set_at } : {}),
  };
};

const rowOf = <T>(row: unknown): T => plainRows([row])[0] as T;
const rowsOf = <T>(rows: readonly unknown[]): T[] => plainRows(rows) as T[];

/** A main link as it is stored: its offer id an ObjectId; every other field, and the key order, as given. */
function storedMainLink(entry: MainLinkEntry): Record<string, unknown> {
  return { ...entry, offer_id: oid(entry.offer_id) };
}

/** Exact match filter for one `main_links` entry (`null` matches absent or null). */
function mainLinkEntryFilter(entry: MainLinkEntry): Record<string, unknown> {
  return {
    country: entry.country,
    offer_id: oid(entry.offer_id),
    set_by: entry.set_by ?? null,
    set_at: entry.set_at ?? null,
  };
}

/** A saved order as it is stored: its ids ObjectIds; every other field, and the key order, as given. */
function storedOrder(entry: ProgramOrderEntry): Record<string, unknown> {
  const stored: Record<string, unknown> = { ...entry };
  if (Array.isArray(entry.offer_ids)) {
    stored.offer_ids = entry.offer_ids.map(oid);
  }
  if (typeof entry.in_use_offer_id === 'string') {
    stored.in_use_offer_id = oid(entry.in_use_offer_id);
  }
  return stored;
}

/**
 * A pipeline `$set` value that drops a field's entries for `countries` and
 * adds `entries`, in one write. Entries for other countries are kept as
 * stored, not as read, so a colleague's save for another country survives.
 */
function replaceCountryEntries(
  field: 'main_links' | 'program_orders',
  countries: readonly string[],
  entries: readonly unknown[],
) {
  return {
    $concatArrays: [
      {
        $filter: {
          input: { $ifNull: [`$${field}`, []] },
          cond: { $not: [{ $in: ['$$this.country', countries] }] },
        },
      },
      // $literal: stored exactly as given, never read as a path.
      { $literal: entries },
    ],
  };
}

/**
 * `BrandPagesPort` on MongoDB (#6402 Part 40a & 40b): the `offers`, `brands`,
 * `coupons` and `feerates` collections. Each method sends the call
 * `BrandPagesService` (Part 40a) or `ProgramTakeoverService` and
 * `MainLinkAutoPickCron` (Part 40b, the 8 new methods) sent before the move,
 * call for call: the same filter,
 * projection, update and options, the same chain (`.lean()`, `.exec()`, or
 * the query awaited as it is), and the same number of arguments (the Brand
 * info write passes `{ session }` only in a transaction, and no third
 * argument at all without one, as the service's two branches did).
 * - Reads are lean and leave as plain rows, each ObjectId as its text
 *   (`offer-plain-rows.ts`). An id read hands to the store goes as the
 *   service handed it: as text where it passed text (the brand list's and
 *   the page's brand reads), as an ObjectId where it passed one.
 * - The four main-link and order writes are the same update pipelines,
 *   built here (`replaceCountryEntries`); the ids in their entries are
 *   stored as ObjectIds, as the service stored the ObjectIds it read.
 * - No call is caught: a store error, a unique key refusing a slug included,
 *   leaves as the driver threw it.
 */
@Injectable()
export class MongoBrandPagesAdapter extends BrandPagesPort {
  constructor(
    @InjectModel(Offer.name) private readonly offerModel: Model<Offer>,
    @InjectModel(Brand.name) private readonly brandModel: Model<Brand>,
    @InjectModel(Coupon.name) private readonly couponModel: Model<Coupon>,
    @InjectModel(FeeRate.name) private readonly feeRateModel: Model<FeeRate>,
  ) {
    super();
  }

  // -------------------------------------------------------------------
  // Reads
  // -------------------------------------------------------------------

  async everyOffer(): Promise<BrandPageRow[]> {
    const rows = await this.offerModel.find({}, BRAND_PAGE_OFFER_FIELDS).lean();
    return rowsOf<BrandPageRow>(rows);
  }

  async brandsByIds(brandIds: readonly string[]): Promise<BrandPageRow[]> {
    const rows = await this.brandModel
      .find({ _id: { $in: [...brandIds] } }, BRAND_PAGE_BRAND_FIELDS)
      .lean();
    return rowsOf<BrandPageRow>(rows);
  }

  async brandForPage(brandId: string): Promise<BrandPageRow | null> {
    const row = await this.brandModel
      .findById(brandId, BRAND_PAGE_BRAND_FIELDS)
      .lean();
    return row ? rowOf<BrandPageRow>(row) : null;
  }

  async offersOfBrand(brandId: string): Promise<BrandPageRow[]> {
    const rows = await this.offerModel
      .find(
        { brand_id: new Types.ObjectId(brandId) },
        `${BRAND_PAGE_OFFER_FIELDS} ${LINK_HEALTH_FIELDS}`,
      )
      .lean();
    return rowsOf<BrandPageRow>(rows);
  }

  async slugTakenByAnotherBrand(
    slug: string,
    brandId: string,
  ): Promise<boolean> {
    const taken = await this.brandModel
      .findOne(brandSlugTakenFilter(slug, oid(brandId)))
      .lean();
    return !!taken;
  }

  async unarchivedCouponsOf(
    offerIds: readonly string[],
  ): Promise<Array<Readonly<Record<string, unknown>>>> {
    const rows = await this.couponModel
      .find({
        archived_at: { $exists: false },
        offer_id: { $in: offerIds.map(oid) },
      })
      .lean();
    return rowsOf<Readonly<Record<string, unknown>>>(rows);
  }

  async firstFeeRate(): Promise<Readonly<Record<string, unknown>> | null> {
    const row = await this.feeRateModel.findOne().lean().exec();
    return row ? rowOf<Readonly<Record<string, unknown>>>(row) : null;
  }

  async brandsWithSavedProgramOrders(): Promise<readonly string[]> {
    const rows = await this.brandModel
      .find({ 'program_orders.0': { $exists: true } }, '_id')
      .lean();
    return rowsOf<BrandPageRow>(rows).map((row) => row._id);
  }

  async brandForProgramTakeover(
    brandId: string,
  ): Promise<TakeoverBrandRow | null> {
    const row = await this.brandModel
      .findById(brandId, '_id brand_name program_orders')
      .lean();
    if (!row) return null;
    const plain = rowOf<Record<string, unknown>>(row);
    const orders = Array.isArray(plain.program_orders)
      ? (plain.program_orders as Record<string, unknown>[]).map(orderEntryOf)
      : undefined;
    return {
      _id: String(plain._id),
      ...(typeof plain.brand_name === 'string'
        ? { brand_name: plain.brand_name }
        : {}),
      ...(orders ? { program_orders: orders } : {}),
    };
  }

  async offersForProgramTakeover(brandId: string): Promise<BrandPageRow[]> {
    const rows = await this.offerModel
      .find({ brand_id: oid(brandId) }, TAKEOVER_OFFER_FIELDS)
      .lean();
    return rowsOf<BrandPageRow>(rows);
  }

  async multiLinkAutoPickCandidates(): Promise<BrandPageRow[]> {
    const rows = await this.offerModel
      .find(
        {
          ...ACTIVE_OFFER_FILTER,
          source: { $in: [...MULTI_LINK_PARTNER_SOURCES] },
          brand_id: { $ne: null },
        },
        AUTO_PICK_CANDIDATE_FIELDS,
      )
      .lean();
    return rowsOf<BrandPageRow>(rows);
  }

  async brandIdsOfOffers(
    offerIds: readonly string[],
  ): Promise<readonly string[]> {
    const rows = await this.offerModel
      .find({ _id: { $in: offerIds.map(oid) } }, 'brand_id')
      .lean();
    return rowsOf<BrandPageRow>(rows)
      .map((row) => row.brand_id)
      .filter((id): id is string => typeof id === 'string' && !!id);
  }

  async brandIdOfOffer(offerId: string): Promise<string | null> {
    const row = await this.offerModel.findById(offerId, 'brand_id').lean();
    if (!row) return null;
    const brandId = rowOf<BrandPageRow>(row).brand_id;
    return typeof brandId === 'string' && brandId ? brandId : null;
  }

  async brandsWithOfferInProgramOrders(
    offerId: string,
  ): Promise<readonly string[]> {
    const rows = await this.brandModel
      .find({ 'program_orders.offer_ids': oid(offerId) }, '_id')
      .lean();
    return rowsOf<BrandPageRow>(rows).map((row) => row._id);
  }

  // -------------------------------------------------------------------
  // Writes
  // -------------------------------------------------------------------

  async writeBrandSlug(
    brandId: string,
    slug: string,
    formerSlugs: readonly string[],
  ): Promise<'written' | 'missing'> {
    const updated = await this.brandModel
      .findByIdAndUpdate(
        oid(brandId),
        mongoSetUpdate({
          brand_slug: slug,
          former_slugs: [...formerSlugs],
        }),
        { returnDocument: 'after', runValidators: true },
      )
      .exec();
    return updated ? 'written' : 'missing';
  }

  async writeBrandInfo(
    offerIds: readonly string[],
    patch: BrandInfoPatch,
    tx: TransactionToken | null,
  ): Promise<void> {
    await this.offerModel
      .updateMany(
        { _id: { $in: offerIds.map(oid) } },
        mongoSetUpdate(patch),
        // The legacy write passed no options at all; the transaction's, its session.
        ...(tx ? ([{ session: mongoSessionOf(tx) }] as const) : ([] as const)),
      )
      .exec();
  }

  async replaceProgramOrder(
    brandId: string,
    order: ProgramOrderEntry,
  ): Promise<void> {
    await this.brandModel.updateOne(
      { _id: oid(brandId) },
      [
        {
          $set: {
            program_orders: replaceCountryEntries(
              'program_orders',
              [order.country],
              [storedOrder(order)],
            ),
          },
        },
      ],
      // Mongoose refuses an update pipeline without this.
      { updatePipeline: true },
    );
  }

  async replaceMainLinks(
    brandId: string,
    change: MainLinksChange,
  ): Promise<void> {
    const { cleared, mainLinks, orders } = change;
    await this.brandModel.updateOne(
      { _id: oid(brandId) },
      [
        {
          $set: {
            main_links: replaceCountryEntries(
              'main_links',
              cleared,
              mainLinks.map(storedMainLink),
            ),
            ...(orders.length
              ? {
                  program_orders: replaceCountryEntries(
                    'program_orders',
                    orders.map((o) => o.country),
                    orders.map(storedOrder),
                  ),
                }
              : {}),
          },
        },
      ],
      // Mongoose refuses an update pipeline without this.
      { updatePipeline: true },
    );
  }

  async saveSystemPick(
    brandId: string,
    pick: SystemPick,
    guard: SystemPickGuard,
  ): Promise<boolean> {
    const { country } = pick;
    const replacing = guard.replacing ?? [];
    const allowedBrandWide = guard.allowedBrandWide ?? [];
    const brandWideElemMatch: Record<string, unknown> = {
      country: guard.brandWide,
      offer_id: { $in: guard.offerIds.map(oid) },
      ...(allowedBrandWide.length
        ? { $nor: allowedBrandWide.map(mainLinkEntryFilter) }
        : {}),
    };
    const norClauses: Array<Record<string, unknown>> = [
      { main_links: { $elemMatch: brandWideElemMatch } },
    ];
    let filter: Record<string, unknown>;
    if (replacing.length) {
      norClauses.push({
        main_links: {
          $elemMatch: {
            country,
            $nor: replacing.map(mainLinkEntryFilter),
          },
        },
      });
      filter = {
        _id: oid(brandId),
        'program_orders.country': { $ne: country },
        $and: replacing.map((entry) => ({
          main_links: { $elemMatch: mainLinkEntryFilter(entry) },
        })),
        $nor: norClauses,
      };
    } else {
      filter = {
        _id: oid(brandId),
        // Nobody chose for the country since it was read: no pick of its
        // own, no saved order, no brand-wide pick of a link that works here.
        'main_links.country': { $ne: country },
        'program_orders.country': { $ne: country },
        $nor: norClauses,
      };
    }
    const result = await this.brandModel.updateOne(
      filter,
      [
        {
          $set: {
            main_links: replaceCountryEntries(
              'main_links',
              [country],
              [storedMainLink(pick)],
            ),
          },
        },
      ],
      // Mongoose refuses an update pipeline without this.
      { updatePipeline: true },
    );
    return Number(result?.modifiedCount) > 0;
  }

  async takeBackSystemPick(
    brandId: string,
    pick: SystemPick,
    restore?: readonly MainLinkEntry[],
  ): Promise<void> {
    const entry = storedMainLink(pick);
    const same = (field: keyof SystemPick) => ({
      $eq: [`$$this.${field}`, { $literal: entry[field] }],
    });
    const withoutPick = {
      $filter: {
        input: { $ifNull: ['$main_links', []] },
        cond: {
          $not: [
            {
              $and: [
                same('country'),
                same('offer_id'),
                same('set_by'),
                same('set_at'),
              ],
            },
          ],
        },
      },
    };
    const hasRestore = (restore?.length ?? 0) > 0;
    const pickFilter = mainLinkEntryFilter(pick);
    await this.brandModel.updateOne(
      hasRestore
        ? {
            _id: oid(brandId),
            'program_orders.country': { $ne: pick.country },
            main_links: { $elemMatch: pickFilter },
            $nor: [
              {
                main_links: {
                  $elemMatch: {
                    country: pick.country,
                    $nor: [pickFilter],
                  },
                },
              },
            ],
          }
        : { _id: oid(brandId) },
      [
        {
          $set: {
            main_links: hasRestore
              ? {
                  $concatArrays: [
                    withoutPick,
                    { $literal: restore!.map(storedMainLink) },
                  ],
                }
              : withoutPick,
          },
        },
      ],
      { updatePipeline: true },
    );
  }

  async moveProgramInUseSnapshot(
    brandId: string,
    snapshot: ProgramInUseSnapshot,
  ): Promise<boolean> {
    const {
      country,
      setAt,
      knownPrevious,
      previousInUseOfferId,
      nextInUseOfferId,
    } = snapshot;
    const nextStored = nextInUseOfferId === null ? null : oid(nextInUseOfferId);
    const result = await this.brandModel.updateOne(
      { _id: oid(brandId) },
      {
        $set: {
          'program_orders.$[o].in_use_offer_id': nextStored,
        },
      },
      {
        arrayFilters: [
          {
            'o.country': country,
            'o.set_at': setAt ?? null,
            'o.in_use_offer_id': knownPrevious
              ? previousInUseOfferId
                ? oid(previousInUseOfferId)
                : null
              : { $exists: false },
          },
        ],
      },
    );
    return Number(result?.modifiedCount) > 0;
  }
}

/** The provider every module that builds `BrandPagesService` lists. */
export const BRAND_PAGES_PORT_PROVIDER: Provider = {
  provide: BrandPagesPort,
  useFactory: (
    pool?: Pool | null,
    offerModel?: Model<Offer>,
    brandModel?: Model<Brand>,
    couponModel?: Model<Coupon>,
    feeRateModel?: Model<FeeRate>,
  ): BrandPagesPort => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pool) throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      return new PostgresBrandPagesAdapter(pool);
    }
    if (!offerModel || !brandModel || !couponModel || !feeRateModel) {
      throw new Error('Models are missing for BrandPagesPort');
    }
    return new MongoBrandPagesAdapter(
      offerModel,
      brandModel,
      couponModel,
      feeRateModel,
    );
  },
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(Offer.name), optional: true },
    { token: getModelToken(Brand.name), optional: true },
    { token: getModelToken(Coupon.name), optional: true },
    { token: getModelToken(FeeRate.name), optional: true },
  ],
};
