import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';

import { isLegacyCronEnabled } from 'src/common/legacy-cron-gate';
import { referralBonusSettleMode } from 'src/point/referral-bonus-settle';
import { ReferralBonusPendingDigestService } from './referral-bonus-pending-digest.service';

/**
 * 08:00 Asia/Bangkok, once a day, after the nightly settle. The settle runs at
 * midnight UTC on the containers, which is 07:00 Bangkok, so the digest reads
 * what that night left behind.
 *
 * The timezone is PINNED, not inherited, as on the other digests here: a bare
 * cron on a UTC container would send the digest at 15:00 Bangkok, and no test of
 * the behaviour would notice.
 *
 * The digest sits behind the settle switch. It is sent only where the settle
 * step applies (`CRON_ENABLED` on, and `REFERRAL_BONUS_SETTLE_ENABLED` exactly 1).
 */
@Injectable()
export class ReferralBonusPendingDigestCron {
  private readonly logger = new Logger(ReferralBonusPendingDigestCron.name);

  constructor(private readonly digest: ReferralBonusPendingDigestService) {}

  @Cron('0 0 8 * * *', { timeZone: 'Asia/Bangkok' })
  async run(): Promise<void> {
    if (!isLegacyCronEnabled()) return;
    const mode = referralBonusSettleMode({
      cronEnabled: true,
      setting: process.env.REFERRAL_BONUS_SETTLE_ENABLED,
    });
    if (mode !== 'apply') return;
    try {
      const result = await this.digest.sweepAndAlert();
      this.logger.log(
        `Referral bonus pending digest: listed=${result.listed} status=${result.status}`,
      );
    } catch (error) {
      this.logger.error(
        'Referral bonus pending digest cron tick failed.',
        error instanceof Error ? error.stack : String(error),
      );
    }
  }
}
