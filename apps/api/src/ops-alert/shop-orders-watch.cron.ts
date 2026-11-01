import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';

import { isLegacyCronEnabled } from '../common/legacy-cron-gate';
import { shopOrdersWatchMode } from './shop-orders-watch';
import { ShopOrdersWatchService } from './shop-orders-watch.service';

/**
 * 07:30 Asia/Bangkok, every day: the shop orders watch (#3133 F2). After the
 * 07:00 overdue list, so the email does not land in the same minute as the
 * others.
 *
 * The timezone is PINNED: containers run UTC. Two gates: `CRON_ENABLED` makes
 * the worker the only runner, and `SHOP_ORDERS_WATCH_ENABLED` (`1` or
 * `dry-run`) decides whether it runs at all (default off). The occurrence id
 * (`shop-orders-drop:<day>`) stops a second email if the tick runs twice.
 * Never throws.
 */
@Injectable()
export class ShopOrdersWatchCron {
  private readonly logger = new Logger(ShopOrdersWatchCron.name);

  constructor(private readonly watch: ShopOrdersWatchService) {}

  @Cron('0 30 7 * * *', { timeZone: 'Asia/Bangkok' })
  async run(): Promise<void> {
    if (!isLegacyCronEnabled()) return;
    if (shopOrdersWatchMode() === 'off') return;
    try {
      const result = await this.watch.run();
      this.logger.log(
        `Shop orders watch: status=${result.status} judged=${result.judged} flagged=${result.flagged}`,
      );
    } catch (error) {
      this.logger.error(
        'Shop orders watch cron tick failed.',
        error instanceof Error ? error.stack : String(error),
      );
    }
  }
}
