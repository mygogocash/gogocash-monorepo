import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';

import { isLegacyCronEnabled } from '../common/legacy-cron-gate';
import { isTapsVsConversionsWeeklyEnabled } from './taps-vs-conversions-weekly';
import { TapsVsConversionsWeeklyService } from './taps-vs-conversions-weekly.service';

/**
 * Monday 06:45 Asia/Bangkok: last week's recorded taps vs tracked
 * conversions (#3096). After the 06:00 report, the 06:15 reminder and the
 * 06:30 untagged-order alert, and before the 07:00 overdue list, so the week
 * is closed and the email does not land in the same minute as the others.
 *
 * The timezone is PINNED: containers run UTC. Monday only, one email per
 * completed Bangkok ISO week; the occurrence id (`taps-vs-conversions:<week>`)
 * also stops a duplicate if the tick runs twice. Two gates: `CRON_ENABLED`
 * makes the worker the only sender, and the opt-in
 * `TAPS_VS_CONVERSIONS_WEEKLY_ENABLED=1` decides whether it sends at all
 * (default off). Never throws.
 */
@Injectable()
export class TapsVsConversionsWeeklyCron {
  private readonly logger = new Logger(TapsVsConversionsWeeklyCron.name);

  constructor(private readonly report: TapsVsConversionsWeeklyService) {}

  @Cron('0 45 6 * * 1', { timeZone: 'Asia/Bangkok' })
  async run(): Promise<void> {
    if (!isLegacyCronEnabled()) return;
    if (!isTapsVsConversionsWeeklyEnabled()) return;
    try {
      const result = await this.report.sendWeeklyReport();
      this.logger.log(
        `Taps-vs-conversions weekly: shops=${result.shops} status=${result.status}`,
      );
    } catch (error) {
      this.logger.error(
        'Taps-vs-conversions weekly cron tick failed.',
        error instanceof Error ? error.stack : String(error),
      );
    }
  }
}
