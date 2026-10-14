import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';

import { isLegacyCronJobEnabled } from '../common/legacy-cron-gate';
import { isTapsVsConversionsWeeklyEnabled } from './taps-vs-conversions-weekly';
import { TapsVsConversionsWeeklyService } from './taps-vs-conversions-weekly.service';

/**
 * Monday 06:45 Asia/Bangkok: last week's recorded taps vs tracked conversions
 * (#3096 slice C). After the 06:00 morning reports and the 06:30 untagged
 * sweep, so the week is closed and the inbox is already open.
 *
 * Monday only: one email per completed Bangkok ISO week. The occurrence id
 * (`taps-vs-conversions:<week>`) also blocks a duplicate if the tick retries.
 *
 * Two gates: `CRON_ENABLED` picks the cron owner; the opt-in
 * `TAPS_VS_CONVERSIONS_WEEKLY_ENABLED` decides whether it sends at all.
 */
@Injectable()
export class TapsVsConversionsWeeklyCron {
  private readonly logger = new Logger(TapsVsConversionsWeeklyCron.name);

  constructor(private readonly report: TapsVsConversionsWeeklyService) {}

  @Cron('0 45 6 * * 1', { timeZone: 'Asia/Bangkok' })
  async run(): Promise<void> {
    if (!isLegacyCronJobEnabled('taps_vs_conversions_weekly')) return;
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
