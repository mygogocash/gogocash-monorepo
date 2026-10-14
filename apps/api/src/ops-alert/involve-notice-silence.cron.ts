import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';

import { isLegacyCronJobEnabled } from '../common/legacy-cron-gate';
import { isInvolveNoticeSilenceAlertEnabled } from './partner-order-notice';
import { InvolveNoticeSilenceService } from './involve-notice-silence.service';

/**
 * Every hour, Asia/Bangkok: Involve 24h notice-silence check (#3133 C1).
 *
 * Hourly so a stop is found within ~1h of the 24h mark, not the next morning.
 * CRON_ENABLED picks the worker; INVOLVE_NOTICE_SILENCE_ALERT_ENABLED is the
 * dark-ship switch until the email plan names recipients.
 */
@Injectable()
export class InvolveNoticeSilenceCron {
  private readonly logger = new Logger(InvolveNoticeSilenceCron.name);

  constructor(private readonly silence: InvolveNoticeSilenceService) {}

  @Cron('0 15 * * * *', { timeZone: 'Asia/Bangkok' })
  async run(): Promise<void> {
    if (!isLegacyCronJobEnabled('involve_notice_silence')) return;
    if (!isInvolveNoticeSilenceAlertEnabled()) return;
    try {
      const result = await this.silence.checkAndAlert();
      this.logger.log(
        `Involve notice silence: status=${result.status}${
          result.hoursSilent !== undefined
            ? ` hoursSilent=${result.hoursSilent}`
            : ''
        }`,
      );
    } catch (error) {
      this.logger.error(
        'Involve notice silence cron tick failed.',
        error instanceof Error ? error.stack : String(error),
      );
    }
  }
}
