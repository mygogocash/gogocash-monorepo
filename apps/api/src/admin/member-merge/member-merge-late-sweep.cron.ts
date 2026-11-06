import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Cron } from '@nestjs/schedule';
import type { Model } from 'mongoose';

import { isLegacyCronEnabled } from 'src/common/legacy-cron-gate';
import { OpsAlertService } from 'src/ops-alert/ops-alert.service';
import { User } from 'src/user/schemas/user.schema';
import { bangkokDayKey } from 'src/utils/bangkok-day';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import {
  runMemberMergeLateSweep,
  type MemberMergeLateSweepResult,
} from './member-merge-late-sweep';
import { isMemberMergeEnabled } from './member-merge-switch';
import { MemberMerge } from './schemas/member-merge.schema';

export const MEMBER_MERGE_LATE_SWEEP_ALERT =
  'ops.member_merge.late_sweep_failed' as const;

/**
 * #4336 slice B2 review M1: every 10 minutes, at second 40 (off the other
 * jobs' boundaries), the late sweep of member merges
 * (`member-merge-late-sweep.ts`).
 *
 * Gates, in order: `CRON_ENABLED` makes the worker the only runner; the
 * merge switch (`MEMBER_MERGE_ENABLED`, D9) keeps it off while merging is
 * off. Each record is leased, so even two runners never sweep one merge at
 * once. Logs counts and merge ids only, never a member. A failed sweep sends
 * one ops alert a Bangkok day and is retried on the next tick; the run itself
 * never throws.
 */
@Injectable()
export class MemberMergeLateSweepCron {
  private readonly logger = new Logger(MemberMergeLateSweepCron.name);

  constructor(
    @InjectModel(MemberMerge.name)
    private readonly memberMergeModel: Model<MemberMerge>,
    @InjectModel(User.name) private readonly userModel: Model<User>,
    @InjectModel(Conversion.name)
    private readonly conversionModel: Model<Conversion>,
    private readonly opsAlert: OpsAlertService,
  ) {}

  @Cron('40 */10 * * * *')
  async run(now: Date = new Date()): Promise<void> {
    if (!isLegacyCronEnabled()) return;
    if (!isMemberMergeEnabled()) return;
    let result: MemberMergeLateSweepResult;
    try {
      result = await runMemberMergeLateSweep(
        {
          memberMergeModel: this.memberMergeModel,
          models: { users: this.userModel, conversions: this.conversionModel },
        },
        now,
      );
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
