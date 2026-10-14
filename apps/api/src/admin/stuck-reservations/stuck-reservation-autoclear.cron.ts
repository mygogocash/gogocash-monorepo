import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';

import { isLegacyCronJobEnabled } from 'src/common/legacy-cron-gate';

import { StuckReservationAdminService } from './stuck-reservation-admin.service';

/**
 * Kill switch, separate from CRON_ENABLED on purpose.
 *
 * CRON_ENABLED decides which stack owns scheduled work. This decides whether
 * automated money-path recovery happens at all, which is a different question and
 * one an operator may need to answer in a hurry — e.g. if Involve's quota accounting
 * ever turns out to disagree with `hasDeeplink`. Only the literal string 'false'
 * disables, matching the existing idiom.
 */
export function isStuckReservationAutoClearEnabled(
  raw: string | undefined = process.env.STUCK_RESERVATION_AUTOCLEAR_ENABLED,
): boolean {
  return raw !== 'false';
}

/**
 * Resolves only the fence backed by one exact, trustworthy cached link.
 *
 * Runs at second 0, DELIBERATELY AHEAD of the alert sweep at second 30
 * (`stuck-mint-reservation.cron.ts`). The alert stamps `ops_alerted_at` and the
 * adoption unsets it, so running after would page a human about a block that then
 * healed itself. Missing, mismatched, ambiguous, or malformed evidence is never
 * auto-released; the alert remains the handoff to an authenticated operator.
 *
 * Same CRON_ENABLED gate as its sibling so the sweep stays single-owned across the
 * two Railway stacks that share one database.
 */
@Injectable()
export class StuckReservationAutoClearCron {
  private readonly logger = new Logger(StuckReservationAutoClearCron.name);

  constructor(
    private readonly stuckReservations: StuckReservationAdminService,
  ) {}

  @Cron('0 */10 * * * *')
  async run(): Promise<void> {
    if (!isLegacyCronJobEnabled('stuck_reservation_autoclear')) return;
    if (!isStuckReservationAutoClearEnabled()) return;

    try {
      const result = await this.stuckReservations.autoClear();

      if (result.adopted > 0) {
        this.logger.log(
          `Stuck-reservation auto-adoption: ${result.adopted} exact cached result(s) recovered.`,
        );
      }
      if (result.refused.length > 0) {
        // Not a failure. These are the rows where the safety argument does not
        // hold, so they are left for the alert sweep and a human.
        this.logger.log(
          `Stuck-reservation auto-adoption: ${result.refused.length} left for review (${result.refused
            .map((r) => r.reason)
            .join(', ')}).`,
        );
      }
    } catch (error) {
      // Swallowed on purpose: a failed tick must not take the API process with it.
      // The next tick retries, and the alert sweep still surfaces anything left.
      this.logger.error(
        'Stuck-reservation auto-adoption tick failed.',
        error instanceof Error ? error.stack : String(error),
      );
    }
  }
}
