import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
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
  type AdminV2RewardKeyReleaseResponse,
} from '@gogocash/contracts';

import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import { mongoSessionOf } from 'src/data-access/transaction.mongo.adapter';
import { TransactionPort } from 'src/data-access/transaction.port';
import type { AdminActor } from '../activity/admin-activity.actor';
import {
  AdminActivityService,
  type AppendActivityInput,
} from '../activity/admin-activity.service';
import {
  assertMintingIsHq,
  type AdminGeoAccess,
} from '../scope/admin-geo-scope';
import { rewardKeyText } from './reward-key-release';
import {
  RewardKeyReleasePort,
  type RewardKeyRefusalRow,
} from './reward-key-release.port';

const REWARD_KEY_RELEASE_REASON_REQUIRED = 'REWARD_KEY_RELEASE_REASON_REQUIRED';
const REWARD_KEY_NEVER_REFUSED = 'REWARD_KEY_NEVER_REFUSED';
const REWARD_KEY_ALREADY_RELEASED = 'REWARD_KEY_ALREADY_RELEASED';
const REWARD_KEY_RELEASE_BY_ASKER = 'REWARD_KEY_RELEASE_BY_ASKER';
const REWARD_KEY_PAID = 'REWARD_KEY_PAID';

function alreadyReleased(): ConflictException {
  return new ConflictException({
    code: REWARD_KEY_ALREADY_RELEASED,
    message: ADMIN_V2_REWARD_KEY_ALREADY_RELEASED_MESSAGE,
  });
}

function releasedActivity(
  releaseId: string,
  refusal: RewardKeyRefusalRow,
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
 *
 * #6405 Part 15b: the eight reads and writes are behind
 * `RewardKeyReleasePort`, and the transaction runs on `TransactionPort`. The
 * activity row still takes the run's MongoDB session (#6402).
 */
@Injectable()
export class RewardKeyReleaseService {
  constructor(
    private readonly keys: RewardKeyReleasePort,
    private readonly transactions: TransactionPort,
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

    const refusal = await this.keys.findRefusal(key);
    if (!refusal) {
      throw new NotFoundException({
        code: REWARD_KEY_NEVER_REFUSED,
        message: ADMIN_V2_REWARD_KEY_NEVER_REFUSED_MESSAGE,
      });
    }
    // An early answer only: the transaction below decides.
    if (await this.keys.hasCommittedRelease(key)) throw alreadyReleased();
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
    await this.keys.ensureReleaseIndexes();
    const memberId = new Types.ObjectId(String(refusal.user_id));
    const releaseId = new Types.ObjectId();
    const answer: { value?: AdminV2RewardKeyReleaseResponse } = {};
    try {
      await this.transactions.run(async (tx) => {
        answer.value = undefined;
        // 1. The member lock every grant takes. No merge filter: a release
        //    pays nothing, it only meets a grant on this row. A member that
        //    does not exist has no row, and no grant can pay it either.
        await this.keys.lockMember(memberId.toHexString(), tx);
        // 2. Nothing recorded under the key for any member, read inside the
        //    transaction.
        const paid =
          (await this.keys.hasRewardConversion(key, tx)) ||
          (await this.keys.hasRewardRecord(key, tx));
        if (paid) {
          throw new ConflictException({
            code: REWARD_KEY_PAID,
            message: ADMIN_V2_REWARD_KEY_PAID_MESSAGE,
          });
        }
        if (await this.keys.hasScheduledReward(key, tx)) {
          throw new ConflictException({
            code: REWARD_KEY_PAID,
            message: ADMIN_V2_REWARD_KEY_SCHEDULED_MESSAGE,
          });
        }
        if (await this.keys.hasReleaseIn(key, tx)) throw alreadyReleased();
        // 3. The void, under the unique index on the key.
        await this.keys.insertRelease(
          {
            id: releaseId.toHexString(),
            key,
            userId: memberId.toHexString(),
            refusalCode: refusal.code,
            askedById: refusal.actor_id,
            askedBy: refusal.actor_label,
            releasedById: actor.id,
            releasedBy: actor.label,
            reason,
            releasedAt: now,
          },
          tx,
        );
        // 4. Its Platform activity row, in the same transaction.
        // `appendRequired` still takes a MongoDB session (#6402): the run's.
        await this.adminActivity.appendRequired(
          releasedActivity(String(releaseId), refusal, actor, reason),
          mongoSessionOf(tx),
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
      if (error instanceof DuplicateKeyError) throw alreadyReleased();
      throw error;
    }
    if (!answer.value) {
      throw new ConflictException('The reward key release was not committed.');
    }
    return answer.value;
  }
}
