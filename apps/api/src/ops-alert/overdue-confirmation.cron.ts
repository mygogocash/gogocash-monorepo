import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';

import { isLegacyCronEnabled } from '../common/legacy-cron-gate';
import { OverdueConfirmationService } from './overdue-confirmation.service';

/**
 * 06:10 Asia/Bangkok (#3133 F3) — after the 06:00 digests, before untagged.
 */
@Injectable()
export class OverdueConfirmationCron {
  private readonly logger = new Logger(OverdueConfirmationCron.name);

  constructor(private readonly overdue: OverdueConfirmationService) {}

  @Cron('0 10 6 * * *', { timeZone: 'Asia/Bangkok' })
  async run(): Promise<void> {
    if (!isLegacyCronEnabled()) return;
    try {
      const result = await this.overdue.sweepAndAlert();
      this.logger.log(
        `Overdue confirmation: listed=${result.listed} status=${result.status}`,
      );
    } catch (error) {
      this.logger.error(
        'Overdue confirmation cron tick failed.',
        error instanceof Error ? error.stack : String(error),
      );
    }
  }
}
