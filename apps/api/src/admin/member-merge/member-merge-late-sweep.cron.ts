import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';

import { isLegacyCronEnabled } from 'src/common/legacy-cron-gate';
import { OpsAlertService } from 'src/ops-alert/ops-alert.service';
import { bangkokDayKey } from 'src/utils/bangkok-day';
import type { MemberMergeLateSweepResult } from './member-merge-late-sweep';
import { MemberMergeLateSweepPort } from './member-merge-late-sweep.port';

export const MEMBER_MERGE_LATE_SWEEP_ALERT =
  'ops.member_merge.late_sweep_failed' as const;

/**
 * #4336 slice B2 review M1: every 10 minutes, at second 40 (off the other
 * jobs' boundaries), the late sweep of member merges
 * (`member-merge-late-sweep.ts`).
 *
 * Gate: `CRON_ENABLED` makes the worker the only runner. The merge switch
 * (`MEMBER_MERGE_ENABLED`, D9) does not stop it (founder, 6 Nov 2026): late
 * orders of merges that already committed are moved even while new merges
 * are off. Each record is leased, so even two runners never sweep one merge
 * at once. Logs counts and merge ids only, never a member. A failed sweep sends
 * one ops alert a Bangkok day and is retried on the next tick; the run itself
 * never throws.
 */
@Injectable()
export class MemberMergeLateSweepCron {
  private readonly logger = new Logger(MemberMergeLateSweepCron.name);

  constructor(
    private readonly lateSweep: MemberMergeLateSweepPort,
    private readonly opsAlert: OpsAlertService,
  ) {}

  /** Every 10 minutes at second 40, outside the request path. */
  @Cron('40 */10 * * * *')
  async run(now: Date = new Date()): Promise<void> {
    if (!isLegacyCronEnabled()) return;
    let result: MemberMergeLateSweepResult;
    try {
      result = await this.lateSweep.sweepDue(now);
    } catch (error) {
      this.logger.error(
        `member merge late sweep failed to run (${(error as Error)?.name ?? 'Error'})`,
      );
      await this.alert(1, now);
      return;
    }
    if (result.swept > 0) {
      this.logger.log({
        event: 'member_merge_late_sweep',
        swept: result.swept,
        cleared: result.cleared,
        moved: result.moved,
        failed: result.failures.length,
      });
    }
    for (const failure of result.failures) {
      this.logger.error(
        `member merge ${failure.mergeId}: late sweep attempt ${failure.attempts} failed (${failure.error})`,
      );
    }
    if (result.failures.length > 0) {
      await this.alert(result.failures.length, now);
    }
  }

  private async alert(count: number, now: Date): Promise<void> {
    await this.opsAlert.dispatch({
      event: MEMBER_MERGE_LATE_SWEEP_ALERT,
      occurrenceId: `member-merge-late-sweep:${bangkokDayKey(now)}`,
      vars: { count: String(count), occurredAt: now.toISOString() },
      batchSize: count,
    });
  }
}
