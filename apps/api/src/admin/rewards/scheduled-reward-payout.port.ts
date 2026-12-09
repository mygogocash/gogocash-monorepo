import type {
  AdminV2RewardKind,
  AdminV2RewardScheduleNotGivenCode,
} from '@gogocash/contracts';

import type { AppendActivityInput } from '../activity/admin-activity.service';
import type { WalletAdjustmentEffect } from '../wallets/wallet-adjustment-command';

export interface ScheduledRewardPayoutRow {
  id: string;
  user_id: string;
  idempotency_key: string;
  idempotency_effect_hash: string;
  reward_kind: AdminV2RewardKind;
  reason: string;
  reference?: string;
  amount_minor: number;
  currency: string;
  pay_at: Date;
  admin_id: string;
  admin_name: string;
  attempts: number;
  lease_token?: string;
}

export interface ScheduledRewardStoredState {
  status: string;
  record_id?: string;
  lease_token?: string;
}

export class ScheduledPayoutNoLongerOursError extends Error {}

/**
 * Persistence boundary for `ScheduledRewardPayoutService` (`Wave 4D-4a`).
 */
export abstract class ScheduledRewardPayoutPort {
  abstract ensureIndexes(): Promise<void>;

  abstract claimDue(input: {
    now: Date;
    at: Date;
    excludeIds: string[];
  }): Promise<ScheduledRewardPayoutRow | null>;

  abstract keyHeldElsewhere(input: {
    userId: string;
    idempotencyKey: string;
  }): Promise<boolean>;

  abstract payClaimed(input: {
    payout: ScheduledRewardPayoutRow;
    recordId: string;
    late: boolean;
    paidAt: Date;
    effect: WalletAdjustmentEffect;
    activity: AppendActivityInput;
  }): Promise<{ created: boolean }>;

  abstract readAfterFailedCredit(
    scheduledId: string,
  ): Promise<ScheduledRewardStoredState | null>;

  abstract releaseLease(input: {
    scheduledId: string;
    leaseToken: string;
  }): Promise<void>;

  abstract closeOut(input: {
    scheduledId: string;
    leaseToken: string;
    status: 'not_given' | 'failed';
    settledAt: Date;
    notGivenCode?: AdminV2RewardScheduleNotGivenCode;
    activity: AppendActivityInput;
  }): Promise<boolean>;
}
