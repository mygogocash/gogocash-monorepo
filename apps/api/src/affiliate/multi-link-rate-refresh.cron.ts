import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';

import { isLegacyCronEnabled } from '../common/legacy-cron-gate';
import { MultiLinkRateRefreshService } from './multi-link-rate-refresh.service';

/**
 * Opt-in switch for this job alone (#2834, #2881). Fail-closed: only the
 * literal `1` turns it on; unset, `0`, `true` and `' 1 '` keep it off. Read on
 * every tick, so flipping it needs no code deploy.
 */
export function isMultiLinkRateRefreshEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return env.MULTI_LINK_RATE_REFRESH_ENABLED === '1';
}

/**
 * 05:00 Asia/Bangkok, once a day: refresh the rates of every brand-country
 * pair with more than one live partner link, an hour before the 06:00 report
 * reads them.
 *
 * The timezone is PINNED: containers run UTC, so a bare `0 0 5 * * *` would
 * run at noon Bangkok, after the report. Two gates: `CRON_ENABLED` picks the
 * single owning stack (the worker), and `MULTI_LINK_RATE_REFRESH_ENABLED=1`
 * opts in (default off). Never throws.
 */
@Injectable()
export class MultiLinkRateRefreshCron {
  private readonly logger = new Logger(MultiLinkRateRefreshCron.name);

  constructor(private readonly refresh: MultiLinkRateRefreshService) {}

  @Cron('0 0 5 * * *', { timeZone: 'Asia/Bangkok' })
  async run(): Promise<void> {
    if (!isLegacyCronEnabled()) return;
    if (!isMultiLinkRateRefreshEnabled()) {
      this.logger.log(
        'Multi-link rate refresh skipped: MULTI_LINK_RATE_REFRESH_ENABLED is not 1',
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
