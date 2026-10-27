import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';

import { isLegacyCronEnabled } from 'src/common/legacy-cron-gate';
import { isWithdrawalsEnabled } from 'src/withdraw/withdraw-gate';

import {
  PAYOUT_DETAILS_EXPIRY_ENV,
  payoutDetailsExpiryMode,
} from './payout-details-expiry';
import { PayoutDetailsExpiryService } from './payout-details-expiry.service';

/**
 * #3473. 06:10 Asia/Bangkok, once a day: stamp, notice and end the bank
 * transfers still waiting on their payout details (see the service for the
 * rules).
 *
 * Gates, in order: `CRON_ENABLED` makes the worker the only runner; the opt-in
 * `PAYOUT_DETAILS_EXPIRY_ENABLED` decides whether it writes (`1`), only counts
 * (`dry-run`), or does nothing (anything else, the default); and the master
 * `WITHDRAWALS_ENABLED=false` brake pauses it too, so no request ends while
 * withdrawals are switched off. The switch is read on every tick. Logs counts
 * only, never a member or a request. Never throws: a failed tick is retried by
 * the next one.
 */
@Injectable()
export class PayoutDetailsExpiryCron {
  private readonly logger = new Logger(PayoutDetailsExpiryCron.name);

  constructor(private readonly expiry: PayoutDetailsExpiryService) {}

  @Cron('0 10 6 * * *', { timeZone: 'Asia/Bangkok' })
  async run(): Promise<void> {
    if (!isLegacyCronEnabled()) return;
    const mode = payoutDetailsExpiryMode();
    if (mode === 'off') return;
    if (!isWithdrawalsEnabled()) {
      this.logger.warn(
        `Payout-details expiry skipped: WITHDRAWALS_ENABLED=false (${PAYOUT_DETAILS_EXPIRY_ENV}=${mode}).`,
      );
      return;
    }
    try {
      const result = await this.expiry.sweep({ apply: mode === 'apply' });
      this.logger.log({
        event: 'payout_details_expiry',
        mode,
        ...result,
      });
    } catch (error) {
      this.logger.error(
        `Payout-details expiry tick failed (${PAYOUT_DETAILS_EXPIRY_ENV}=${mode}).`,
        error instanceof Error ? error.stack : String(error),
      );
    }
  }
}
