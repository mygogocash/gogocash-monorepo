import { Injectable, type Provider } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import type { Model, Types } from 'mongoose';
import type { Pool } from 'pg';

import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import {
  isMongoDuplicateKey,
  mongoSessionOf,
  POSTGRES_POOL_MISSING_MESSAGE,
} from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';
import { pointLedgerKeyFilter } from 'src/point/point-ledger-idempotency';
import { Point } from 'src/point/schemas/point.schema';

import {
  AdDoubleLedgerPort,
  type AdDoubleReversalRow,
  type AdLedgerRow,
  type GrantCandidateQuery,
} from './ad-double-ledger.port';
import { PostgresAdDoubleLedgerAdapter } from './ad-double-ledger.postgres.adapter';

/** A hydrated row as a plain row; a stand-in that answers plain rows passes through. */
function plainEntry(doc: unknown): AdLedgerRow | null {
  if (!doc) return null;
  return typeof (doc as { toObject?: unknown }).toObject === 'function'
    ? ((doc as { toObject(): AdLedgerRow }).toObject() as AdLedgerRow)
    : (doc as AdLedgerRow);
}

/**
 * `AdDoubleLedgerPort` on MongoDB (#6403 Part 14a): the Point calls that
 * `RewardedAdsDoubleService` and `ad-double-reversal.ts` sent themselves
 * before the move, call for call. Each filter, sort, limit, update and option
 * is main's, in main's key order, and so is whether a read is lean.
 *
 * The two reads by key that the reversal makes stay hydrated (not lean), as
 * main's were, so their values are read through the Point schema; the port
 * answers the document as a plain row. Every key lookup and the upsert name
 * the key through `pointLedgerKeyFilter`, so the partial unique index on
 * `points.idempotency_key` serves them.
 *
 * The reversal's upsert keeps main's error handling: outside a session a
 * store duplicate is a rival's row (`'exists'`), and inside one the store's
 * error is thrown unchanged (`ads-double` recording 36 pins it). It is not
 * turned into `duplicateIn(tx)`: under `TransactionPort.run` the raw
 * duplicate still reaches the caller as `DuplicateKeyError`.
 */
@Injectable()
export class MongoAdDoubleLedgerAdapter extends AdDoubleLedgerPort {
  constructor(
    @InjectModel(Point.name)
    private readonly points: Model<Point>,
  ) {
    super();
  }

  async rowByKey(key: string): Promise<AdLedgerRow | null> {
    return (await this.points
      .findOne(pointLedgerKeyFilter(key))
      .lean()
      .exec()) as unknown as AdLedgerRow | null;
  }

  async grantCandidates(query: GrantCandidateQuery): Promise<AdLedgerRow[]> {
    const actions = [...query.actions];
    if (actions.length === 0 || query.limit <= 0) return [];
    return (await this.points
      .find({
        user_id: query.member,
        type: 'add',
        action: { $in: actions },
        createdAt: { $gte: query.from, $lt: query.to },
      })
      .sort({ createdAt: -1 })
      .limit(query.limit)
      .lean()
      .exec()) as unknown as AdLedgerRow[];
  }

  async rowsByKeys(keys: readonly string[]): Promise<AdLedgerRow[]> {
    if (keys.length === 0) return [];
    return (await this.points
      .find({
        idempotency_key: {
          $in: [...keys],
          $type: 'string',
        },
      })
      .lean()
      .exec()) as unknown as AdLedgerRow[];
  }

  async awardRows(
    member: Types.ObjectId,
    keyPrefix: string,
  ): Promise<AdLedgerRow[]> {
    return (await this.points
      .find({
        idempotency_key: {
          $gte: keyPrefix,
          $lt: `${keyPrefix}￿`,
          $type: 'string',
        },
        user_id: member,
      })
      .lean()
      .exec()) as unknown as AdLedgerRow[];
  }

  async entryByKey(
    key: string,
    tx: TransactionToken | null,
  ): Promise<AdLedgerRow | null> {
    return plainEntry(
      await this.points.findOne(
        pointLedgerKeyFilter(key),
        null,
        tx ? { session: mongoSessionOf(tx) } : undefined,
      ),
    );
  }

  async insertReversal(
    row: AdDoubleReversalRow,
    tx: TransactionToken | null,
  ): Promise<'created' | 'exists'> {
    try {
      const write = await this.points.updateOne(
        pointLedgerKeyFilter(row.idempotency_key),
        { $setOnInsert: row },
        { upsert: true, ...(tx ? { session: mongoSessionOf(tx) } : {}) },
      );
      return write.upsertedCount > 0 || write.upsertedId != null
        ? 'created'
        : 'exists';
    } catch (error) {
      // Without a session, a concurrent writer's duplicate key is its row.
      // Inside a transaction a write error aborts it, so the error is rethrown
      // for the caller's transaction retry.
      if (tx || !isMongoDuplicateKey(error)) throw error;
      return 'exists';
    }
  }
}

/**
 * The double's ledger port, switching on `DATA_STORE` (`mongo` default,
 * `postgres` fail-closed when `POSTGRES_POOL` is missing).
 */
export const AD_DOUBLE_LEDGER_PORT_PROVIDER: Provider = {
  provide: AdDoubleLedgerPort,
  useFactory: (
    pool?: Pool | null,
    pointModel?: Model<Point>,
  ): AdDoubleLedgerPort => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pool) {
        throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      }
      return new PostgresAdDoubleLedgerAdapter(pool);
    }
    if (!pointModel) {
      throw new Error('AdDoubleLedgerPort requires Point model on MongoDB.');
    }
    return new MongoAdDoubleLedgerAdapter(pointModel);
  },
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(Point.name), optional: true },
  ],
};
