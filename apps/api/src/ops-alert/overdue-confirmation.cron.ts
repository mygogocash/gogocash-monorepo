import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';

import { isLegacyCronEnabled } from '../common/legacy-cron-gate';
import { isOverdueConfirmationAlertEnabled } from './partner-order-notice';
import { OverdueConfirmationService } from './overdue-confirmation.service';

/**
 * 07:00 Asia/Bangkok, once a day: Pending orders past their shop's
 * confirmation time (#3133 F3). Then the approved Involve orders Involve has
 * not paid 75 days after approval (#3107), under the same gates. After the
 * 06:00 daily ops report, so the morning queue arrives in one place first.
 *
 * Two gates: `CRON_ENABLED` makes the worker the only sender, and the opt-in
 * `OVERDUE_CONFIRMATION_ALERT_ENABLED=1` decides whether it sends at all
 * (default off). Never throws.
 */
@Injectable()
export class OverdueConfirmationCron {
  private readonly logger = new Logger(OverdueConfirmationCron.name);

  constructor(private readonly overdue: OverdueConfirmationService) {}

  @Cron('0 0 7 * * *', { timeZone: 'Asia/Bangkok' })
  async run(): Promise<void> {
    if (!isLegacyCronEnabled()) return;
    if (!isOverdueConfirmationAlertEnabled()) return;
    try {
      const result = await this.overdue.sweepAndAlert();
      this.logger.log(
        `Overdue confirmation digest: listed=${result.listed} status=${result.status}`,
      );
      // #3107: then approved Involve orders still waiting for Involve's payment.
      // Never throws, like the list above.
      const payment = await this.overdue.sweepPaymentOverdue();
      this.logger.log(
        `Payment overdue digest: listed=${payment.listed} status=${payment.status}`,
      );
    } catch (error) {
      this.logger.error(
        'Overdue confirmation cron tick failed.',
        error instanceof Error ? error.stack : String(error),
      );
    }
  }
}
