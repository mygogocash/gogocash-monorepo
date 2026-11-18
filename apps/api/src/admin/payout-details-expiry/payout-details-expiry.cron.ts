import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';

import { isLegacyCronEnabled } from 'src/common/legacy-cron-gate';
import {
  WriteFenceLostError,
  captureSchedulerFence,
  runWithWriteFence,
} from 'src/common/scheduler-lock/scheduler-fence';
import {
  WithdrawalsBrakeError,
  isWithdrawalsEnabled,
} from 'src/withdraw/withdraw-gate';

import {
  PAYOUT_DETAILS_EXPIRY_ENV,
  payoutDetailsExpiryMode,
} from './payout-details-expiry';
import {
  PayoutDetailsExpiryBrakeError,
  PayoutDetailsExpiryFenceRefusedError,
  PayoutDetailsExpiryService,
} from './payout-details-expiry.service';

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
 *
 * #6758: this runs on the worker, which reads the brake from its own
 * environment. The sweep also reads it before every row and before each
 * ending commits; a brake read mid-tick ends the tick with one
 * `withdrawals_brake` warning carrying what the tick did before it.
 *
 * Write fence (#6358 Part 2): the run captures the scheduler lock's fence once,
 * at its start, and each ending's transaction checks it first. When another
 * process took the lock over since the start, the ending is refused with
 * nothing committed and the sweep ends; the tick logs `scheduler_fence_refused`
 * and the next daily run picks the request up. With SCHEDULER_LOCK_ENABLED not
 * exactly `1` there is no fence and the run is as before.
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
      const result = await runWithWriteFence(captureSchedulerFence(), () =>
        this.expiry.sweep({ apply: mode === 'apply' }),
      );
      this.logger.log({
        event: 'payout_details_expiry',
        mode,
        ...result,
      });
    } catch (error) {
      if (error instanceof WriteFenceLostError) {
        this.logger.warn({
          event: 'scheduler_fence_refused',
          job: 'payout_details_expiry',
          mode,
          // What the tick did before the refusal; counts only.
          ...(error instanceof PayoutDetailsExpiryFenceRefusedError
            ? error.counts
            : {}),
        });
        return;
      }
      // #6758: the brake was set while the tick ran. The rows it had not
      // reached are untouched and an ending in flight was rolled back; the
      // first tick after the brake is lifted picks them up.
      if (error instanceof WithdrawalsBrakeError) {
        this.logger.warn({
          event: 'withdrawals_brake',
          job: 'payout_details_expiry',
          reason: 'WITHDRAWALS_ENABLED=false',
          mode,
          // What the tick did before the brake; counts only.
          ...(error instanceof PayoutDetailsExpiryBrakeError
            ? error.counts
            : {}),
        });
        return;
      }
      this.logger.error(
        `Payout-details expiry tick failed (${PAYOUT_DETAILS_EXPIRY_ENV}=${mode}).`,
        error instanceof Error ? error.stack : String(error),
      );
    }
  }
}
