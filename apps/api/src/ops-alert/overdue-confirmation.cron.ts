import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';

import { isLegacyCronJobEnabled } from '../common/legacy-cron-gate';
import { isOverdueConfirmationAlertEnabled } from './partner-order-notice';
import { OverdueConfirmationService } from './overdue-confirmation.service';

/**
 * 07:00 Asia/Bangkok: Pending orders past their shop's confirm window (#3133 F3).
 * After the 06:00 morning digests so the queue is one place to read.
 */
@Injectable()
export class OverdueConfirmationCron {
  private readonly logger = new Logger(OverdueConfirmationCron.name);

  constructor(private readonly overdue: OverdueConfirmationService) {}

  @Cron('0 0 7 * * *', { timeZone: 'Asia/Bangkok' })
  async run(): Promise<void> {
    if (!isLegacyCronJobEnabled('overdue_confirmation')) return;
    if (!isOverdueConfirmationAlertEnabled()) return;
    try {
      const result = await this.overdue.sweepAndAlert();
      this.logger.log(
        `Overdue confirmation digest: listed=${result.listed} status=${result.status}`,
      );
    } catch (error) {
      this.logger.error(
        'Overdue confirmation cron tick failed.',
        error instanceof Error ? error.stack : String(error),
      );
    }
  }
}
