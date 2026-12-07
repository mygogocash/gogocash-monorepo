import { Injectable, type FactoryProvider } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import { Types, type ClientSession, type Model } from 'mongoose';
import type { Pool } from 'pg';

import { requireObjectId, requirePlainString } from 'src/common/mongo-query';
import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import {
  duplicateIn,
  isMongoDuplicateKey,
  mongoSessionOf,
  POSTGRES_POOL_MISSING_MESSAGE,
} from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';
import { User } from 'src/user/schemas/user.schema';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';

import { WalletAdjustment } from '../wallets/schemas/wallet-adjustment.schema';
import {
  RewardKeyReleasePort,
  type RewardKeyRefusalHolder,
  type RewardKeyRefusalRecord,
  type RewardKeyRefusalRow,
  type RewardKeyReleaseRecord,
} from './reward-key-release.port';
import { PostgresRewardKeyReleaseAdapter } from './reward-key-release.postgres.adapter';
import {
  RewardKeyRefusal,
  RewardKeyRelease,
  ensureRewardKeyIndexes,
} from './schemas/reward-key.schema';
import {
  ScheduledReward,
  ensureScheduledRewardIndexes,
} from './schemas/scheduled-reward.schema';

/** `model`, or a throw naming the store a caller did not hand over. */
function handedOver<T>(held: Model<T> | undefined, store: string): Model<T> {
  if (!held) {
    throw new Error(`#5484: the ${store} store was not handed over`);
  }
  return held;
}

/**
 * `RewardKeyReleasePort` on MongoDB (#6405 Parts 15a and 15b). Each method
 * is the call `reward-key-release.ts` or `RewardKeyReleaseService.release`
 * sent before the move, with the same filter, update, projection, options,
 * `.lean()` and `.exec()`, on the same Mongoose models, so the schema's
 * casts, stamps and `__v` are unchanged. The methods that take `tx` read and
 * write in its session (`mongoSessionOf`).
 *
 * Nest builds it on the six models (`REWARD_KEY_RELEASE_PORT_PROVIDER`) for
 * the release service. The grants still hand `reward-key-release.ts` the two
 * key models they hold (the payout run, the list give, the wallet credit and
 * the single give, all founder-locked), and it wraps them here, so a grant
 * hands over only the model its check reads; a method whose model was not
 * handed over throws. Each method names its model as a typed local, so the
 * call-site inventory reads the call as a model call.
 */
@Injectable()
export class MongoRewardKeyReleaseAdapter extends RewardKeyReleasePort {
  constructor(
    @InjectModel(RewardKeyRelease.name)
    private readonly releaseModel: Model<RewardKeyRelease> | undefined,
    @InjectModel(RewardKeyRefusal.name)
    private readonly refusalModel: Model<RewardKeyRefusal> | undefined,
    // The release's four other stores (#6405 Part 15b). The grants'
    // helpers in `reward-key-release.ts` hand over the two key stores only.
    @InjectModel(User.name) private readonly userModel?: Model<User>,
    @InjectModel(Conversion.name)
    private readonly conversionModel?: Model<Conversion>,
    @InjectModel(WalletAdjustment.name)
    private readonly walletAdjustmentModel?: Model<WalletAdjustment>,
    @InjectModel(ScheduledReward.name)
    private readonly scheduledRewardModel?: Model<ScheduledReward>,
  ) {
    super();
  }

  async findRefusal(key: string): Promise<RewardKeyRefusalRow | null> {
    const model: Model<RewardKeyRefusal> = this.refusals();
    return (await model
      .findOne({ idempotency_key: key })
      .lean()
      .exec()) as RewardKeyRefusalRow | null;
  }

  async hasCommittedRelease(key: string): Promise<boolean> {
    const model: Model<RewardKeyRelease> = this.releases();
    const prior = await model
      .findOne({ idempotency_key: key }, { _id: 1 })
      .lean()
      .exec();
    return Boolean(prior);
  }

  async ensureReleaseIndexes(): Promise<void> {
    await ensureRewardKeyIndexes(this.releases());
    await ensureScheduledRewardIndexes(
      handedOver(this.scheduledRewardModel, 'later payout'),
    );
  }

  async lockMember(memberId: string, tx: TransactionToken): Promise<void> {
    const model: Model<User> = handedOver(this.userModel, 'member');
    await model
      .findOneAndUpdate(
        { _id: new Types.ObjectId(memberId) },
        { $inc: { withdraw_lock_seq: 1 } },
        { session: mongoSessionOf(tx), projection: { _id: 1 } },
      )
      .lean()
      .exec();
  }

  async hasRewardConversion(
    key: string,
    tx: TransactionToken,
  ): Promise<boolean> {
    const model: Model<Conversion> = handedOver(
      this.conversionModel,
      'reward conversion',
    );
    const conversion = await model
      .findOne(
        { reward_idempotency_key: key },
        { _id: 1 },
        { session: mongoSessionOf(tx) },
      )
      .lean()
      .exec();
    return Boolean(conversion);
  }

  async hasRewardRecord(key: string, tx: TransactionToken): Promise<boolean> {
    const model: Model<WalletAdjustment> = handedOver(
      this.walletAdjustmentModel,
      'reward record',
    );
    const record = await model
      .findOne(
        { idempotency_key: key },
        { _id: 1 },
        { session: mongoSessionOf(tx) },
      )
      .lean()
      .exec();
    return Boolean(record);
  }

  async hasScheduledReward(
    key: string,
    tx: TransactionToken,
  ): Promise<boolean> {
    const model: Model<ScheduledReward> = handedOver(
      this.scheduledRewardModel,
      'later payout',
    );
    const kept = await model
      .findOne(
        { idempotency_key: key },
        { _id: 1 },
        { session: mongoSessionOf(tx) },
      )
      .lean()
      .exec();
    return Boolean(kept);
  }

  async hasReleaseIn(key: string, tx: TransactionToken): Promise<boolean> {
    const model: Model<RewardKeyRelease> = this.releases();
    const releasedMeanwhile = await model
      .findOne(
        { idempotency_key: key },
        { _id: 1 },
        { session: mongoSessionOf(tx) },
      )
      .lean()
      .exec();
    return Boolean(releasedMeanwhile);
  }

  async insertRelease(
    release: RewardKeyReleaseRecord,
    tx: TransactionToken,
  ): Promise<void> {
    const model: Model<RewardKeyRelease> = this.releases();
    try {
      // An array, so that Mongoose sends the insert in the session.
      await model.create(
        [
          {
            _id: new Types.ObjectId(release.id),
            idempotency_key: release.key,
            user_id: new Types.ObjectId(release.userId),
            refusal_code: release.refusalCode,
            asked_by_id: release.askedById,
            asked_by: release.askedBy,
            released_by_id: release.releasedById,
            released_by: release.releasedBy,
            reason: release.reason,
            released_at: release.releasedAt,
          },
        ],
        { session: mongoSessionOf(tx) },
      );
    } catch (error) {
      if (isMongoDuplicateKey(error)) throw duplicateIn(tx, error);
      throw error;
    }
  }

  async recordRefusal(
    refusal: RewardKeyRefusalRecord,
  ): Promise<'recorded' | 'kept'> {
    const model: Model<RewardKeyRefusal> = this.refusals();
    const safeKey = requirePlainString(refusal.key, 'idempotency key');
    const safeUserId = requireObjectId(refusal.userId.toLowerCase(), 'user id');
    // As main: the index build and the upsert share one catch. A racing
    // refusal of the same key does not reach it: the server (MongoDB 4.2 and
    // later) retries an upsert on the unique key, so the loser answers 'kept'
    // through `upsertedCount`. Its one trigger is an index build that meets
    // duplicate keys already stored, which answers 'kept' with nothing
    // recorded and nothing logged (#7845 L2; Stage 1 keeps main's behaviour).
    try {
      await ensureRewardKeyIndexes(model);
      const result = await model
        .updateOne(
          { idempotency_key: safeKey },
          {
            $setOnInsert: {
              user_id: safeUserId,
              actor_id: refusal.actorId,
              actor_label: refusal.actorLabel,
              code: refusal.code,
              source: refusal.source,
              createdAt: new Date(),
            },
          },
          { upsert: true },
        )
        .exec();
      return result?.upsertedCount === 1 ? 'recorded' : 'kept';
    } catch (error) {
      if (isMongoDuplicateKey(error)) return 'kept';
      throw error;
    }
  }

  async isReleased(key: string, session: ClientSession): Promise<boolean> {
    const model: Model<RewardKeyRelease> = this.releases();
    const safeKey = requirePlainString(key, 'idempotency key');
    const released = await model
      .findOne({ idempotency_key: safeKey }, { _id: 1 }, { session })
      .lean()
      .exec();
    return Boolean(released);
  }

  async findRefusalHolder(
    key: string,
    session: ClientSession,
  ): Promise<RewardKeyRefusalHolder | null> {
    const model: Model<RewardKeyRefusal> = this.refusals();
    const safeKey = requirePlainString(key, 'idempotency key');
    return (await model
      .findOne({ idempotency_key: safeKey }, { user_id: 1 }, { session })
      .lean()
      .exec()) as RewardKeyRefusalHolder | null;
  }

  private releases(): Model<RewardKeyRelease> {
    if (!this.releaseModel) {
      throw new Error(
        '#5484: the reward key release store was not handed over',
      );
    }
    return this.releaseModel;
  }

  private refusals(): Model<RewardKeyRefusal> {
    if (!this.refusalModel) {
      throw new Error(
        '#5484: the reward key refusal store was not handed over',
      );
    }
    return this.refusalModel;
  }
}

/**
 * The reward key store's port provider (#6405 Part 15b), selecting MongoDB
 * or PostgreSQL from `DATA_STORE` (failing closed when `DATA_STORE=postgres`
 * lacks `POSTGRES_POOL`).
 */
export const REWARD_KEY_RELEASE_PORT_PROVIDER: FactoryProvider = {
  provide: RewardKeyReleasePort,
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(RewardKeyRelease.name), optional: true },
    { token: getModelToken(RewardKeyRefusal.name), optional: true },
    { token: getModelToken(User.name), optional: true },
    { token: getModelToken(Conversion.name), optional: true },
    { token: getModelToken(WalletAdjustment.name), optional: true },
    { token: getModelToken(ScheduledReward.name), optional: true },
  ],
  useFactory: (
    pool: Pool | null | undefined,
    releaseModel: Model<RewardKeyRelease> | undefined,
    refusalModel: Model<RewardKeyRefusal> | undefined,
    userModel: Model<User> | undefined,
    conversionModel: Model<Conversion> | undefined,
    walletAdjustmentModel: Model<WalletAdjustment> | undefined,
    scheduledRewardModel: Model<ScheduledReward> | undefined,
  ): RewardKeyReleasePort => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pool) {
        throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      }
      return new PostgresRewardKeyReleaseAdapter(pool);
    }
    return new MongoRewardKeyReleaseAdapter(
      releaseModel,
      refusalModel,
      userModel,
      conversionModel,
      walletAdjustmentModel,
      scheduledRewardModel,
    );
  },
};
