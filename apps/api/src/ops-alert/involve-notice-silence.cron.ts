import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';

import { isLegacyCronEnabled } from '../common/legacy-cron-gate';
import { isInvolveNoticeSilenceAlertEnabled } from './partner-order-notice';
import { InvolveNoticeSilenceService } from './involve-notice-silence.service';

/**
 * Every hour at :15, Asia/Bangkok: the Involve 24-hour notice silence check
 * (#3133 C1). Hourly, so a stop is reported within about an hour of the 24-hour
 * mark rather than the next morning.
 *
 * Two gates: `CRON_ENABLED` makes the worker the only checker, and the opt-in
 * `INVOLVE_NOTICE_SILENCE_ALERT_ENABLED=1` decides whether it checks at all
 * (default off). Never throws.
 */
@Injectable()
export class InvolveNoticeSilenceCron {
  private readonly logger = new Logger(InvolveNoticeSilenceCron.name);

  constructor(private readonly silence: InvolveNoticeSilenceService) {}

  @Cron('0 15 * * * *', { timeZone: 'Asia/Bangkok' })
  async run(): Promise<void> {
    if (!isLegacyCronEnabled()) return;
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
