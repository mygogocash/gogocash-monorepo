import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';

import { isLegacyCronJobEnabled } from '../common/legacy-cron-gate';
import { MultiLinkRateRefreshService } from './multi-link-rate-refresh.service';

/**
 * 05:00 Asia/Bangkok, once a day: refresh the rates of every shop with more
 * than one live partner link, an hour before the 06:00 report reads them.
 *
 * The timezone is PINNED: containers run UTC, so a bare `0 0 5 * * *` would
 * run at noon Bangkok, after the report. Single-owned by the CRON_ENABLED gate
 * (the worker), like every other sweep here.
 *
 * Kill switch for this job alone: MULTI_LINK_RATE_REFRESH_ENABLED=false
 * (#2881). Unset = enabled; only the literal string `false` stops it, the same
 * idiom as CRON_ENABLED. Read on every tick, so no redeploy of code is needed.
 */
function isMultiLinkRateRefreshEnabled(
  raw: string | undefined = process.env.MULTI_LINK_RATE_REFRESH_ENABLED,
): boolean {
  return raw !== 'false';
}

@Injectable()
export class MultiLinkRateRefreshCron {
  private readonly logger = new Logger(MultiLinkRateRefreshCron.name);

  constructor(private readonly refresh: MultiLinkRateRefreshService) {}

  @Cron('0 0 5 * * *', { timeZone: 'Asia/Bangkok' })
  async run(): Promise<void> {
    if (!isLegacyCronJobEnabled('multi_link_rate_refresh')) return;
    if (!isMultiLinkRateRefreshEnabled()) {
      this.logger.log(
        'Multi-link rate refresh skipped: MULTI_LINK_RATE_REFRESH_ENABLED=false',
      );
      return;
    }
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
