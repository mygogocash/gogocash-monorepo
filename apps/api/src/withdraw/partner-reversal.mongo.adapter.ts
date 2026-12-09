import { Injectable, Optional, type Provider } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import type { ClientSession, Model, Types } from 'mongoose';
import type { Pool } from 'pg';

import { WalletAdjustment } from 'src/admin/wallets/schemas/wallet-adjustment.schema';
import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import {
  duplicateIn,
  isMongoDuplicateKey,
  mongoSessionOf,
  POSTGRES_POOL_MISSING_MESSAGE,
} from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';
import { Offer } from 'src/offer/schemas/offer.schema';
import type { FeeSingleton } from 'src/point/referral-bonus-hook';
import {
  rawMergeLinkLoader,
  type MergeLinkLoader,
  type MergeLinkRow,
} from 'src/user/merged-account';
import { User } from 'src/user/schemas/user.schema';

import {
  loadOfferMaxCapIndex,
  type ConversionCapIdentity,
  type OfferMaxCapIndex,
  type OfferMaxCapReader,
} from './conversion-offer-identity.util';
import {
  PARTNER_REVERSAL_LINE_IDENTITY_MISMATCH,
  PARTNER_REVERSAL_LINE_STORE_MISSING,
  PartnerReversalPort,
  type LineWriteOutcome,
  type MarkerWriteOutcome,
  type PartnerReversalRow,
} from './partner-reversal.port';
import { PostgresPartnerReversalAdapter } from './partner-reversal.postgres.adapter';
import { storedRowFilter } from './purchase-terms-snapshot';
import { Conversion } from './schemas/conversion.schema';
import { FeeRate } from './schemas/feeRate.schema';

/** Main's duplicate-key code for the unsessioned create (`writeLineOnce`). */
const DUPLICATE_KEY_ERROR = 11000;

/** The Offer `find` with the options argument `offerReaderOf` adds. */
type OfferReaderWithOptions = OfferMaxCapReader & {
  find: (
    filter: Record<string, unknown>,
    projection: Record<string, 1>,
    options?: InSession,
  ) => { lean: () => PromiseLike<unknown[]> };
};

type InSession = { session: ClientSession };

/** `[{ session }]` with a token, or nothing, so the call is main's either way. */
function optionsOf(tx: TransactionToken | null): [] | [InSession] {
  return tx ? [{ session: mongoSessionOf(tx) }] : [];
}

/** `findOne(filter)`, or with a token `findOne(filter, null, { session })` (main's `findOneIn`). */
function findOneIn<Query>(
  model: {
    findOne: (filter: object, projection?: null, options?: InSession) => Query;
  },
  filter: object,
  tx: TransactionToken | null,
): Query {
  return tx
    ? model.findOne(filter, null, { session: mongoSessionOf(tx) })
    : model.findOne(filter);
}

/**
 * True when `doc` is a new line of `userId` with `key`: it carries no `_id`
 * of its own (the store gives it a fresh one, so the only unique index its
 * create can meet is the owner and key one, and code 11000 outside a run is
 * that line, as main's `writeLineOnce` takes it), its `user_id` is that
 * ObjectId (never its hex text: the schema would cast that on `create`, but
 * the port takes only the ObjectId its read and its unique key are keyed on,
 * so a document that differs from the call is refused, not converted) and its
 * `idempotency_key` is `key`. No line document main's callers build sets
 * `_id`.
 */
function isLineOf(
  doc: PartnerReversalRow,
  userId: Types.ObjectId,
  key: string,
): boolean {
  const owner = doc.user_id as { _bsontype?: unknown } | null | undefined;
  return (
    doc._id === undefined &&
    owner?._bsontype === 'ObjectId' &&
    userId.equals(owner as unknown as Types.ObjectId) &&
    doc.idempotency_key === key
  );
}

/** What a marker write did, from the driver's counts. */
function markerOutcome(write: { matchedCount?: number }): MarkerWriteOutcome {
  return (write.matchedCount ?? 0) > 0 ? 'changed' : 'unchanged';
}

/**
 * `PartnerReversalPort` on MongoDB (#6405 Part 34b, PR B): the calls
 * `withdraw/partner-reversal-line.ts` sends at `474bd33233`, call for call.
 * Nothing injects it until PR C moves the helper onto it.
 * - `findOrderRow`: `findOne(storedRowFilter(conversion))` then `lean`, rows
 *   10 and 11 (`judgeOperatorWrite`, `applyPartnerReversal`);
 * - `openMarker` / `closeMarker`: the two guarded `updateOne`s, rows 1 and 2;
 * - `readFeeSingleton`: `findOne()` or `findOne({}, null, { session })`, then
 *   `lean`, rows 3 and 4 (`takeBackAmountOf`);
 * - `readOfferMaxCaps`: `loadOfferMaxCapIndex` over the Offer model, or over
 *   a reader that adds `{ session }`, row 5 (`offerReaderOf`);
 * - `mergeLinkLoader`: `rawMergeLinkLoader` over the User model (the merge
 *   link read itself stays owned by #6399 Part 9);
 * - `findLine`: `findOne({ user_id, idempotency_key })` then `lean`, row 8
 *   (`findOwnedLine`);
 * - `createLineOnce`: the read, then `create(doc)` or
 *   `create([doc], { session })`, rows 9, 6 and 7 (`writeLineOnce`).
 *
 * Without a token every call goes with no options at all, as main's does
 * without a session. With one, the session is the token's
 * (`mongoSessionOf`). Outside a run main's code 11000 on the create is a
 * racing writer's line (`'existed'`), with no command after it: the identity
 * check refuses a document that carries its own `_id` before any read, so
 * the owner and key index is the only one its create can meet. Inside a run
 * a duplicate key spoils
 * the token (`duplicateIn`, #6557), so the caller's transaction ends even if
 * it swallows the error; every other failure leaves as the store threw it.
 * The line, fee and member models are optional, as the helper's are.
 */
@Injectable()
export class MongoPartnerReversalAdapter extends PartnerReversalPort {
  constructor(
    @InjectModel(Conversion.name)
    private readonly conversionModel: Model<Conversion>,
    @InjectModel(Offer.name) private readonly offerModel: Model<Offer>,
    @Optional()
    @InjectModel(WalletAdjustment.name)
    private readonly walletAdjustmentModel?: Model<WalletAdjustment> | null,
    @Optional()
    @InjectModel(FeeRate.name)
    private readonly feeRateModel?: Model<FeeRate> | null,
    @Optional()
    @InjectModel(User.name)
    private readonly userModel?: Model<User> | null,
  ) {
    super();
  }

  private lineModel(): Model<WalletAdjustment> {
    if (!this.walletAdjustmentModel) {
      throw new Error(PARTNER_REVERSAL_LINE_STORE_MISSING);
    }
    return this.walletAdjustmentModel;
  }

  async findOrderRow(
    tx: TransactionToken | null,
    conversion: PartnerReversalRow,
  ): Promise<PartnerReversalRow | null> {
    return findOneIn(
      this.conversionModel,
      storedRowFilter(conversion),
      tx,
    ).lean<PartnerReversalRow | null>();
  }

  async openMarker(
    tx: TransactionToken | null,
    rowId: unknown,
    episode: number,
    openAt: Date,
  ): Promise<MarkerWriteOutcome> {
    return markerOutcome(
      await this.conversionModel.updateOne(
        {
          _id: rowId,
          partner_reversal_open_at: { $exists: false },
          partner_reversal_count:
            episode === 1 ? { $exists: false } : episode - 1,
        },
        {
          $set: {
            partner_reversal_open_at: openAt,
            partner_reversal_count: episode,
          },
        },
        ...optionsOf(tx),
      ),
    );
  }

  async closeMarker(
    tx: TransactionToken | null,
    rowId: unknown,
    episode: number,
  ): Promise<MarkerWriteOutcome> {
    return markerOutcome(
      await this.conversionModel.updateOne(
        {
          _id: rowId,
          partner_reversal_open_at: { $exists: true },
          partner_reversal_count: episode,
        },
        { $unset: { partner_reversal_open_at: '' } },
        ...optionsOf(tx),
      ),
    );
  }

  async readFeeSingleton(tx: TransactionToken | null): Promise<FeeSingleton> {
    if (tx) mongoSessionOf(tx);
    if (!this.feeRateModel) return null;
    const fee = await (
      tx
        ? this.feeRateModel.findOne({}, null, { session: mongoSessionOf(tx) })
        : this.feeRateModel.findOne()
    ).lean();
    return (fee ?? null) as FeeSingleton;
  }

  async readOfferMaxCaps(
    tx: TransactionToken | null,
    identities: readonly ConversionCapIdentity[],
  ): Promise<OfferMaxCapIndex> {
    if (tx) mongoSessionOf(tx);
    const offerModel = this.offerModel as unknown as OfferReaderWithOptions;
    const reader: OfferMaxCapReader = tx
      ? {
          find: (filter, projection) =>
            offerModel.find(filter, projection, {
              session: mongoSessionOf(tx),
            }),
        }
      : offerModel;
    return loadOfferMaxCapIndex(reader, identities);
  }

  mergeLinkLoader(
    tx: TransactionToken | null,
  ): MergeLinkLoader<MergeLinkRow> | null {
    if (tx) mongoSessionOf(tx);
    const users = this.userModel;
    if (!users) return null;
    if (!tx) return rawMergeLinkLoader(users, null);
    // The token is read again on every call, so a loader taken before a
    // duplicate key spoiled it rejects with that error instead of querying
    // with the session it captured.
    return async (id) => rawMergeLinkLoader(users, mongoSessionOf(tx))(id);
  }

  async findLine(
    tx: TransactionToken | null,
    ownerIds: readonly Types.ObjectId[],
    key: string,
  ): Promise<PartnerReversalRow | null> {
    // A spoiled token rejects with the saved duplicate before the line store
    // is looked for.
    if (tx) mongoSessionOf(tx);
    return findOneIn(
      this.lineModel(),
      {
        user_id: ownerIds.length === 1 ? ownerIds[0] : { $in: [...ownerIds] },
        idempotency_key: key,
      },
      tx,
    ).lean<PartnerReversalRow | null>();
  }

  async createLineOnce(
    tx: TransactionToken | null,
    userId: Types.ObjectId,
    key: string,
    doc: PartnerReversalRow,
  ): Promise<LineWriteOutcome> {
    // A spoiled token rejects with the saved duplicate before the line store
    // and the document's identity are checked.
    if (tx) mongoSessionOf(tx);
    const lines = this.lineModel();
    if (!isLineOf(doc, userId, key)) {
      throw new Error(PARTNER_REVERSAL_LINE_IDENTITY_MISMATCH);
    }
    const existing = await findOneIn(
      lines,
      { user_id: userId, idempotency_key: key },
      tx,
    ).lean();
    if (existing) return 'existed';
    if (tx) {
      try {
        await lines.create([doc], { session: mongoSessionOf(tx) });
      } catch (error) {
        throw isMongoDuplicateKey(error) ? duplicateIn(tx, error) : error;
      }
      return 'created';
    }
    try {
      await lines.create(doc);
      return 'created';
    } catch (error) {
      // Main's mapping, and nothing sent after it: the document has no `_id`
      // of its own (refused above), so a duplicate key is a racing writer's
      // line for this owner and key.
      if ((error as { code?: unknown } | null)?.code === DUPLICATE_KEY_ERROR) {
        return 'existed';
      }
      throw error;
    }
  }
}

/** The partner reversal port provider, selected by DATA_STORE. */
export const PARTNER_REVERSAL_PORT_PROVIDER: Provider = {
  provide: PartnerReversalPort,
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(Conversion.name), optional: true },
    { token: getModelToken(Offer.name), optional: true },
    { token: getModelToken(WalletAdjustment.name), optional: true },
    { token: getModelToken(FeeRate.name), optional: true },
    { token: getModelToken(User.name), optional: true },
  ],
  useFactory: (
    pool?: Pool,
    conversionModel?: Model<Conversion>,
    offerModel?: Model<Offer>,
    walletAdjustmentModel?: Model<WalletAdjustment>,
    feeRateModel?: Model<FeeRate>,
    userModel?: Model<User>,
  ): PartnerReversalPort => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pool) throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      return new PostgresPartnerReversalAdapter(pool, {
        hasWalletAdjustments: Boolean(walletAdjustmentModel),
        hasFeeRates: Boolean(feeRateModel),
        hasUsers: Boolean(userModel),
      });
    }
    if (!conversionModel || !offerModel) {
      throw new Error(
        'Conversion and Offer models are required when DATA_STORE is mongo',
      );
    }
    return new MongoPartnerReversalAdapter(
      conversionModel,
      offerModel,
      walletAdjustmentModel,
      feeRateModel,
      userModel,
    );
  },
};
