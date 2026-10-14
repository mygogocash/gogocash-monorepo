import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';

import { isLegacyCronJobEnabled } from '../common/legacy-cron-gate';
import {
  formatSupportRetentionReport,
  isSupportRetentionSweepEnabled,
  SupportRetentionService,
} from './support-retention.service';

/**
 * 03:30 Asia/Bangkok, once a day: the support retention sweep (plan §14).
 *
 * Two gates: `CRON_ENABLED` picks the single owning stack, and
 * `SUPPORT_RETENTION_SWEEP_ENABLED=1` opts in (default off; the owner runs
 * `scripts/support-retention-sweep.ts --dry-run` first). Each run deletes at
 * most 1000 threads, so a first run after a long backlog spreads over days.
 * Logs counts only. Never throws.
 */
@Injectable()
export class SupportRetentionCron {
  private readonly logger = new Logger(SupportRetentionCron.name);

  constructor(private readonly retention: SupportRetentionService) {}

  @Cron('0 30 3 * * *', { timeZone: 'Asia/Bangkok' })
  async run(): Promise<void> {
    if (!isLegacyCronJobEnabled('support_retention')) return;
    if (!isSupportRetentionSweepEnabled()) return;
    try {
      const report = await this.retention.sweep({ dryRun: false });
      this.logger.log(
        `support.retention_sweep ${formatSupportRetentionReport(report)}`,
      );
    } catch (error) {
      this.logger.error(
        `support.retention_sweep result=error error=${
          error instanceof Error ? error.name : 'unknown'
        }`,
      );
    }
  }
}
