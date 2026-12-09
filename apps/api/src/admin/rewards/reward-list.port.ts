import type {
  AdminV2RewardKeyRefusalCode,
  AdminV2RewardRowResult,
} from '@gogocash/contracts';

import type { AdminActor } from '../activity/admin-activity.actor';
import type { AppendActivityInput } from '../activity/admin-activity.service';
import type { WalletAdjustmentEffect } from '../wallets/wallet-adjustment-command';

export type RewardListPlanState =
  | {
      kind: 'scheduled';
      scheduledId: string;
      effectHash: string;
      payAt: Date;
    }
  | {
      kind: 'adjustment';
      recordId: string;
      effectHash: string;
    }
  | { kind: 'conversion' }
  | { kind: 'open' };

export interface RewardListUnknownAdjustment {
  id: string;
  effectHash: string;
}

export interface RewardListUnknownScheduled {
  id: string;
  effectHash: string;
  payAt: Date;
}

/**
 * Persistence boundary for `RewardListService` (`Wave 4D-4a`).
 */
export abstract class RewardListPort {
  abstract ensureScheduledIndexes(): Promise<void>;

  abstract readPlanState(input: {
    userId: string;
    idempotencyKey: string;
  }): Promise<RewardListPlanState>;

  abstract findMemberEmails(
    userIds: string[],
  ): Promise<Array<{ id: string; email?: unknown }>>;

  abstract payRow(input: {
    userId: string;
    idempotencyKey: string;
    effect: WalletAdjustmentEffect;
    effectHash: string;
    recordId: string;
    actor: AdminActor;
    activity: (adjustmentId: string) => AppendActivityInput;
  }): Promise<{ adjustmentId: string; created: boolean }>;

  abstract readAdjustmentAfterUnknown(input: {
    userId: string;
    idempotencyKey: string;
  }): Promise<RewardListUnknownAdjustment | null>;

  abstract scheduleRow(input: {
    userId: string;
    idempotencyKey: string;
    effect: WalletAdjustmentEffect;
    effectHash: string;
    amountMinor: number;
    payAt: Date;
    scheduledId: string;
    actor: AdminActor;
    activity: AppendActivityInput;
  }): Promise<AdminV2RewardRowResult>;

  abstract readScheduledAfterUnknown(input: {
    userId: string;
    idempotencyKey: string;
  }): Promise<RewardListUnknownScheduled | null>;

  abstract recordRefusal(input: {
    code: AdminV2RewardKeyRefusalCode;
    key: string;
    user: string;
    actor: AdminActor;
  }): Promise<void>;

  abstract recordListActivity(activity: AppendActivityInput): Promise<void>;
}
