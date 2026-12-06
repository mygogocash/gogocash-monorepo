import { Types, type ClientSession, type Model } from 'mongoose';

import { isMongoDuplicateKey } from 'src/data-access/transaction.mongo.adapter';

import {
  RewardKeyReleasePort,
  type RewardKeyRefusalHolder,
  type RewardKeyRefusalRecord,
} from './reward-key-release.port';
import {
  ensureRewardKeyIndexes,
  type RewardKeyRefusal,
  type RewardKeyRelease,
} from './schemas/reward-key.schema';

/**
 * `RewardKeyReleasePort` on MongoDB (#6405 Part 15a). Each method is the
 * `updateOne` or `findOne` that `reward-key-release.ts` sent before the move,
 * with the same filter, update, projection, options, `.lean()` and `.exec()`,
 * on the same Mongoose models, so the schema's casts and `__v` are unchanged.
 *
 * The grants still hand `reward-key-release.ts` the two models they hold (the
 * payout run, the list give, the wallet credit and the single give, all
 * founder-locked), and it wraps them here, so a grant hands over only the
 * model its check reads; a method whose model was not handed over throws.
 * Nest does not construct it yet: the release service injects it in Part 15b.
 * Each method names its model as a typed local, so the call-site inventory
 * reads the call as a model call.
 */
export class MongoRewardKeyReleaseAdapter extends RewardKeyReleasePort {
  constructor(
    private readonly releaseModel: Model<RewardKeyRelease> | undefined,
    private readonly refusalModel: Model<RewardKeyRefusal> | undefined,
  ) {
    super();
  }

  async recordRefusal(
    refusal: RewardKeyRefusalRecord,
  ): Promise<'recorded' | 'kept'> {
    const model: Model<RewardKeyRefusal> = this.refusals();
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
          { idempotency_key: refusal.key },
          {
            $setOnInsert: {
              user_id: new Types.ObjectId(refusal.userId.toLowerCase()),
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
    const released = await model
      .findOne({ idempotency_key: key }, { _id: 1 }, { session })
      .lean()
      .exec();
    return Boolean(released);
  }

  async findRefusalHolder(
    key: string,
    session: ClientSession,
  ): Promise<RewardKeyRefusalHolder | null> {
    const model: Model<RewardKeyRefusal> = this.refusals();
    return (await model
      .findOne({ idempotency_key: key }, { user_id: 1 }, { session })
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
