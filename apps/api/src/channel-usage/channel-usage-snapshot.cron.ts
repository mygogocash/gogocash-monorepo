import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';

import { isLegacyCronJobEnabled } from '../common/legacy-cron-gate';
import { isChannelUsageSnapshotEnabled } from './channel-usage-enabled';
import { ChannelUsageSnapshotService } from './channel-usage-snapshot.service';

/**
 * 02:00 Asia/Bangkok, once a day: read LINE's free quota counters.
 *
 * Timezone is pinned; containers run UTC. 02:00 ICT is 04:00 JST, so the
 * calendar day agrees whether LINE resets its month on Thai or Japan time.
 * The trade-off is that a month's final reading is taken early on its last
 * day; the card shows `snapshot_at` so "as of" is explicit.
 *
 * Two gates: `CRON_ENABLED` picks the single owning stack, and
 * `CHANNEL_USAGE_SNAPSHOT_ENABLED=1` opts in. Idempotency is the unique
 * `(provider, date)` row, so a second owner could not double-write anyway.
 */
@Injectable()
export class ChannelUsageSnapshotCron {
  private readonly logger = new Logger(ChannelUsageSnapshotCron.name);

  constructor(private readonly snapshots: ChannelUsageSnapshotService) {}

  @Cron('0 0 2 * * *', { timeZone: 'Asia/Bangkok' })
  async run(): Promise<void> {
    if (!isLegacyCronJobEnabled('channel_usage_snapshot')) return;
    if (!isChannelUsageSnapshotEnabled()) return;
    try {
      await this.snapshots.snapshotLine();
    } catch (error) {
      this.logger.error(
        `Channel usage snapshot tick failed: error=${
          error instanceof Error ? error.name : 'unknown error'
        }`,
      );
    }
  }
}
