import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';

import { isLegacyCronJobEnabled } from '../common/legacy-cron-gate';
import { isOpsDailyReportEnabled } from './ops-daily-report-enabled';
import { OpsDailyReportService } from './ops-daily-report.service';

/**
 * 06:00 Asia/Bangkok, once a day: the ops report (#2878). An hour after the
 * 05:00 multi-link rate refresh, whose results it reads.
 *
 * The timezone is PINNED: containers run UTC, so a bare `0 0 6 * * *` would
 * send the morning report at 13:00 Bangkok.
 *
 * Two gates. `CRON_ENABLED` makes the worker the only sender; the opt-in
 * `OPS_DAILY_REPORT_ENABLED` decides whether it sends at all. The occurrence
 * id is the Bangkok date, so a second tick the same day is a duplicate on the
 * delivery ledger, not a second email.
 */
@Injectable()
export class OpsDailyReportCron {
  private readonly logger = new Logger(OpsDailyReportCron.name);

  constructor(private readonly report: OpsDailyReportService) {}

  @Cron('0 0 6 * * *', { timeZone: 'Asia/Bangkok' })
  async run(): Promise<void> {
    if (!isLegacyCronJobEnabled('ops_daily_report')) return;
    if (!isOpsDailyReportEnabled()) return;
    try {
      const result = await this.report.sendDailyReport();
      this.logger.log(`Daily ops report: status=${result.status}`);
    } catch (error) {
      this.logger.error(
        'Daily ops report cron tick failed.',
        error instanceof Error ? error.stack : String(error),
      );
    }
  }
}
