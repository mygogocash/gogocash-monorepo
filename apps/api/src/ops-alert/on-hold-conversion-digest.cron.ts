import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';

import { isLegacyCronJobEnabled } from '../common/legacy-cron-gate';
import { OnHoldConversionDigestService } from './on-hold-conversion-digest.service';

/**
 * 06:00 Asia/Bangkok, once a day.
 *
 * The timezone is PINNED, not inherited. Our containers run UTC, so a bare
 * `0 0 6 * * *` would deliver the morning digest at one in the afternoon
 * Bangkok time — a silent, plausible-looking failure no test catches, because
 * the cron still fires exactly once a day.
 *
 * Single-owned by the CRON_ENABLED gate like every other sweep here. The
 * occurrenceId is the Bangkok date, so even if two stacks ticked, the second
 * dispatch is `skipped_duplicate` rather than a second email.
 */
@Injectable()
export class OnHoldConversionDigestCron {
  private readonly logger = new Logger(OnHoldConversionDigestCron.name);

  constructor(private readonly digest: OnHoldConversionDigestService) {}

  @Cron('0 0 6 * * *', { timeZone: 'Asia/Bangkok' })
  async run(): Promise<void> {
    if (!isLegacyCronJobEnabled('on_hold_conversion_digest')) return;
    try {
      const result = await this.digest.sweepAndAlert();
      this.logger.log(
        `On-hold conversion digest: listed=${result.listed} status=${result.status}`,
      );
    } catch (error) {
      this.logger.error(
        'On-hold conversion digest cron tick failed.',
        error instanceof Error ? error.stack : String(error),
      );
    }
  }
}
