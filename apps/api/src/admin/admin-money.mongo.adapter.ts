import { Injectable, Optional, type Provider } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import { Types, type Model } from 'mongoose';
import type { Pool } from 'pg';

import { mongoSetUpdate } from 'src/common/mongo-query';
import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import {
  duplicateIn,
  isMongoDuplicateKey,
  mongoSessionOf,
  POSTGRES_POOL_MISSING_MESSAGE,
} from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';
import { BrandTermsVersion } from 'src/withdraw/schemas/brand-terms-version.schema';
import { FeeRate } from 'src/withdraw/schemas/feeRate.schema';

import {
  AdminMoneyPort,
  type FeeRateFields,
  type FeeRateRow,
  type FeeTermsVersionRecord,
} from './admin-money.port';
import { PostgresAdminMoneyAdapter } from './admin-money.postgres.adapter';

/** A document as a plain row: its `toObject()`, or the plain row as returned. */
function rowOf(found: unknown): FeeRateRow {
  const doc = found as { toObject?: () => FeeRateRow };
  return typeof doc.toObject === 'function'
    ? doc.toObject()
    : (found as FeeRateRow);
}

/**
 * A write's failure inside the run: a duplicate key ends the run as
 * `DuplicateKeyError` and spoils its token (#6557); everything else leaves
 * as the store threw it.
 */
function writeFailure(error: unknown, tx: TransactionToken): unknown {
  return isMongoDuplicateKey(error) ? duplicateIn(tx, error) : error;
}

/**
 * `AdminMoneyPort` on MongoDB (#6405 Part 32, the fee singleton slice): the
 * reads and writes of `feerates` and `brand_terms_versions` that the money
 * half of `AdminService` sends (`admin.service.ts` at `fc068fcfbd`). Each
 * method sends the call the service sends, call for call:
 * - `listFeeRates`: `find().exec()`, hydrated (`getFeeRate`);
 * - `firstFeeRate`: `findOne().exec()`, hydrated (`getConversionAll` and
 *   `exportConversionList`);
 * - `referralBonusPercentRow`: `findOne().select('referral_bonus_percent')
 *   .lean()`, awaited as the query it is (`getReferralBonusPercent`);
 * - `feeRateInRun`: `findOne({ _id }).session(session).lean().exec()`
 *   (`updateFeeRate`'s read of the stored record);
 * - `setFeeRate`: `findOneAndUpdate({ _id }, { $set }, { upsert: true,
 *   returnDocument: 'after', session }).exec()`, hydrated (`updateFeeRate`
 *   when a record is stored);
 * - `createFeeRate`: `new FeeRate(fields)` then `save({ session })`
 *   (`updateFeeRate` when none is);
 * - `addFeeTermsVersion`: `create([record], { session })` (`updateFeeRate`'s
 *   terms version).
 *
 * An id goes to Mongoose as the ObjectId main built from the 24 hex
 * characters (`requireObjectId`). A lean row leaves as the store answered
 * it; a document leaves as `toObject()`, which is what its JSON was (the fee
 * schema has no transform, getter, virtual or Map). The terms history model
 * stays optional, as it is on the service: without it a terms version is
 * not written and nothing is read. Each write catches a duplicate key only,
 * to spoil the token and end the run even when the caller swallows it
 * (#7278); any other failure leaves as the store threw it. Each method is
 * `async`, so a call that cannot even be built rejects.
 */
@Injectable()
export class MongoAdminMoneyAdapter extends AdminMoneyPort {
  constructor(
    @InjectModel(FeeRate.name) private readonly feeRateModel: Model<FeeRate>,
    // #3106: the brand-terms history. Optional, as it is on the service;
    // AdminModule registers it.
    @Optional()
    @InjectModel(BrandTermsVersion.name)
    private readonly termsModel?: Model<BrandTermsVersion>,
  ) {
    super();
  }

  async listFeeRates(): Promise<FeeRateRow[]> {
    const documents = await this.feeRateModel.find().exec();
    return documents.map((document) => rowOf(document));
  }

  async firstFeeRate(): Promise<FeeRateRow | null> {
    const document = await this.feeRateModel.findOne().exec();
    return document ? rowOf(document) : null;
  }

  async referralBonusPercentRow(): Promise<FeeRateRow | null> {
    const row = await this.feeRateModel
      .findOne()
      .select('referral_bonus_percent')
      .lean();
    return row as unknown as FeeRateRow | null;
  }

  async feeRateInRun(
    id: string,
    tx: TransactionToken,
  ): Promise<FeeRateRow | null> {
    const row = await this.feeRateModel
      .findOne({ _id: new Types.ObjectId(id) })
      .session(mongoSessionOf(tx))
      .lean()
      .exec();
    return row as unknown as FeeRateRow | null;
  }

  async setFeeRate(
    id: string,
    fields: FeeRateFields,
    tx: TransactionToken,
  ): Promise<FeeRateRow> {
    try {
      const written = await this.feeRateModel
        .findOneAndUpdate(
          { _id: new Types.ObjectId(id) },
          mongoSetUpdate({ ...fields }),
          {
            upsert: true,
            returnDocument: 'after',
            session: mongoSessionOf(tx),
          },
        )
        .exec();
      return rowOf(written);
    } catch (error) {
      throw writeFailure(error, tx);
    }
  }

  async createFeeRate(
    fields: FeeRateFields,
    tx: TransactionToken,
  ): Promise<{ id: string; row: FeeRateRow }> {
    const created = new this.feeRateModel({ ...fields });
    try {
      const saved = await created.save({ session: mongoSessionOf(tx) });
      return { id: String(created._id), row: rowOf(saved) };
    } catch (error) {
      throw writeFailure(error, tx);
    }
  }

  async addFeeTermsVersion(
    record: FeeTermsVersionRecord,
    tx: TransactionToken,
  ): Promise<'added' | undefined> {
    if (!this.termsModel) return undefined;
    try {
      await this.termsModel.create([{ ...record }], {
        session: mongoSessionOf(tx),
      });
      return 'added';
    } catch (error) {
      throw writeFailure(error, tx);
    }
  }
}

export const ADMIN_MONEY_PORT_PROVIDER: Provider = {
  provide: AdminMoneyPort,
  useFactory: (
    pool: Pool | null | undefined,
    feeRateModel?: Model<FeeRate>,
    termsModel?: Model<BrandTermsVersion>,
  ): AdminMoneyPort => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pool) {
        throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      }
      return new PostgresAdminMoneyAdapter(pool);
    }
    if (!feeRateModel) {
      throw new Error(
        'FeeRate Mongoose model is required when DATA_STORE is not postgres',
      );
    }
    return new MongoAdminMoneyAdapter(feeRateModel, termsModel);
  },
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(FeeRate.name), optional: true },
    { token: getModelToken(BrandTermsVersion.name), optional: true },
  ],
};
