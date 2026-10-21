import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';

import { isLegacyCronEnabled } from '../common/legacy-cron-gate';
import { isUntaggedOrderAlertEnabled } from './untagged-orders';
import { UntaggedOrdersWeeklyService } from './untagged-orders-weekly.service';

/**
 * 06:30 Asia/Bangkok, once a day: the untagged-order alert (#3130 slice C).
 * After the 03:30 partner re-read and the 06:00 / 06:15 morning emails, and
 * before the 07:00 overdue list, so the count includes the night's orders and
 * the email does not land in the same minute as the others.
 *
 * Daily rather than weekly on purpose: it checks this week so far and last
 * week, so a burst is reported the morning after a shop crosses the level, not
 * up to seven days later. The occurrence id (week + shop) keeps it to one
 * email per shop per week.
 *
 * The timezone is PINNED: containers run UTC. Two gates: `CRON_ENABLED` makes
 * the worker the only sender, and the opt-in `UNTAGGED_ORDER_ALERT_ENABLED=1`
 * decides whether it sends at all (default off). That switch and the level
 * are set on gogocash-api and gogocash-worker together: the worker sends, and
 * the API shows the same values on the admin page. Never throws.
 */
@Injectable()
export class UntaggedOrdersWeeklyCron {
  private readonly logger = new Logger(UntaggedOrdersWeeklyCron.name);

  constructor(private readonly untagged: UntaggedOrdersWeeklyService) {}

  @Cron('0 30 6 * * *', { timeZone: 'Asia/Bangkok' })
  async run(): Promise<void> {
    if (!isLegacyCronEnabled()) return;
    if (!isUntaggedOrderAlertEnabled()) return;
    try {
      const result = await this.untagged.sweepAndAlert();
      this.logger.log(
        `Untagged-order alert: shops=${result.shops} status=${result.status}`,
      );
    } catch (error) {
      this.logger.error(
        'Untagged-order alert cron tick failed.',
        error instanceof Error ? error.stack : String(error),
      );
    }
  }
}
