import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';

import { isLegacyCronEnabled } from '../common/legacy-cron-gate';
import { isOpsDailyReportEnabled } from './ops-daily-report-enabled';
import { OpsDailyReportService } from './ops-daily-report.service';

/**
 * 06:00 Asia/Bangkok, once a day: the ops report (#2878). An hour after the
 * 05:00 multi-link rate refresh (`MultiLinkRateRefreshCron`), whose results
 * it reads.
 *
 * The timezone is PINNED: containers run UTC, so a bare `0 0 6 * * *` would
 * send the morning report at 13:00 Bangkok.
 *
 * Two gates, the same pair as the 05:00 refresh: `CRON_ENABLED` makes the
 * worker the only sender, and the opt-in `OPS_DAILY_REPORT_ENABLED=1` decides
 * whether it sends at all (default off). The occurrence id is the Bangkok
 * date, so a second tick or a second worker the same day is a duplicate on
 * the delivery ledger, not a second email. Never throws.
 */
@Injectable()
export class OpsDailyReportCron {
  private readonly logger = new Logger(OpsDailyReportCron.name);

  constructor(private readonly report: OpsDailyReportService) {}

  @Cron('0 0 6 * * *', { timeZone: 'Asia/Bangkok' })
  async run(): Promise<void> {
    if (!isLegacyCronEnabled()) return;
    if (!isOpsDailyReportEnabled()) {
      this.logger.log(
        'Daily ops report skipped: OPS_DAILY_REPORT_ENABLED is not 1',
      );
      return;
    }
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
