import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';

import { isLegacyCronEnabled } from 'src/common/legacy-cron-gate';

import { ScheduledRewardPayoutService } from './scheduled-reward-payout.service';

/**
 * #3504 S2 (BE-12): every minute, at second 15, pays the later reward
 * payouts that are due, so one pays within 5 minutes of its time
 * (`ADMIN_V2_REWARD_PAY_WITHIN_MS`). Gates, in order: `CRON_ENABLED` makes the
 * worker the only stack that runs it; the service pays nothing unless
 * `REWARD_SCHEDULE_ENABLED`, the reward record switch and the idempotency
 * index are all ready, so a due payout waits and pays late. Two workers are
 * fenced by each payout's lease, and one process never runs two ticks at
 * once. Logs counts only, never a member. Never throws: a failed tick is
 * retried by the next one.
 */
@Injectable()
export class ScheduledRewardPayoutCron {
  private readonly logger = new Logger(ScheduledRewardPayoutCron.name);
  private running = false;

  constructor(private readonly payouts: ScheduledRewardPayoutService) {}

  @Cron('15 * * * * *')
  async run(): Promise<void> {
    if (!isLegacyCronEnabled()) return;
    if (this.running) return;
    this.running = true;
    try {
      const counts = await this.payouts.payDue();
      if (Object.values(counts).some((count) => count > 0)) {
        this.logger.log({ event: 'reward_schedule_payout', ...counts });
      }
    } catch (error) {
      this.logger.error(
        'Scheduled reward payout tick failed.',
        error instanceof Error ? error.stack : String(error),
      );
    } finally {
      this.running = false;
    }
  }
}
