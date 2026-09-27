import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';

import { isLegacyCronEnabled } from '../common/legacy-cron-gate';
import { MultiLinkRateRefreshService } from './multi-link-rate-refresh.service';

/**
 * 05:00 Asia/Bangkok, once a day: refresh the rates of every shop with more
 * than one live partner link, an hour before the 06:00 report reads them.
 *
 * The timezone is PINNED: containers run UTC, so a bare `0 0 5 * * *` would
 * run at noon Bangkok, after the report. Single-owned by the CRON_ENABLED gate
 * (the worker), like every other sweep here.
 */
@Injectable()
export class MultiLinkRateRefreshCron {
  private readonly logger = new Logger(MultiLinkRateRefreshCron.name);

  constructor(private readonly refresh: MultiLinkRateRefreshService) {}

  @Cron('0 0 5 * * *', { timeZone: 'Asia/Bangkok' })
  async run(): Promise<void> {
    if (!isLegacyCronEnabled()) return;
    try {
      await this.refresh.refreshAll();
    } catch (error) {
      this.logger.error(
        'Multi-link rate refresh cron tick failed.',
        error instanceof Error ? error.stack : String(error),
      );
    }
  }
}
