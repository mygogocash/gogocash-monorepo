import { Injectable } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';

import { isLegacyCronJobEnabled } from '../common/legacy-cron-gate';
import { ReferralReconcileService } from './referral-reconcile.service';

/**
 * Nightly, at an odd minute.
 *
 * Daily is the right cadence: nothing here is urgent. An inviter credited
 * tonight rather than this afternoon earns from their friend's NEXT approved
 * purchase either way, and settled purchases are never reopened — so a day of
 * delay costs nobody anything, while a tighter loop would walk every
 * un-credited member over and over for no gain.
 *
 * Offset off the minute and hour boundary like the other in-process jobs, so
 * ticks do not contend. Ownership is the CRON_ENABLED gate, same as its
 * siblings, which keeps the sweep single-owned across replicas — and the sweep
 * is idempotent anyway: a second run finds those members already referred and
 * writes nothing.
 */
@Injectable()
export class ReferralReconcileCron {
  constructor(private readonly reconcile: ReferralReconcileService) {}

  @Cron('20 40 3 * * *')
  async run(): Promise<void> {
    // Stated here as well as inside the service. The house rule is that a
    // scheduled handler opens with its ownership gate, so that which stack owns
    // a job is readable at the schedule rather than one call away — and this
    // one can move money.
    if (!isLegacyCronJobEnabled('referral_reconcile')) return;
    await this.reconcile.run();
  }
}
