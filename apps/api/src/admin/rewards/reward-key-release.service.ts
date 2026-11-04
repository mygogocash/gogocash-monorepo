import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import type { Connection, Model } from 'mongoose';
import { Types } from 'mongoose';

import {
  ADMIN_V2_REWARD_KEY_ALREADY_RELEASED_MESSAGE,
  ADMIN_V2_REWARD_KEY_NEVER_REFUSED_MESSAGE,
  ADMIN_V2_REWARD_KEY_PAID_MESSAGE,
  ADMIN_V2_REWARD_KEY_RELEASED_ACTION,
  ADMIN_V2_REWARD_KEY_RELEASE_BY_ASKER_MESSAGE,
  ADMIN_V2_REWARD_KEY_RELEASE_KEY_MESSAGE,
  ADMIN_V2_REWARD_KEY_RELEASE_REASON_MAX_LENGTH,
  ADMIN_V2_REWARD_KEY_RELEASE_REASON_MESSAGE,
  ADMIN_V2_REWARD_KEY_SCHEDULED_MESSAGE,
  type AdminV2RewardKeyRefusalCode,
  type AdminV2RewardKeyReleaseResponse,
} from '@gogocash/contracts';

import { User } from 'src/user/schemas/user.schema';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import type { AdminActor } from '../activity/admin-activity.actor';
import {
  AdminActivityService,
  type AppendActivityInput,
} from '../activity/admin-activity.service';
import {
  assertMintingIsHq,
  type AdminGeoAccess,
} from '../scope/admin-geo-scope';
import { WalletAdjustment } from '../wallets/schemas/wallet-adjustment.schema';
import { rewardKeyText } from './reward-key-release';
import {
  RewardKeyRefusal,
  RewardKeyRelease,
  ensureRewardKeyIndexes,
} from './schemas/reward-key.schema';
import {
  ScheduledReward,
  ensureScheduledRewardIndexes,
} from './schemas/scheduled-reward.schema';

const REWARD_KEY_RELEASE_REASON_REQUIRED = 'REWARD_KEY_RELEASE_REASON_REQUIRED';
const REWARD_KEY_NEVER_REFUSED = 'REWARD_KEY_NEVER_REFUSED';
const REWARD_KEY_ALREADY_RELEASED = 'REWARD_KEY_ALREADY_RELEASED';
const REWARD_KEY_RELEASE_BY_ASKER = 'REWARD_KEY_RELEASE_BY_ASKER';
const REWARD_KEY_PAID = 'REWARD_KEY_PAID';

type RefusalRow = {
  idempotency_key: string;
  user_id: Types.ObjectId;
  actor_id: string;
  actor_label: string;
  code: AdminV2RewardKeyRefusalCode;
};

function alreadyReleased(): ConflictException {
  return new ConflictException({
    code: REWARD_KEY_ALREADY_RELEASED,
    message: ADMIN_V2_REWARD_KEY_ALREADY_RELEASED_MESSAGE,
  });
}

function isDuplicateKeyError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: unknown }).code === 11000
  );
}

function releasedActivity(
  releaseId: string,
  refusal: RefusalRow,
  actor: AdminActor,
  reason: string,
): AppendActivityInput {
  return {
    actor_type: 'admin',
    actor_id: actor.id,
    actor_label: actor.label,
    action: ADMIN_V2_REWARD_KEY_RELEASED_ACTION,
    entity_type: 'reward_key',
    entity_id: releaseId,
    summary: `Released reward key ${refusal.idempotency_key} (refused: ${refusal.code})`,
    // The member id only, as the reward rows beside it carry: no name,
    // email or phone.
    metadata: {
      release_id: releaseId,
      idempotency_key: refusal.idempotency_key,
      user_id: String(refusal.user_id),
      refusal: refusal.code,
      asked_by_id: refusal.actor_id,
      asked_by: refusal.actor_label,
      reason,
    },
  };
}

/**
 * #5484 (founder answer 4 Nov 2026, option B): `POST
 * /admin/rewards/key-release`, in the contract's order
 * (packages/contracts/src/admin-v2-rewards.ts): head office, the key, the
 * reason, a key the server never refused, a key already released, the admin
 * who asked, then the proof.
 *
 * The asker and the member come from the server's record of the refused send
 * (`reward_key_refusals`, written by `recordRewardKeyRefusal`), never from
 * the request. One transaction then:
 * 1. locks the member row (`$inc withdraw_lock_seq`), the row every reward
 *    grant locks before it writes, so a grant of the same key in flight
 *    conflicts with this release and exactly one of them commits;
 * 2. proves nothing was recorded under the key for ANY member: no reward
 *    conversion, no reward record, no later payout. Not only the recorded
 *    member (#5484 review MEDIUM): a member merge moves a closed account's
 *    reward records to the kept account (`move:B2` in the merge inventory),
 *    so a key that paid A lives on C once A merged into C, and a retry for A
 *    is refused as merged and recorded. A key reused for another member is
 *    seen too (review LOW-2). Both reads use an index on the key alone
 *    (`wallet_adjustment_idempotency_key`, `scheduled_reward_idempotency_key`);
 * 3. inserts the release under the unique index on the key, so a second
 *    release fails in the database even with no member row to lock;
 * 4. writes one `reward.key_released` Platform activity row.
 * Every grant reads the release after its own member lock and refuses the
 * key for good; a grant for another member is refused by the refusal record
 * (`assertRewardKeyOpen`). No switch: a release writes no money.
 */
@Injectable()
export class RewardKeyReleaseService {
  constructor(
    @InjectModel(RewardKeyRefusal.name)
    private readonly refusalModel: Model<RewardKeyRefusal>,
    @InjectModel(RewardKeyRelease.name)
    private readonly releaseModel: Model<RewardKeyRelease>,
    @InjectModel(User.name) private readonly userModel: Model<User>,
    @InjectModel(Conversion.name)
    private readonly conversionModel: Model<Conversion>,
    @InjectModel(WalletAdjustment.name)
    private readonly walletAdjustmentModel: Model<WalletAdjustment>,
    @InjectModel(ScheduledReward.name)
    private readonly scheduledRewardModel: Model<ScheduledReward>,
    @InjectConnection() private readonly connection: Connection,
    private readonly adminActivity: AdminActivityService,
  ) {}

  async release(
    keyRaw: unknown,
    reasonRaw: unknown,
    actor: AdminActor,
    access: AdminGeoAccess,
    now: Date = new Date(),
  ): Promise<AdminV2RewardKeyReleaseResponse> {
    assertMintingIsHq(access);
    const key = rewardKeyText(keyRaw);
    if (key === null) {
      throw new BadRequestException(ADMIN_V2_REWARD_KEY_RELEASE_KEY_MESSAGE);
    }
    const reason = typeof reasonRaw === 'string' ? reasonRaw.trim() : '';
    if (
      reason.length === 0 ||
      reason.length > ADMIN_V2_REWARD_KEY_RELEASE_REASON_MAX_LENGTH
    ) {
      throw new BadRequestException({
        code: REWARD_KEY_RELEASE_REASON_REQUIRED,
        message: ADMIN_V2_REWARD_KEY_RELEASE_REASON_MESSAGE,
      });
    }

    const refusal = (await this.refusalModel
      .findOne({ idempotency_key: key })
      .lean()
      .exec()) as RefusalRow | null;
    if (!refusal) {
      throw new NotFoundException({
        code: REWARD_KEY_NEVER_REFUSED,
        message: ADMIN_V2_REWARD_KEY_NEVER_REFUSED_MESSAGE,
      });
    }
    // An early answer only: the transaction below decides.
    const prior = await this.releaseModel
      .findOne({ idempotency_key: key }, { _id: 1 })
      .lean()
      .exec();
    if (prior) throw alreadyReleased();
    // Never the admin who asked for the reward (#3113), as the server
    // recorded that admin from the session of the refused send.
    if (refusal.actor_id === actor.id) {
      throw new ForbiddenException({
        code: REWARD_KEY_RELEASE_BY_ASKER,
        message: ADMIN_V2_REWARD_KEY_RELEASE_BY_ASKER_MESSAGE,
      });
    }

    // The unique index exists before the first release can be written, and
    // the later payouts' key index before the proof reads them by key.
    await ensureRewardKeyIndexes(this.releaseModel);
    await ensureScheduledRewardIndexes(this.scheduledRewardModel);
    const memberId = new Types.ObjectId(String(refusal.user_id));
    const releaseId = new Types.ObjectId();
    const answer: { value?: AdminV2RewardKeyReleaseResponse } = {};
    const session = await this.connection.startSession();
    try {
      await session.withTransaction(async () => {
        answer.value = undefined;
        // 1. The member lock every grant takes. No merge filter: a release
        //    pays nothing, it only meets a grant on this row. A member that
        //    does not exist has no row, and no grant can pay it either.
        await this.userModel
          .findOneAndUpdate(
            { _id: memberId },
            { $inc: { withdraw_lock_seq: 1 } },
            { session, projection: { _id: 1 } },
          )
          .lean()
          .exec();
        // 2. Nothing recorded under the key for any member, read inside the
        //    transaction.
        const conversion = await this.conversionModel
          .findOne({ reward_idempotency_key: key }, { _id: 1 }, { session })
          .lean()
          .exec();
        const record = conversion
          ? null
          : await this.walletAdjustmentModel
              .findOne({ idempotency_key: key }, { _id: 1 }, { session })
              .lean()
              .exec();
        if (conversion || record) {
          throw new ConflictException({
            code: REWARD_KEY_PAID,
            message: ADMIN_V2_REWARD_KEY_PAID_MESSAGE,
          });
        }
        const kept = await this.scheduledRewardModel
          .findOne({ idempotency_key: key }, { _id: 1 }, { session })
          .lean()
          .exec();
        if (kept) {
          throw new ConflictException({
            code: REWARD_KEY_PAID,
            message: ADMIN_V2_REWARD_KEY_SCHEDULED_MESSAGE,
          });
        }
        const releasedMeanwhile = await this.releaseModel
          .findOne({ idempotency_key: key }, { _id: 1 }, { session })
          .lean()
          .exec();
        if (releasedMeanwhile) throw alreadyReleased();
        // 3. The void, under the unique index on the key.
        await this.releaseModel.create(
          [
            {
              _id: releaseId,
              idempotency_key: key,
              user_id: memberId,
              refusal_code: refusal.code,
              asked_by_id: refusal.actor_id,
              asked_by: refusal.actor_label,
              released_by_id: actor.id,
              released_by: actor.label,
              reason,
              released_at: now,
            },
          ],
          { session },
        );
        // 4. Its Platform activity row, in the same transaction.
        await this.adminActivity.appendRequired(
          releasedActivity(String(releaseId), refusal, actor, reason),
          session,
        );
        answer.value = {
          key,
          user: memberId.toHexString(),
          refusal: refusal.code,
          release_id: releaseId.toHexString(),
          released_at: now.toISOString(),
        };
      });
    } catch (error) {
      // Another release of this key committed first.
      if (isDuplicateKeyError(error)) throw alreadyReleased();
      throw error;
    } finally {
      await session.endSession();
    }
    if (!answer.value) {
      throw new ConflictException('The reward key release was not committed.');
    }
    return answer.value;
  }
}
