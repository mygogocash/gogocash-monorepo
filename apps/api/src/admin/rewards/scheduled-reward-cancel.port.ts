import type { AdminActor } from '../activity/admin-activity.actor';
import type { RewardHistoryRow } from './rewards.service';

export type ScheduledRewardCancelResult =
  | { kind: 'cancelled'; row: RewardHistoryRow }
  | { kind: 'not_found' }
  | { kind: 'already_paid' }
  | { kind: 'not_scheduled' };

/**
 * Persistence boundary for `ScheduledRewardCancelService` (`Wave 4D-4a`).
 */
export abstract class ScheduledRewardCancelPort {
  abstract cancelInTransaction(input: {
    scheduledId: string;
    actor: AdminActor;
    reason: string;
    now: Date;
  }): Promise<ScheduledRewardCancelResult>;
}
