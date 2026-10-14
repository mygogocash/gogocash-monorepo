import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';

import { isLegacyCronJobEnabled } from '../common/legacy-cron-gate';
import { WithdrawSlaReminderService } from './withdraw-sla-reminder.service';

/**
 * 06:15 Asia/Bangkok, once a day — after the 06:00 on-hold digest, before
 * banks open.
 *
 * Timezone is pinned. Containers run UTC; a bare `15 6 * * *` would fire in
 * the afternoon Bangkok time.
 *
 * CRON_ENABLED owns this like every other legacy sweep. Idempotency is the
 * withdraw id on the ops-alert ledger, so two stacks still cannot double-page.
 */
@Injectable()
export class WithdrawSlaReminderCron {
  private readonly logger = new Logger(WithdrawSlaReminderCron.name);

  constructor(private readonly reminder: WithdrawSlaReminderService) {}

  @Cron('0 15 6 * * *', { timeZone: 'Asia/Bangkok' })
  async run(): Promise<void> {
    if (!isLegacyCronJobEnabled('withdraw_sla_reminder')) return;
    try {
      const result = await this.reminder.sweepAndAlert();
      this.logger.log(
        `Withdraw SLA reminder: alerted=${result.alerted} status=${result.status}`,
      );
    } catch (error) {
      this.logger.error(
        'Withdraw SLA reminder cron tick failed.',
        error instanceof Error ? error.stack : String(error),
      );
    }
  }
}
