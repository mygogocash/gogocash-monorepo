import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';

import {
  ADMIN_V2_REWARD_ALREADY_PAID_MESSAGE,
  ADMIN_V2_REWARD_BAD_SCHEDULED_ID_MESSAGE,
  ADMIN_V2_REWARD_CANCEL_REASON_MAX_LENGTH,
  ADMIN_V2_REWARD_CANCEL_REASON_MESSAGE,
  ADMIN_V2_REWARD_NOT_SCHEDULED_MESSAGE,
  ADMIN_V2_REWARD_SCHEDULED_NOT_FOUND_MESSAGE,
} from '@gogocash/contracts';

import type { AdminActor } from '../activity/admin-activity.actor';
import {
  assertMintingIsHq,
  type AdminGeoAccess,
} from '../scope/admin-geo-scope';
import type { RewardHistoryRow } from './rewards.service';
import { ScheduledRewardCancelPort } from './scheduled-reward-cancel.port';

const REWARD_ALREADY_PAID = 'REWARD_ALREADY_PAID';
const REWARD_NOT_SCHEDULED = 'REWARD_NOT_SCHEDULED';
/** A later payout's id: 24 hex, either case (the contract's check). */
const SCHEDULED_ID = /^[0-9a-f]{24}$/i;

/**
 * #3504 S2b (BE-12), founder decision A (1 Nov 2026): a later payout can be
 * cancelled until it pays. `POST /admin/rewards/scheduled/:id/cancel`, in the
 * contract's order (packages/contracts/src/admin-v2-rewards.ts): head office,
 * the id, the reason, an unknown id, then the state. One transaction moves
 * `scheduled -> cancelled` and writes its `reward.schedule_cancelled` row; it
 * writes no money. A cancel racing the worker is decided on the payout
 * document: the worker flips `scheduled -> paid` inside its credit's
 * transaction, so the two writes conflict and exactly one commits; the other
 * sees the result (the worker rolls its credit back; the cancel answers 409
 * `REWARD_ALREADY_PAID`). No switch: a cancel only stops a payout, so it
 * works while REWARD_SCHEDULE_ENABLED is off.
 */
@Injectable()
export class ScheduledRewardCancelService {
  constructor(private readonly port: ScheduledRewardCancelPort) {}

  async cancel(
    id: unknown,
    reason: unknown,
    actor: AdminActor,
    access: AdminGeoAccess,
    now: Date = new Date(),
  ): Promise<RewardHistoryRow> {
    assertMintingIsHq(access);
    if (typeof id !== 'string' || !SCHEDULED_ID.test(id)) {
      throw new BadRequestException(ADMIN_V2_REWARD_BAD_SCHEDULED_ID_MESSAGE);
    }
    const text = typeof reason === 'string' ? reason.trim() : '';
    if (
      text.length === 0 ||
      text.length > ADMIN_V2_REWARD_CANCEL_REASON_MAX_LENGTH
    ) {
      throw new BadRequestException(ADMIN_V2_REWARD_CANCEL_REASON_MESSAGE);
    }

    const result = await this.port.cancelInTransaction({
      scheduledId: id,
      actor,
      reason: text,
      now,
    });

    if (result.kind === 'not_found') {
      throw new NotFoundException(ADMIN_V2_REWARD_SCHEDULED_NOT_FOUND_MESSAGE);
    }
    if (result.kind === 'already_paid') {
      throw new ConflictException({
        code: REWARD_ALREADY_PAID,
        message: ADMIN_V2_REWARD_ALREADY_PAID_MESSAGE,
      });
    }
    if (result.kind === 'not_scheduled') {
      throw new ConflictException({
        code: REWARD_NOT_SCHEDULED,
        message: ADMIN_V2_REWARD_NOT_SCHEDULED_MESSAGE,
      });
    }
    return result.row;
  }
}
