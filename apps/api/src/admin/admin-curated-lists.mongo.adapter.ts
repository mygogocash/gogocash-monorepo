import { Injectable, type Provider } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';
import type { Pool } from 'pg';

import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import type { NormalizedLandingRail } from 'src/offer/landing-rail.contract';
import { plainRows } from 'src/offer/offer-plain-rows';
import { LandingRailConfig } from 'src/offer/schemas/landing-rail-config.schema';
import { Offer } from 'src/offer/schemas/offer.schema';

import {
  AdminCuratedListsPort,
  type CuratableOfferRow,
  type LandingRailRow,
  type RailOfferRow,
  type RailScope,
  type RailWriteResult,
} from './admin-curated-lists.port';
import { PostgresAdminCuratedListsAdapter } from './admin-curated-lists.postgres.adapter';

/** A document is read as its plain object; a row that is one already stays. */
function asObject(row: unknown): unknown {
  const document = row as { toObject?: () => unknown };
  return document.toObject ? document.toObject() : row;
}

/**
 * `AdminCuratedListsPort` on MongoDB (#6402 Part 27b): the
 * `landingrailconfigs` collection, and the two reads of `offers` that the
 * rails and the curated-list check make. Each method sends the call
 * `AdminService` sent before the move, call for call:
 * - the rails read is `find()` for every market (no argument at all) or
 *   `find({ market })`, lean, run by `.exec()`;
 * - the delete is `deleteMany({ railId: { $nin } })`, or
 *   `deleteMany({ market, railId: { $nin } })`, run by `.exec()`;
 * - the write is `updateOne(filter, { $set }, { upsert: true })`, awaited as
 *   the query it is (no `.exec()`), on `{ railId }` or `{ railId, market }`,
 *   with the `$set` keys in the service's order;
 * - the rails' offer read is `find({ _id: { $in } })`, hydrated, run by
 *   `.exec()`, and handed out as `toObject()`;
 * - the check's read is `find({ _id: { $in } })` with the select
 *   `'_id disabled status countries_iso countries'`, lean, run by `.exec()`.
 *
 * Mongoose casts the id texts, and adds the schema's market default and the
 * timestamps to the write, as it did. Lean rows and documents leave as plain
 * rows, each ObjectId as its text (`offer-plain-rows.ts`).
 *
 * The one catch is the write's, read as the service read it before the move:
 * an error whose `code` is the number 11000 answers `'duplicate'`. Any other
 * error, 11001 included, reaches the service as the model threw it. Each
 * method is `async`, so a query that cannot even be built rejects.
 */
@Injectable()
export class MongoAdminCuratedListsAdapter extends AdminCuratedListsPort {
  constructor(
    @InjectModel(LandingRailConfig.name)
    private readonly railModel: Model<LandingRailConfig>,
    @InjectModel(Offer.name) private readonly offerModel: Model<Offer>,
  ) {
    super();
  }

  async landingRails(scope: RailScope): Promise<LandingRailRow[]> {
    const rails =
      scope.by === 'every-market'
        ? await this.railModel.find().lean().exec()
        : await this.railModel.find({ market: scope.market }).lean().exec();
    return plainRows(rails) as LandingRailRow[];
  }

  async removeLandingRailsExcept(
    scope: RailScope,
    keepRailIds: readonly string[],
  ): Promise<void> {
    await this.railModel
      .deleteMany(
        scope.by === 'every-market'
          ? { railId: { $nin: [...keepRailIds] } }
          : { market: scope.market, railId: { $nin: [...keepRailIds] } },
      )
      .exec();
  }

  async writeLandingRail(
    scope: RailScope,
    rail: NormalizedLandingRail,
  ): Promise<RailWriteResult> {
    try {
      await this.railModel.updateOne(
        scope.by === 'every-market'
          ? { railId: rail.railId }
          : { railId: rail.railId, market: scope.market },
        {
          $set: {
            railId: rail.railId,
            title: rail.title,
            emoji: rail.emoji,
            link: rail.link,
            cardVariant: rail.cardVariant,
            position: rail.position,
            enabled: rail.enabled,
            brands: rail.brands,
            brandsDesktop: rail.brandsDesktop,
            brandsMobile: rail.brandsMobile,
            ...(scope.by === 'market' ? { market: scope.market } : {}),
          },
        },
        { upsert: true },
      );
    } catch (error) {
      if (
        error &&
        typeof error === 'object' &&
        'code' in error &&
        error.code === 11000
      ) {
        return 'duplicate';
      }
      throw error;
    }
    return 'written';
  }

  async railOffers(offerIds: readonly string[]): Promise<RailOfferRow[]> {
    const offers = await this.offerModel
      .find({ _id: { $in: [...offerIds] } })
      .exec();
    return plainRows(offers.map(asObject)) as RailOfferRow[];
  }

  async curatableOffers(
    offerIds: readonly string[],
  ): Promise<CuratableOfferRow[]> {
    const offers = await this.offerModel
      .find({ _id: { $in: [...offerIds] } })
      .select('_id disabled status countries_iso countries')
      .lean()
      .exec();
    return plainRows(offers) as CuratableOfferRow[];
  }
}

export const ADMIN_CURATED_LISTS_PORT_PROVIDER: Provider = {
  provide: AdminCuratedListsPort,
  useFactory: (
    pool: Pool | null | undefined,
    railModel: Model<LandingRailConfig> | undefined,
    offerModel: Model<Offer> | undefined,
  ): AdminCuratedListsPort => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pool) {
        throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      }
      return new PostgresAdminCuratedListsAdapter(pool);
    }
    if (!railModel || !offerModel) {
      throw new Error(
        'LandingRailConfig and Offer Mongoose models are required when DATA_STORE is mongo',
      );
    }
    return new MongoAdminCuratedListsAdapter(railModel, offerModel);
  },
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(LandingRailConfig.name), optional: true },
    { token: getModelToken(Offer.name), optional: true },
  ],
};
