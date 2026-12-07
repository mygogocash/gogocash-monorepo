import type { ClientSession, Types } from 'mongoose';

import { mongoSessionOf } from 'src/data-access/transaction.mongo.adapter';

import {
  PAYOUT_CONVERSION_FILTER,
  PAYOUT_CONVERSION_PROJECTION,
  PAYOUT_RECORDS_COLLECTION,
  PAYOUT_RECORD_INDEXES,
  PAYOUT_WALLET_PROJECTION,
  payoutRecordInsert,
  payoutRecordKindMove,
  payoutRecordStatusMove,
  type PayoutRecordDraft,
  type PayoutRecordKind,
  type PayoutRecordOrigin,
  type PayoutRecordOriginRef,
} from './payout-record';
import type { PayoutDualWriteDb } from './payout-record-dual-write';
import type { PayoutSyncDb } from './payout-record-sync';
import {
  PayoutRecordPort,
  type PayoutRecordScope,
  type PayoutSourceMatch,
  type PayoutStoredRow,
} from './payout-record.port';

type Row = Record<string, unknown>;

/**
 * The native collection calls this adapter makes, and no others: `find`
 * with `toArray`, `updateOne`, `listIndexes` with `toArray`, `createIndex`.
 * The handle it takes may be a test double that answers only these (the
 * locked `point/referral-bonus-settle.spec.ts` plants
 * `test-support/payout-records-fake-db.ts` as `model.db.db`).
 */
type NativeCollection = {
  find(filter: Row, options: Row): { toArray(): Promise<Row[]> };
  updateOne(
    filter: Row,
    update: Row,
    options?: Row,
  ): Promise<{ upsertedCount?: number; modifiedCount?: number }>;
  listIndexes(): { toArray(): Promise<Row[]> };
  createIndex(
    keys: Record<string, 1>,
    options: { name: string; unique?: boolean },
  ): Promise<string>;
};

/** NamespaceNotFound: the sync's apply step has not created the collection. */
const NAMESPACE_NOT_FOUND = 26;

/**
 * The session option a scoped command carries: the transaction's session,
 * else the caller's idle session, else none (an empty object, so no
 * `session` key is sent at all).
 */
function inSessionOf(scope: PayoutRecordScope): { session?: ClientSession } {
  const session = scope.tx ? mongoSessionOf(scope.tx) : scope.idleSession;
  return session ? { session } : {};
}

/**
 * `PayoutRecordPort` on MongoDB (#6405 Part 7), over the native database
 * handle (`connection.db`, `model.db.db`) the dual-write and the sync are
 * given. It sends the commands those helpers sent before the move, with the
 * same filters, projections, sorts, limits and options in the same key
 * order, so the recorded MongoDB command stream is unchanged: a scoped write
 * carries `{ ...session }` as its options (an empty object with no session),
 * and an unscoped move (the sync's) sends no options argument at all.
 */
export class MongoPayoutRecordAdapter extends PayoutRecordPort {
  constructor(private readonly db: PayoutDualWriteDb | PayoutSyncDb) {
    super();
  }

  /**
   * The named collection, typed as the native calls above. A collection is
   * asked for on each call, as the helpers did, never held.
   */
  private collection(name: string): NativeCollection {
    return (this.db as { collection(name: string): unknown }).collection(
      name,
    ) as NativeCollection;
  }

  async hasOriginIndex(): Promise<boolean> {
    const wanted = PAYOUT_RECORD_INDEXES.find((index) => index.unique);
    let indexes: Row[];
    try {
      indexes = await this.collection(PAYOUT_RECORDS_COLLECTION)
        .listIndexes()
        .toArray();
    } catch (error) {
      if ((error as { code?: unknown } | null)?.code === NAMESPACE_NOT_FOUND) {
        return false;
      }
      throw error;
    }
    return indexes.some(
      (index) =>
        index.name === wanted.name &&
        index.unique === true &&
        JSON.stringify(index.key) === JSON.stringify(wanted.key),
    );
  }

  async findSourceId(
    origin: PayoutRecordOrigin,
    match: PayoutSourceMatch,
    scope: PayoutRecordScope,
  ): Promise<unknown> {
    const inSession = inSessionOf(scope);
    const [row] = await this.collection(origin)
      .find(match, { projection: { _id: 1 }, limit: 1, ...inSession })
      .toArray();
    return row?._id;
  }

  async findRecord(
    origin: Readonly<{
      origin_collection: PayoutRecordOrigin;
      origin_id: Types.ObjectId;
    }>,
    scope: PayoutRecordScope,
  ): Promise<PayoutStoredRow | undefined> {
    const inSession = inSessionOf(scope);
    const [record] = await this.collection(PAYOUT_RECORDS_COLLECTION)
      .find(
        {
          origin_collection: origin.origin_collection,
          origin_id: origin.origin_id,
        },
        { limit: 1, ...inSession },
      )
      .toArray();
    return record;
  }

  async findSourceRow(
    origin: PayoutRecordOrigin,
    id: Types.ObjectId,
    scope: PayoutRecordScope,
  ): Promise<PayoutStoredRow | undefined> {
    const inSession = inSessionOf(scope);
    const [row] = await this.collection(origin)
      .find(
        { _id: id },
        {
          projection:
            origin === 'conversions'
              ? PAYOUT_CONVERSION_PROJECTION
              : PAYOUT_WALLET_PROJECTION,
          limit: 1,
          ...inSession,
        },
      )
      .toArray();
    return row;
  }

  async insertRecord(
    draft: PayoutRecordDraft,
    now: Date,
    scope: PayoutRecordScope | null,
  ): Promise<boolean> {
    const inSession = scope ? inSessionOf(scope) : {};
    const write = payoutRecordInsert(draft, now);
    const result = await this.collection(PAYOUT_RECORDS_COLLECTION).updateOne(
      write.filter,
      write.update,
      { upsert: true, ...inSession },
    );
    return (result.upsertedCount ?? 0) > 0;
  }

  moveRecordStatus(
    origin: PayoutRecordOriginRef,
    from: string,
    to: string,
    now: Date,
    scope: PayoutRecordScope | null,
  ): Promise<boolean> {
    return this.move(payoutRecordStatusMove(origin, from, to, now), scope);
  }

  moveRecordKind(
    origin: PayoutRecordOriginRef,
    from: string,
    to: PayoutRecordKind,
    now: Date,
    scope: PayoutRecordScope | null,
  ): Promise<boolean> {
    return this.move(payoutRecordKindMove(origin, from, to, now), scope);
  }

  /**
   * One compare-and-set. With a scope, the dual-write's form (an options
   * argument, `{}` with no session); with `null`, the sync's (two
   * arguments).
   */
  private async move(
    write: { filter: Row; update: Row },
    scope: PayoutRecordScope | null,
  ): Promise<boolean> {
    const records = this.collection(PAYOUT_RECORDS_COLLECTION);
    const result = scope
      ? await records.updateOne(write.filter, write.update, {
          ...inSessionOf(scope),
        })
      : await records.updateOne(write.filter, write.update);
    return (result.modifiedCount ?? 0) > 0;
  }

  pageRecords(after: unknown, limit: number): Promise<PayoutStoredRow[]> {
    return this.page(PAYOUT_RECORDS_COLLECTION, {}, undefined, after, limit);
  }

  pagePayoutConversions(
    after: unknown,
    limit: number,
  ): Promise<PayoutStoredRow[]> {
    return this.page(
      'conversions',
      PAYOUT_CONVERSION_FILTER,
      PAYOUT_CONVERSION_PROJECTION,
      after,
      limit,
    );
  }

  pageWalletAdjustments(
    after: unknown,
    limit: number,
  ): Promise<PayoutStoredRow[]> {
    return this.page(
      'walletadjustments',
      {},
      PAYOUT_WALLET_PROJECTION,
      after,
      limit,
    );
  }

  /**
   * One page by ascending `_id`. A limit below 1 answers no rows without a
   * command: MongoDB reads `limit: 0` as no limit at all.
   */
  private async page(
    name: string,
    filter: Row,
    projection: Readonly<Record<string, 1>> | undefined,
    after: unknown,
    limit: number,
  ): Promise<PayoutStoredRow[]> {
    if (!(limit >= 1)) return [];
    return this.collection(name)
      .find(
        after === undefined
          ? filter
          : { $and: [filter, { _id: { $gt: after } }] },
        {
          ...(projection ? { projection } : {}),
          sort: { _id: 1 },
          limit,
        },
      )
      .toArray();
  }

  async buildRecordIndexes(): Promise<void> {
    for (const index of PAYOUT_RECORD_INDEXES) {
      await this.collection(PAYOUT_RECORDS_COLLECTION).createIndex(
        { ...index.key },
        { name: index.name, ...(index.unique ? { unique: true } : {}) },
      );
    }
  }
}
