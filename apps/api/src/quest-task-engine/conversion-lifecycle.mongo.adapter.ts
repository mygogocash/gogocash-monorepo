import { Injectable, type Provider } from '@nestjs/common';
import {
  getConnectionToken,
  getModelToken,
  InjectConnection,
  InjectModel,
} from '@nestjs/mongoose';
import type { Connection, Model } from 'mongoose';
import type { Pool } from 'pg';
import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import {
  mongoSessionOf,
  POSTGRES_POOL_MISSING_MESSAGE,
} from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';
import {
  Conversion,
  ConversionDocument,
} from 'src/withdraw/schemas/conversion.schema';

import {
  type ConversionQuarantineRow,
  ConversionLifecyclePort,
  type JournalProjectionTarget,
  type LegacyConversionKey,
  type LegacyConversionRow,
  type LegacyReadState,
  type LegacyUpdateConditions,
  type MerchantOrderClaimRow,
} from './conversion-lifecycle.port';
import { PostgresConversionLifecycleAdapter } from './conversion-lifecycle.postgres.adapter';
import {
  MERCHANT_ORDER_CLAIMS_COLLECTION,
  type MerchantOrderIdentity,
  merchantOrderExistingOwnerFilter,
} from './merchant-order-claim';
import {
  QuestConversionQuarantine,
  QuestConversionQuarantineDocument,
} from './schemas/quest-conversion-quarantine.schema';
import {
  QuestConversionTransition,
  QuestConversionTransitionDocument,
} from './schemas/quest-conversion-transition.schema';
import {
  QuestOutbox,
  QuestOutboxDocument,
} from './schemas/quest-outbox.schema';

/**
 * #6358 Part 2 (A1): the fields the guarded legacy write must always still
 * find on the row as the read saw it. `updatedAt` moves on a write through
 * the model in a later millisecond; status and payout are compared as well,
 * because some bookkeeping writers pass `timestamps: false`.
 *
 * #7121: Mongoose stamps `updatedAt` from the clock, to the millisecond, so
 * a rival write in the same millisecond keeps it. The guard therefore also
 * compares every field the write itself sets (`legacyReadState`), so a
 * rival change to one of those fields is never written over, whatever the
 * clock reads.
 */
const LEGACY_READ_STATE_FIELDS = [
  'updatedAt',
  'conversion_status',
  'payout',
] as const;

/**
 * #6358 Part 2 (A1b): the guard's clause, built from the row as stored (a
 * lean read), never as the model casts it. A1 compared the cast values, so
 * a row whose payout is stored as text, NaN or Decimal128, or whose
 * `updatedAt` is not a date (written outside the model), never matched its
 * own unchanged read and answered `stale` on every write.
 *
 * It is an `$expr`, because Mongoose casts a plain equality to the schema
 * type (text `'40'` becomes the number 40, which never matches). Mongoose also
 * casts `$expr` comparisons whose left side is a bare `'$path'`, even through
 * `$literal` (`helpers/query/cast$expr.js`, mongoose 9.11.4); a left side of
 * `$ifNull` is not cast. `$ifNull` also makes a missing field read as null,
 * and a value the read did not see is null, so missing and null match each
 * other as before. `$literal` keeps a stored text that starts with `$` from
 * reading as a field path.
 *
 * `writtenFields` are the fields the guarded write sets (#7121). The
 * first-attribution backfill is not one of them: its own `$exists: false`
 * fence guards it, with its own answer.
 */
function legacyReadState({
  stored,
  writtenFields,
}: LegacyReadState): Record<string, unknown> {
  const fields = new Set<string>([
    ...LEGACY_READ_STATE_FIELDS,
    ...writtenFields,
  ]);
  return {
    $expr: {
      $and: [...fields].map((field) => ({
        $eq: [
          { $ifNull: [`$${field}`, null] },
          { $literal: stored[field] ?? null },
        ],
      })),
    },
  };
}

/**
 * The claim's duplicate test, exactly as the service made it on main: code
 * 11000 on the error itself (the raw driver's `updateOne` throws a
 * `MongoServerError`), never the wider shared test.
 */
function isClaimDuplicate(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: unknown }).code === 11000
  );
}

/** The raw driver calls the merchant-order claim makes, typed narrowly. */
type MerchantOrderClaimCollection = {
  updateOne(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
    options: Record<string, unknown>,
  ): Promise<unknown>;
  findOne(
    filter: Record<string, unknown>,
    options?: Record<string, unknown>,
  ): Promise<Record<string, unknown> | null>;
};

/**
 * The legacy lifecycle path's conversion reads and writes (#6403 Part 9b,
 * PR B). Each method sends exactly the query the service sent on main.
 */
@Injectable()
export class MongoConversionLifecycleAdapter extends ConversionLifecyclePort {
  constructor(
    @InjectModel(Conversion.name)
    private readonly conversions: Model<ConversionDocument>,
    @InjectModel(QuestConversionTransition.name)
    private readonly transitions: Model<QuestConversionTransitionDocument>,
    @InjectModel(QuestConversionQuarantine.name)
    private readonly quarantines: Model<QuestConversionQuarantineDocument>,
    @InjectModel(QuestOutbox.name)
    private readonly outbox: Model<QuestOutboxDocument>,
    @InjectConnection() private readonly connection: Connection,
  ) {
    super();
  }

  /**
   * A hydrated document leaves as `toObject()` with only the fields its
   * schema declares: a stored field the schema does not declare stays in the
   * document's data but was never readable through it. A stand-in model
   * that answers plain rows passes them through.
   */
  private castRow(document: unknown): LegacyConversionRow | null {
    if (!document) return null;
    const candidate = document as { toObject?: () => LegacyConversionRow };
    if (typeof candidate.toObject !== 'function') {
      return document as LegacyConversionRow;
    }
    const schema = this.conversions.schema;
    return Object.fromEntries(
      Object.entries(candidate.toObject()).filter(
        ([field]) => schema.pathType(field) !== 'adhocOrUndefined',
      ),
    );
  }

  async findLegacyConversion(
    key: LegacyConversionKey,
  ): Promise<LegacyConversionRow | null> {
    return this.castRow(await this.conversions.findOne(key));
  }

  async findLegacyConversionAsStored(
    key: LegacyConversionKey,
  ): Promise<{ stored: LegacyConversionRow; row: LegacyConversionRow } | null> {
    const stored = (await this.conversions.findOne(key, null, {
      lean: true,
    })) as unknown as LegacyConversionRow | null;
    if (!stored) return null;
    return {
      stored,
      row: this.castRow(this.conversions.hydrate(stored))!,
    };
  }

  async legacyConversionMatchesGuard(
    key: LegacyConversionKey,
    onlyIfStoredMatches: Record<string, unknown>,
  ): Promise<boolean> {
    return Boolean(
      await this.conversions.findOne(
        { ...key, $and: [onlyIfStoredMatches] },
        { _id: 1 },
      ),
    );
  }

  async legacyConversionStillAsRead(
    key: LegacyConversionKey,
    readState: LegacyReadState,
  ): Promise<boolean> {
    return Boolean(
      await this.conversions.findOne(
        { ...key, $and: [legacyReadState(readState)] },
        { _id: 1 },
      ),
    );
  }

  /**
   * #6358 Part 2 (A1): an answer that does not say whether the upsert
   * inserted is uncertain storage state, not permission to go on with a
   * money write.
   */
  async insertLegacyConversionIfAbsent(
    key: LegacyConversionKey,
    fields: LegacyConversionRow,
  ): Promise<boolean> {
    const now = new Date();
    const result = await this.conversions.findOneAndUpdate(
      key,
      { $setOnInsert: { ...fields, createdAt: now, updatedAt: now } },
      { upsert: true, includeResultMetadata: true, timestamps: false },
    );
    const updatedExisting = result?.lastErrorObject?.updatedExisting;
    if (typeof updatedExisting !== 'boolean') {
      throw new Error('Conversion first write could not be verified.');
    }
    return !updatedExisting;
  }

  async upsertFirstLegacyConversion(
    key: LegacyConversionKey,
    immutable: LegacyConversionRow,
    mutable: LegacyConversionRow,
  ): Promise<void> {
    await this.conversions.findOneAndUpdate(
      firstWriteFilter(key, immutable),
      {
        $set: mutable,
        ...(Object.keys(immutable).length > 0
          ? { $setOnInsert: immutable }
          : {}),
      },
      { upsert: true, returnDocument: 'after' },
    );
  }

  async retryFirstLegacyConversion(
    key: LegacyConversionKey,
    immutable: LegacyConversionRow,
    mutable: LegacyConversionRow,
  ): Promise<boolean> {
    return Boolean(
      await this.conversions.findOneAndUpdate(
        firstWriteFilter(key, immutable),
        { $set: mutable },
        { upsert: false, returnDocument: 'after' },
      ),
    );
  }

  async updateLegacyConversion(
    key: LegacyConversionKey,
    set: LegacyConversionRow,
    { absentFields, onlyIfStoredMatches, readState }: LegacyUpdateConditions,
  ): Promise<boolean> {
    const writeConditions = [
      ...absentFields.map((field) => ({ [field]: { $exists: false } })),
      ...(onlyIfStoredMatches ? [onlyIfStoredMatches] : []),
      ...(readState ? [legacyReadState(readState)] : []),
    ];
    return Boolean(
      await this.conversions.findOneAndUpdate(
        {
          ...key,
          ...(writeConditions.length > 0 ? { $and: writeConditions } : {}),
        },
        { $set: set },
        { upsert: false, returnDocument: 'after' },
      ),
    );
  }

  async findJournalConversion(
    address: LegacyConversionKey,
    tx: TransactionToken,
  ): Promise<LegacyConversionRow | null> {
    return this.castRow(
      await this.conversions.findOne(address, null, {
        session: mongoSessionOf(tx),
      }),
    );
  }

  async findUnmigratedInvolveConversion(
    conversionId: number,
    tx: TransactionToken,
  ): Promise<LegacyConversionRow | null> {
    return this.castRow(
      await this.conversions.findOne(
        {
          conversion_id: conversionId,
          provider_conversion_id: { $exists: false },
          $or: [{ source: 'involve' }, { source: { $exists: false } }],
        },
        null,
        { session: mongoSessionOf(tx) },
      ),
    );
  }

  async journalConversionMatchesGuard(
    id: unknown,
    onlyIfStoredMatches: Record<string, unknown>,
    tx: TransactionToken,
  ): Promise<boolean> {
    return Boolean(
      await this.conversions.findOne(
        { _id: id, $and: [onlyIfStoredMatches] },
        { _id: 1 },
        { session: mongoSessionOf(tx) },
      ),
    );
  }

  /**
   * The filter is built in main's key order: `_id`, then the version
   * clause, then the caller's guard.
   */
  async projectJournalConversion(
    target: JournalProjectionTarget,
    set: LegacyConversionRow,
    tx: TransactionToken,
  ): Promise<boolean> {
    const guard = (onlyIfStoredMatches?: Record<string, unknown>) =>
      onlyIfStoredMatches ? { $and: [onlyIfStoredMatches] } : {};
    const filter =
      target.kind === 'insert'
        ? target.address
        : target.kind === 'advance'
          ? {
              _id: target.id,
              lifecycle_transition_version: target.highWater,
              ...guard(target.onlyIfStoredMatches),
            }
          : {
              _id: target.id,
              $or: [
                { lifecycle_transition_version: 0 },
                { lifecycle_transition_version: { $exists: false } },
              ],
              ...guard(target.onlyIfStoredMatches),
            };
    return Boolean(
      await this.conversions.findOneAndUpdate(
        filter,
        { $set: set },
        {
          upsert: target.kind === 'insert',
          returnDocument: 'after',
          session: mongoSessionOf(tx),
        },
      ),
    );
  }

  async insertJournalTransition(
    row: LegacyConversionRow,
    tx: TransactionToken,
  ): Promise<void> {
    await this.transitions.create(
      [row as unknown as QuestConversionTransition],
      {
        session: mongoSessionOf(tx),
      },
    );
  }

  async insertJournalOutbox(
    row: LegacyConversionRow,
    tx: TransactionToken,
  ): Promise<void> {
    await this.outbox.create([row as unknown as QuestOutbox], {
      session: mongoSessionOf(tx),
    });
  }

  async insertQuarantineIfAbsent(
    row: ConversionQuarantineRow,
    tx: TransactionToken | null,
  ): Promise<void> {
    await this.quarantines.updateOne(
      { ambiguity_key: row.ambiguity_key },
      { $setOnInsert: row },
      { upsert: true, ...(tx ? { session: mongoSessionOf(tx) } : {}) },
    );
  }

  async findMerchantOrderOwner(
    identity: MerchantOrderIdentity,
    tx?: TransactionToken,
  ): Promise<LegacyConversionRow | null> {
    const filter = merchantOrderExistingOwnerFilter(identity);
    if (!filter) return null;
    return this.castRow(
      await this.conversions.findOne(
        filter,
        null,
        tx ? { session: mongoSessionOf(tx) } : undefined,
      ),
    );
  }

  /**
   * The collection's built-in `_id` index is the concurrency primitive. A
   * concurrent non-transactional upsert can lose on `_id` after both writers
   * saw no claim; the winner is read back below. Inside a run the error
   * MUST escape: MongoDB may have aborted the transaction, and the driver's
   * retry loop only works when it sees it.
   */
  async claimMerchantOrder(
    row: MerchantOrderClaimRow,
    tx: TransactionToken | null,
  ): Promise<Record<string, unknown> | null> {
    const claims = this.claims();
    try {
      await claims.updateOne(
        { _id: row._id },
        { $setOnInsert: row },
        { upsert: true, ...(tx ? { session: mongoSessionOf(tx) } : {}) },
      );
    } catch (error) {
      if (tx || !isClaimDuplicate(error)) throw error;
    }
    return claims.findOne(
      { _id: row._id },
      tx ? { session: mongoSessionOf(tx) } : undefined,
    );
  }

  async findMerchantOrderClaim(
    claimId: string,
  ): Promise<Record<string, unknown> | null> {
    return this.claims().findOne({ _id: claimId });
  }

  private claims(): MerchantOrderClaimCollection {
    return this.connection.collection(
      MERCHANT_ORDER_CLAIMS_COLLECTION,
    ) as unknown as MerchantOrderClaimCollection;
  }
}

/** The key plus each immutable field by equality, in the bundle's order, without duplicating key fields (#6501). */
function firstWriteFilter(
  key: LegacyConversionKey,
  immutable: LegacyConversionRow,
): Record<string, unknown> {
  const extraImmutable = Object.entries(immutable).filter(
    ([field, value]) => !(field in key && key[field] === value),
  );
  return {
    ...key,
    ...(extraImmutable.length > 0
      ? {
          $and: extraImmutable.map(([field, value]) => ({
            [field]: value,
          })),
        }
      : {}),
  };
}

export const CONVERSION_LIFECYCLE_PORT_PROVIDER: Provider = {
  provide: ConversionLifecyclePort,
  useFactory: (
    pool: Pool | null | undefined,
    conversions: Model<ConversionDocument> | null | undefined,
    transitions: Model<QuestConversionTransitionDocument> | null | undefined,
    quarantines: Model<QuestConversionQuarantineDocument> | null | undefined,
    outbox: Model<QuestOutboxDocument> | null | undefined,
    connection: Connection | null | undefined,
  ): ConversionLifecyclePort => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pool) {
        throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      }
      return new PostgresConversionLifecycleAdapter(pool);
    }
    if (
      !conversions ||
      !transitions ||
      !quarantines ||
      !outbox ||
      !connection
    ) {
      throw new Error(
        'Mongoose connection or models are missing for ConversionLifecyclePort',
      );
    }
    return new MongoConversionLifecycleAdapter(
      conversions,
      transitions,
      quarantines,
      outbox,
      connection,
    );
  },
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(Conversion.name), optional: true },
    { token: getModelToken(QuestConversionTransition.name), optional: true },
    { token: getModelToken(QuestConversionQuarantine.name), optional: true },
    { token: getModelToken(QuestOutbox.name), optional: true },
    { token: getConnectionToken(), optional: true },
  ],
};
