import { Injectable, type Provider } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import { Types, type ClientSession, type Model } from 'mongoose';
import type { Pool } from 'pg';

import {
  requirePlainString,
  requireStrictFiniteNumber,
} from 'src/common/mongo-query';
import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { Brand } from 'src/brand/schemas/brand.schema';
import { BrandRoute } from 'src/brand/schemas/brand-route.schema';
import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import {
  duplicateIn,
  isMongoDuplicateKey,
  mongoSessionOf,
  POSTGRES_POOL_MISSING_MESSAGE,
} from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';
import { plainRows } from 'src/offer/offer-plain-rows';
import { Offer } from 'src/offer/schemas/offer.schema';

import {
  BRAND_PAGE_BRAND_FIELDS,
  BRAND_PAGE_OFFER_FIELDS,
} from '../brand-pages/brand-page.util';
import {
  BrandGroupingPort,
  type BrandCopy,
  type BrandRow,
  type BrandSlugRow,
  type GroupingActorRow,
  type GroupingRow,
  type GroupingScope,
  type InvolveOfferRow,
  type MediaField,
  type NewBrand,
  type NewGrouping,
  type OfferFields,
  type OfferRow,
  type RouteRow,
} from './brand-grouping.port';
import { PostgresBrandGroupingAdapter } from './brand-grouping.postgres.adapter';
import {
  BrandGrouping,
  type BrandGroupingBrandSnapshot,
  type BrandGroupingUndoResult,
} from './brand-grouping.schema';
import {
  duplicateHeldElsewhereOf,
  type InvolveDuplicateRead,
  involveDuplicateFilter,
  rowsSplitFromDuplicateOf,
} from './involve-duplicate';

// #5549: `offer_id` tells Involve's duplicate rows of one campaign apart.
const OFFER_FIELDS = `${BRAND_PAGE_OFFER_FIELDS} logo_asset banner_asset offer_id`;
const MARKET_FIELDS = 'countries countries_iso';
const BRAND_FIELDS = `${BRAND_PAGE_BRAND_FIELDS} brand_slug disabled`;

const oid = (value: string): Types.ObjectId => new Types.ObjectId(value);
const maybeOid = (value: string | null): Types.ObjectId | null =>
  value === null ? null : oid(value);

const fieldsOf = (fields: OfferFields): string =>
  fields === 'planner' ? OFFER_FIELDS : MARKET_FIELDS;

/** The session of a transaction, or null: `.session(null)` is the query's "none". */
const sessionOrNull = (tx: TransactionToken | null): ClientSession | null =>
  tx ? mongoSessionOf(tx) : null;

/** A write's options: the session, or nothing at all, as the service passed them. */
const optionsOf = (
  tx: TransactionToken | null,
): { session: ClientSession } | undefined =>
  tx ? { session: mongoSessionOf(tx) } : undefined;

/**
 * The duplicate filter (`involveDuplicateFilter`) is built from the rows it is
 * given, and the service gave the helpers rows with ObjectId ids: it still
 * gets them, so the call sent is the one the helpers sent.
 */
const withObjectIds = (rows: readonly InvolveOfferRow[]) =>
  rows.map((row) => ({ ...row, _id: oid(row._id) }));

const rowOf = <T>(row: unknown): T => plainRows([row])[0] as T;
const rowsOf = <T>(rows: readonly unknown[]): T[] => plainRows(rows) as T[];

/** Sets each field to its snapshot value, or removes it when it had none. */
function restoreUpdate(
  snapshot: BrandGroupingBrandSnapshot,
  fields: readonly MediaField[],
): Record<string, Record<string, unknown>> {
  const $set: Record<string, unknown> = {};
  const $unset: Record<string, 1> = {};
  for (const field of fields) {
    const assetField = `${field}_asset` as const;
    if (snapshot[field]) $set[field] = snapshot[field];
    else $unset[field] = 1;
    if (snapshot[assetField]) $set[assetField] = snapshot[assetField];
    else $unset[assetField] = 1;
  }
  return {
    ...(Object.keys($set).length ? { $set } : {}),
    ...(Object.keys($unset).length ? { $unset } : {}),
  };
}

/**
 * The stored brands a copy holds, whole. A copy is an opaque handle: this
 * adapter keeps the brand's row (every field it had, a field the schema does
 * not name included) here, and only it reads it back.
 */
const COPIES = new WeakMap<BrandCopy, Record<string, unknown>>();

function storedBrandOf(copy: BrandCopy): Record<string, unknown> {
  const brand = COPIES.get(copy);
  if (!brand) throw new TypeError('not a MongoDB brand copy');
  return brand;
}

/**
 * A unique key refused a create. In a transaction that ends it
 * (`duplicateIn` poisons the token), outside one it is the same error with
 * nothing to end. Any other error leaves as the store threw it.
 */
function refusedCreate(error: unknown, tx: TransactionToken | null): never {
  if (!isMongoDuplicateKey(error)) throw error;
  throw tx
    ? duplicateIn(tx, error)
    : new DuplicateKeyError(undefined, { cause: error });
}

/**
 * `BrandGroupingPort` on MongoDB (#6402 Part 37): the `offers`, `brands`,
 * `brand_routes` and `brand_groupings` collections. Each method sends the call
 * `BrandGroupingService` sent before the move, call for call: the same filter,
 * projection, sort, limit and options, the same chain in the same order (and
 * the same `.lean()`, `.exec()` or awaited query), and the same number of
 * arguments (a write that ran in the unit passes its options, which are
 * absent without a session; a put-back after a legacy failure passes none):
 * - reads are lean and leave as plain rows, each ObjectId as its text
 *   (`offer-plain-rows.ts`); a read inside the unit chains
 *   `.session(session ?? null)`;
 * - a write inside the unit passes `{ session }`, or `undefined`, as its last
 *   argument; a conditional write answers whether `matchedCount` was 1;
 * - the two creates are the only calls a unique key can refuse: a duplicate
 *   (11000, 11001 or a duplicate among `writeErrors`) becomes
 *   `DuplicateKeyError`, and ends the transaction when there is one. The
 *   service read only 11000 before the move; the other two forms come from
 *   old servers and bulk writes, and no write here sends them.
 *
 * The Involve duplicate reads and holds (`offersSplitFromDuplicate`,
 * `duplicateHeldElsewhere`, `holdDuplicates`) are this adapter's own
 * offer-model calls, sent as the helpers of `involve-duplicate.ts` sent them
 * (#6402 Part 39); that file keeps the filter and the decisions
 * (`involveDuplicateFilter`, `rowsSplitFromDuplicateOf`,
 * `duplicateHeldElsewhereOf`).
 * The brand a copy holds is read whole and put back with the raw driver
 * (`collection.insertOne`), as Undo did, so the row comes back exactly as it
 * was.
 */
@Injectable()
export class MongoBrandGroupingAdapter extends BrandGroupingPort {
  constructor(
    @InjectModel(Offer.name) private readonly offerModel: Model<Offer>,
    @InjectModel(Brand.name) private readonly brandModel: Model<Brand>,
    @InjectModel(BrandGrouping.name)
    private readonly groupingModel: Model<BrandGrouping>,
    @InjectModel(BrandRoute.name)
    private readonly routeModel: Model<BrandRoute>,
  ) {
    super();
  }

  // -------------------------------------------------------------------
  // Reads outside a transaction
  // -------------------------------------------------------------------

  async findGroupingByRequest(requestId: string): Promise<GroupingRow | null> {
    const safeRequestId = requirePlainString(requestId, 'request id');
    const row = await this.groupingModel
      .findOne({ request_id: safeRequestId })
      .lean();
    return row ? rowOf<GroupingRow>(row) : null;
  }

  async findGrouping(groupingId: string): Promise<GroupingRow | null> {
    const row = await this.groupingModel.findById(oid(groupingId)).lean();
    return row ? rowOf<GroupingRow>(row) : null;
  }

  async listGroupings(
    scope: GroupingScope,
    limit: number,
  ): Promise<GroupingRow[]> {
    const safeLimit = requireStrictFiniteNumber(limit, 'limit');
    const filter: Record<string, unknown> = {};
    if (scope.by === 'market') {
      filter.country = requirePlainString(scope.market, 'market');
    } else if (scope.by === 'markets') {
      filter.country = {
        $in: scope.markets.map((m) => requirePlainString(m, 'market')),
      };
    }
    const rows = await this.groupingModel
      .find(filter)
      .sort({ applied_at: -1 })
      .limit(safeLimit)
      .lean();
    return rowsOf<GroupingRow>(rows);
  }

  async offersByIds(
    offerIds: readonly string[],
    fields: OfferFields,
  ): Promise<OfferRow[]> {
    const rows = await this.offerModel
      .find({ _id: { $in: offerIds.map(oid) } }, fieldsOf(fields))
      .lean();
    return rowsOf<OfferRow>(rows);
  }

  async offersOfBrand(
    brandId: string,
    fields: OfferFields,
  ): Promise<OfferRow[]> {
    const rows = await this.offerModel
      .find({ brand_id: oid(brandId) }, fieldsOf(fields))
      .lean();
    return rowsOf<OfferRow>(rows);
  }

  async offersOfBrands(brandIds: readonly string[]): Promise<OfferRow[]> {
    const rows = await this.offerModel
      .find({ brand_id: { $in: brandIds.map(oid) } }, OFFER_FIELDS)
      .lean();
    return rowsOf<OfferRow>(rows);
  }

  async brandById(brandId: string): Promise<BrandRow | null> {
    const row = await this.brandModel
      .findById(oid(brandId), BRAND_FIELDS)
      .lean();
    return row ? rowOf<BrandRow>(row) : null;
  }

  async brandsByIds(brandIds: readonly string[]): Promise<BrandRow[]> {
    const rows = await this.brandModel
      .find({ _id: { $in: brandIds.map(oid) } }, BRAND_FIELDS)
      .lean();
    return rowsOf<BrandRow>(rows);
  }

  async brandBySlug(slug: string): Promise<BrandSlugRow | null> {
    const row = await this.brandModel
      .findOne({ brand_slug: slug }, '_id brand_name')
      .lean();
    return row ? rowOf<BrandSlugRow>(row) : null;
  }

  async routesBetween(
    brandIds: readonly string[],
    offerIds: readonly string[],
  ): Promise<RouteRow[]> {
    const rows = await this.routeModel
      .find(
        {
          brand_id: { $in: brandIds.map(oid) },
          integration_id: { $in: offerIds.map(oid) },
        },
        'brand_id integration_id',
      )
      .lean();
    return rowsOf<RouteRow>(rows);
  }

  async offersSplitFromDuplicate(
    rows: readonly InvolveOfferRow[],
    brandId: string | null,
  ): Promise<ReadonlySet<string>> {
    const offerRows = withObjectIds(rows);
    const filter = involveDuplicateFilter(offerRows);
    if (!filter) return new Set();
    const duplicates = (await this.offerModel
      .find(filter as never)
      .select('offer_id brand_id')
      .lean()
      .exec()) as unknown as InvolveDuplicateRead[];
    return rowsSplitFromDuplicateOf(offerRows, duplicates, brandId);
  }

  // -------------------------------------------------------------------
  // Reads inside the write unit
  // -------------------------------------------------------------------

  async countRoutesToLink(
    brandId: string,
    offerId: string,
    tx: TransactionToken | null,
  ): Promise<number> {
    return this.routeModel
      .countDocuments({ brand_id: oid(brandId), integration_id: oid(offerId) })
      .session(sessionOrNull(tx))
      .exec();
  }

  async countRoutes(
    brandId: string,
    tx: TransactionToken | null,
  ): Promise<number> {
    return this.routeModel
      .countDocuments({ brand_id: oid(brandId) })
      .session(sessionOrNull(tx))
      .exec();
  }

  async countLinks(
    brandId: string,
    tx: TransactionToken | null,
  ): Promise<number> {
    return this.offerModel
      .countDocuments({ brand_id: oid(brandId) })
      .session(sessionOrNull(tx))
      .exec();
  }

  async countGroupingsMovingOut(
    brandId: string,
    tx: TransactionToken | null,
  ): Promise<number> {
    return this.groupingModel
      .countDocuments({
        status: 'applied',
        'links.before_brand_id': oid(brandId),
      })
      .session(sessionOrNull(tx))
      .exec();
  }

  async involveFieldsOf(
    offerIds: readonly string[],
    tx: TransactionToken | null,
  ): Promise<InvolveOfferRow[]> {
    const rows = await this.offerModel
      .find({ _id: { $in: offerIds.map(oid) } }, 'source offer_id')
      .session(sessionOrNull(tx))
      .lean();
    return rowsOf<InvolveOfferRow>(rows);
  }

  async copyBrand(
    brandId: string,
    tx: TransactionToken | null,
  ): Promise<BrandCopy | null> {
    const brand = await this.brandModel
      .findById(oid(brandId))
      .session(sessionOrNull(tx))
      .lean();
    if (!brand) return null;
    const copy: BrandCopy = { kind: 'brand-copy' };
    COPIES.set(copy, brand as unknown as Record<string, unknown>);
    return copy;
  }

  async duplicateHeldElsewhere(
    rows: readonly InvolveOfferRow[],
    brandId: string,
    tx: TransactionToken | null,
  ): Promise<{ row: string; duplicate: string; brand: string } | null> {
    const offerRows = withObjectIds(rows);
    const filter = involveDuplicateFilter(offerRows);
    if (!filter) return null;
    const duplicates = (await this.offerModel
      .find(filter as never)
      .select('offer_id brand_id')
      .session(sessionOrNull(tx))
      .lean()
      .exec()) as unknown as InvolveDuplicateRead[];
    return duplicateHeldElsewhereOf(offerRows, duplicates, oid(brandId));
  }

  // -------------------------------------------------------------------
  // Writes inside the write unit
  // -------------------------------------------------------------------

  newBrandId(): string {
    return new Types.ObjectId().toHexString();
  }

  async createBrand(
    brand: NewBrand,
    tx: TransactionToken | null,
  ): Promise<void> {
    const options = optionsOf(tx);
    try {
      await this.brandModel.create(
        [
          {
            _id: oid(brand._id),
            brand_name: brand.brand_name,
            brand_slug: brand.brand_slug,
            default_country: brand.default_country,
            is_global: false,
            description: '',
            categories: [],
            ...(brand.logo
              ? { logo: brand.logo.url, logo_asset: brand.logo.asset }
              : {}),
            ...(brand.banner
              ? { banner: brand.banner.url, banner_asset: brand.banner.asset }
              : {}),
          },
        ],
        options,
      );
    } catch (error) {
      refusedCreate(error, tx);
    }
  }

  async setBrandMedia(
    brandId: string,
    fields: readonly MediaField[],
    from: BrandGroupingBrandSnapshot,
    to: BrandGroupingBrandSnapshot,
    tx: TransactionToken | null,
  ): Promise<boolean> {
    const filter: Record<string, unknown> = { _id: oid(brandId) };
    const $set: Record<string, unknown> = {};
    for (const field of fields) {
      const assetField = `${field}_asset` as const;
      filter[field] = from[field] ?? null;
      $set[field] = to[field];
      $set[assetField] = to[assetField] ?? null;
    }
    const res = await this.brandModel.updateOne(
      filter,
      { $set },
      optionsOf(tx),
    );
    return res.matchedCount === 1;
  }

  async moveLink(
    offerId: string,
    from: string | null,
    to: string,
    tx: TransactionToken | null,
  ): Promise<boolean> {
    const res = await this.offerModel.updateOne(
      { _id: oid(offerId), brand_id: maybeOid(from) },
      { $set: { brand_id: oid(to) } },
      optionsOf(tx),
    );
    return res.matchedCount === 1;
  }

  async holdDuplicates(
    rows: readonly InvolveOfferRow[],
    brandId: string,
    tx: TransactionToken | null,
  ): Promise<boolean> {
    const offerRows = withObjectIds(rows);
    const holder = oid(brandId);
    // Read before the early return: a token no unit made is refused even when
    // no row is an Involve row, as the adapter refused it before Part 39.
    const session = sessionOrNull(tx);
    const filter = involveDuplicateFilter(offerRows);
    if (!filter) return true;
    const duplicates = (await this.offerModel
      .find(filter as never)
      .select('_id')
      .session(session)
      .lean()
      .exec()) as unknown as Array<{ _id: Types.ObjectId }>;
    // Written, not only read: a racing grouping, Attach or join of the
    // duplicate then conflicts with this write unit. Only `updatedAt` changes.
    for (const duplicate of duplicates) {
      const res = await this.offerModel.updateOne(
        { _id: duplicate._id, brand_id: { $in: [null, holder] } },
        { $set: { updatedAt: new Date() } },
        session ? { session } : undefined,
      );
      if (res.matchedCount !== 1) return false;
    }
    return true;
  }

  async touchLiveBrand(
    brandId: string,
    tx: TransactionToken | null,
  ): Promise<boolean> {
    const res = await this.brandModel.updateOne(
      { _id: oid(brandId), disabled: { $ne: true } },
      { $set: { updatedAt: new Date() } },
      optionsOf(tx),
    );
    return res.matchedCount === 1;
  }

  async createGrouping(
    record: NewGrouping,
    tx: TransactionToken | null,
  ): Promise<string> {
    const options = optionsOf(tx);
    const stored: BrandGrouping = {
      request_id: record.request_id,
      payload_hash: record.payload_hash,
      country: record.country,
      brand_id: oid(record.brand_id),
      brand_created: record.brand_created,
      links: record.links.map((link) => ({
        offer_id: oid(link.offer_id),
        before_brand_id: maybeOid(link.before_brand_id),
      })),
      brand_before: record.brand_before,
      brand_after: record.brand_after,
      status: record.status,
      applied_by: record.applied_by,
      applied_at: record.applied_at,
    };
    try {
      const [created] = await this.groupingModel.create([stored], options);
      return String(created._id);
    } catch (error) {
      return refusedCreate(error, tx);
    }
  }

  async revertLink(
    offerId: string,
    from: string,
    to: string | null,
    tx: TransactionToken | null,
  ): Promise<boolean> {
    const res = await this.offerModel.updateOne(
      { _id: oid(offerId), brand_id: oid(from) },
      to ? { $set: { brand_id: oid(to) } } : { $unset: { brand_id: 1 } },
      optionsOf(tx),
    );
    return res.matchedCount === 1;
  }

  async deleteBrand(
    brandId: string,
    tx: TransactionToken | null,
  ): Promise<void> {
    await this.brandModel.deleteOne({ _id: oid(brandId) }, optionsOf(tx));
  }

  async reinsertBrand(
    copy: BrandCopy,
    tx: TransactionToken | null,
  ): Promise<void> {
    await this.brandModel.collection.insertOne(
      storedBrandOf(copy),
      optionsOf(tx),
    );
  }

  async restoreBrandMedia(
    brandId: string,
    fields: readonly MediaField[],
    expected: BrandGroupingBrandSnapshot,
    restore: BrandGroupingBrandSnapshot,
    tx: TransactionToken | null,
  ): Promise<boolean> {
    const filter: Record<string, unknown> = { _id: oid(brandId) };
    for (const field of fields) {
      filter[field] = expected[field] ?? null;
    }
    const res = await this.brandModel.updateOne(
      filter,
      restoreUpdate(restore, fields),
      optionsOf(tx),
    );
    return res.matchedCount === 1;
  }

  async markUndone(
    groupingId: string,
    by: GroupingActorRow,
    at: Date,
    result: BrandGroupingUndoResult,
    tx: TransactionToken | null,
  ): Promise<GroupingRow | null> {
    const done = await this.groupingModel
      .findOneAndUpdate(
        { _id: oid(groupingId), status: 'applied' },
        {
          $set: {
            status: 'undone',
            undone_by: { id: by.id, label: by.label },
            undone_at: at,
            undo_result: result,
          },
        },
        { ...optionsOf(tx), returnDocument: 'after' },
      )
      .lean();
    return done ? rowOf<GroupingRow>(done) : null;
  }

  // -------------------------------------------------------------------
  // Put-backs after a legacy failure
  // -------------------------------------------------------------------

  async discardBrand(brandId: string): Promise<void> {
    await this.brandModel.deleteOne({ _id: oid(brandId) });
  }

  async putBrandMediaBack(
    brandId: string,
    fields: readonly MediaField[],
    snapshot: BrandGroupingBrandSnapshot,
  ): Promise<boolean> {
    const res = await this.brandModel.updateOne(
      { _id: oid(brandId) },
      restoreUpdate(snapshot, fields),
    );
    return res.matchedCount === 1;
  }

  async putLinkBack(
    offerId: string,
    from: string,
    to: string | null,
  ): Promise<boolean> {
    const res = await this.offerModel.updateOne(
      { _id: oid(offerId), brand_id: oid(from) },
      to ? { $set: { brand_id: oid(to) } } : { $unset: { brand_id: 1 } },
    );
    return res.matchedCount === 1;
  }

  async discardGrouping(groupingId: string): Promise<void> {
    await this.groupingModel.deleteOne({ _id: oid(groupingId) });
  }

  async regroupLink(
    offerId: string,
    from: string | null,
    to: string,
  ): Promise<boolean> {
    const res = await this.offerModel.updateOne(
      { _id: oid(offerId), brand_id: maybeOid(from) },
      { $set: { brand_id: oid(to) } },
    );
    return res.matchedCount === 1;
  }

  async putBrandBack(copy: BrandCopy): Promise<void> {
    await this.brandModel.collection.insertOne(storedBrandOf(copy));
  }

  async reopenGrouping(groupingId: string): Promise<boolean> {
    const res = await this.groupingModel.updateOne(
      { _id: oid(groupingId) },
      {
        $set: { status: 'applied' },
        $unset: { undone_by: 1, undone_at: 1, undo_result: 1 },
      },
    );
    return res.matchedCount === 1;
  }
}

export const BRAND_GROUPING_PORT_PROVIDER: Provider = {
  provide: BrandGroupingPort,
  useFactory: (
    pool?: Pool | null,
    offerModel?: Model<Offer>,
    brandModel?: Model<Brand>,
    groupingModel?: Model<BrandGrouping>,
    routeModel?: Model<BrandRoute>,
  ): BrandGroupingPort => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pool) throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      return new PostgresBrandGroupingAdapter(pool);
    }
    if (!offerModel || !brandModel || !groupingModel || !routeModel) {
      throw new Error('Models are missing for BrandGroupingPort');
    }
    return new MongoBrandGroupingAdapter(
      offerModel,
      brandModel,
      groupingModel,
      routeModel,
    );
  },
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(Offer.name), optional: true },
    { token: getModelToken(Brand.name), optional: true },
    { token: getModelToken(BrandGrouping.name), optional: true },
    { token: getModelToken(BrandRoute.name), optional: true },
  ],
};
