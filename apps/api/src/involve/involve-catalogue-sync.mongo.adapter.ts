import { Injectable, type FactoryProvider } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';
import type { Pool } from 'pg';

import {
  requirePlainString,
  requireStrictFiniteNumber,
  sanitizeMongoRecord,
} from 'src/common/mongo-query';
import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import {
  duplicateIn,
  isMongoDuplicateKey,
  mongoSessionOf,
  POSTGRES_POOL_MISSING_MESSAGE,
} from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';
import { ACTIVE_OFFER_FILTER } from 'src/offer/active-offer-filter';
import { manualFeeFlagPercent } from 'src/offer/program-fee-mode';
import { Offer } from 'src/offer/schemas/offer.schema';
import { FeeRate } from 'src/withdraw/schemas/feeRate.schema';

import {
  InvolveCatalogueSyncPort,
  type CatalogueProgrammeRow,
  type CatalogueSyncUpdate,
  type ImportedOfferInsert,
  type ProjectedProgrammeRow,
} from './involve-catalogue-sync.port';
import { PostgresInvolveCatalogueSyncAdapter } from './involve-catalogue-sync.postgres.adapter';

/**
 * A store failure of a write, as the port promises it: a duplicate key inside
 * a run ends the run with `DuplicateKeyError`; anything else, and any failure
 * outside a run, leaves as the store threw it.
 */
function writeFailure(error: unknown, tx: TransactionToken | null): unknown {
  return tx && isMongoDuplicateKey(error) ? duplicateIn(tx, error) : error;
}

/**
 * `InvolveCatalogueSyncPort` on MongoDB (#6465 Part 9): the `offers` and
 * `feerates` calls of the Involve catalogue sync, call for call with main's
 * `involve.service.ts` and `involve-tracking-relink-apply.ts`:
 * - `findImportedOffer`: `findImportedInvolveOffer`'s `findOne` with the
 *   object projection, lean;
 * - `insertImportedOffer`: `importOfferFromFeed`'s insert-only upsert
 *   (`$setOnInsert` only), whose duplicate outside a run is main's
 *   `code === 11000` test;
 * - `listSyncCatalogue`: `persistInvolveCommercialData`'s catalogue `find`,
 *   with no session, as main reads it;
 * - `manualFeePercent`: `manualFeeFlagPercent(feeRateModel)`;
 * - `relinkTrackingIdentity`: the relink helper's `updateOne({ _id }, ...)`;
 * - `readClaimedProgramme`, `writeClaimedProgramme`, `readRefreshProgramme`
 *   and `refreshProgramme`: the sync's per-programme reads and writes, with
 *   main's `writeOptions` (`{}` outside a run);
 * - `listTrackedLiveProgrammes`: `hidePausedInvolveTrackingHops`'s `find`.
 */
@Injectable()
export class MongoInvolveCatalogueSyncAdapter extends InvolveCatalogueSyncPort {
  constructor(
    @InjectModel(Offer.name) private readonly offerModel: Model<Offer>,
    @InjectModel(FeeRate.name) private readonly feeRateModel: Model<FeeRate>,
  ) {
    super();
  }

  async findImportedOffer(
    offerId: number,
  ): Promise<CatalogueProgrammeRow | null> {
    const safeOfferId = requireStrictFiniteNumber(offerId, 'offer id');
    return this.offerModel
      .findOne(
        {
          source: { $in: ['involve', null] },
          $or: [{ offer_id: safeOfferId }, { provider_offer_id: safeOfferId }],
        },
        {
          _id: 1,
          offer_id: 1,
          status: 1,
          offer_name_display: 1,
          offer_name: 1,
          partner_display_name: 1,
        },
      )
      .lean<CatalogueProgrammeRow>();
  }

  async insertImportedOffer(
    offerId: number,
    fields: Readonly<Record<string, unknown>>,
    tx: TransactionToken | null,
  ): Promise<ImportedOfferInsert> {
    const safeOfferId = requireStrictFiniteNumber(offerId, 'offer id');
    const safeFields = sanitizeMongoRecord(fields, 'offer fields');
    try {
      const result = await this.offerModel.updateOne(
        { source: { $in: ['involve', null] }, offer_id: safeOfferId },
        { $setOnInsert: safeFields },
        { upsert: true, ...(tx ? { session: mongoSessionOf(tx) } : {}) },
      );
      return (result?.upsertedCount ?? 0) > 0 ? 'inserted' : 'exists';
    } catch (error) {
      // Outside a run, main's own test: a rival import won the unique
      // (source, offer_id) race. The store's own error rides along.
      if (!tx && (error as { code?: unknown })?.code === 11000) {
        return { outcome: 'duplicate', cause: error };
      }
      throw writeFailure(error, tx);
    }
  }

  async listSyncCatalogue(): Promise<CatalogueProgrammeRow[]> {
    return this.offerModel
      .find({
        source: { $in: ['involve', null] },
        disabled: { $ne: true },
        status: { $nin: ['pending_review', 'rejected'] },
      })
      .select(
        'offer_id merchant_id offer_name preview_url tracking_link provider_offer_id provider_merchant_id partner_availability',
      )
      .lean<CatalogueProgrammeRow[]>();
  }

  manualFeePercent(): Promise<number | undefined> {
    return manualFeeFlagPercent(this.feeRateModel);
  }

  async relinkTrackingIdentity(
    rowId: unknown,
    set: Readonly<Record<string, unknown>>,
    tx: TransactionToken | null,
  ): Promise<void> {
    const safeRowId =
      typeof rowId === 'object' && rowId !== null && '_bsontype' in rowId
        ? rowId
        : requirePlainString(rowId, 'offer id');
    const safeSet = sanitizeMongoRecord(set, 'relink fields');
    try {
      await this.offerModel.updateOne(
        { _id: safeRowId },
        { $set: safeSet },
        tx ? { session: mongoSessionOf(tx) } : undefined,
      );
    } catch (error) {
      throw writeFailure(error, tx);
    }
  }

  async readClaimedProgramme(
    offerId: number,
    select: string,
    tx?: TransactionToken,
  ): Promise<ProjectedProgrammeRow | null> {
    const safeOfferId = requireStrictFiniteNumber(offerId, 'offer id');
    const query = this.offerModel
      .findOne({
        source: { $in: ['involve', null] },
        $or: [{ offer_id: safeOfferId }, { provider_offer_id: safeOfferId }],
      })
      .select(select);
    if (tx) query.session(mongoSessionOf(tx));
    return (await query
      .lean()
      .exec()) as unknown as ProjectedProgrammeRow | null;
  }

  async writeClaimedProgramme(
    offerId: number,
    rowId: unknown,
    set: Readonly<Record<string, unknown>>,
    tx: TransactionToken | null,
  ): Promise<void> {
    const safeOfferId = requireStrictFiniteNumber(offerId, 'offer id');
    const safeSet = sanitizeMongoRecord(set, 'claimed fields');
    const claimedFilter: Record<string, unknown> = {
      source: { $in: ['involve', null] },
      $or: [{ offer_id: safeOfferId }, { provider_offer_id: safeOfferId }],
    };
    const safeRowId =
      rowId == null
        ? null
        : typeof rowId === 'object' && rowId !== null && '_bsontype' in rowId
          ? rowId
          : requirePlainString(rowId, 'offer id');
    try {
      await this.offerModel.updateOne(
        safeRowId == null
          ? claimedFilter
          : { ...claimedFilter, _id: safeRowId },
        { $set: safeSet },
        tx ? { session: mongoSessionOf(tx) } : {},
      );
    } catch (error) {
      throw writeFailure(error, tx);
    }
  }

  async readRefreshProgramme(
    offerId: number,
    select: string,
    tx?: TransactionToken,
  ): Promise<ProjectedProgrammeRow | null> {
    const safeOfferId = requireStrictFiniteNumber(offerId, 'offer id');
    const query = this.offerModel
      .findOne({ source: { $in: ['involve', null] }, offer_id: safeOfferId })
      .select(select);
    if (tx) query.session(mongoSessionOf(tx));
    return (await query
      .lean()
      .exec()) as unknown as ProjectedProgrammeRow | null;
  }

  async refreshProgramme(
    offerId: number,
    update: CatalogueSyncUpdate,
    insert: boolean,
    tx: TransactionToken | null,
  ): Promise<{ insertedId: string | null }> {
    const safeOfferId = requireStrictFiniteNumber(offerId, 'offer id');
    try {
      const written = await this.offerModel.updateOne(
        { source: { $in: ['involve', null] }, offer_id: safeOfferId },
        update,
        {
          upsert: insert,
          ...(tx ? { session: mongoSessionOf(tx) } : {}),
        },
      );
      return {
        insertedId:
          written.upsertedId == null ? null : String(written.upsertedId),
      };
    } catch (error) {
      throw writeFailure(error, tx);
    }
  }

  async listTrackedLiveProgrammes(): Promise<CatalogueProgrammeRow[]> {
    return this.offerModel
      .find({
        source: { $in: ['involve', null] },
        tracking_link: { $type: 'string' },
        ...ACTIVE_OFFER_FILTER,
      })
      .select('_id offer_id offer_name offer_name_display tracking_link')
      .lean<CatalogueProgrammeRow[]>();
  }
}

/** The catalogue-sync port, selecting MongoDB or PostgreSQL from `DATA_STORE`. */
export const INVOLVE_CATALOGUE_SYNC_PORT_PROVIDER: FactoryProvider = {
  provide: InvolveCatalogueSyncPort,
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(Offer.name), optional: true },
    { token: getModelToken(FeeRate.name), optional: true },
  ],
  useFactory: (
    pool: Pool | null | undefined,
    offerModel: Model<Offer> | undefined,
    feeRateModel: Model<FeeRate> | undefined,
  ): InvolveCatalogueSyncPort => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pool) {
        throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      }
      return new PostgresInvolveCatalogueSyncAdapter(pool);
    }
    if (!offerModel || !feeRateModel) {
      throw new Error(
        'Mongo models Offer and FeeRate are required for MongoInvolveCatalogueSyncAdapter',
      );
    }
    return new MongoInvolveCatalogueSyncAdapter(offerModel, feeRateModel);
  },
};
