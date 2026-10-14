import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';

import { isLegacyCronJobEnabled } from 'src/common/legacy-cron-gate';

import { QuestAdminService } from './quest-admin.service';
import { Quest } from './schemas/quest.schema';
import {
  AutoCloseQuestCandidate,
  isQuestAutoCloseEnabled,
  questAutoCloseExpectedRevision,
  shouldAutoCloseQuest,
} from './quest-auto-close';

export type QuestAutoCloseResult = { closed: number; refused: number };

/**
 * Writes the `status: 'close'` that nothing else wrote.
 *
 * Every minute rather than daily because the stored field is what the
 * rank-payout cron matches on, and that fires at 00:01 on the 7th
 * (`@Cron('0 1 0 7 * *')`, withdraw/tasksService). A campaign ending at 23:59
 * on the last of the month must be stored closed well before then; a one-minute
 * tick also means a deploy or restart across the boundary costs a minute of lag
 * rather than a whole month of unpaid prizes.
 *
 * Same CRON_ENABLED gate as its siblings so the sweep stays single-owned across
 * the two Railway stacks that share one database. The close itself still goes
 * through `closeQuest`, so its campaign_revision fence applies here too and a
 * double tick cannot double-write.
 */
@Injectable()
export class QuestAutoCloseCron {
  private readonly logger = new Logger(QuestAutoCloseCron.name);

  constructor(
    @InjectModel(Quest.name) private readonly questModel: Model<Quest>,
    private readonly questAdmin: QuestAdminService,
  ) {}

  @Cron(CronExpression.EVERY_MINUTE)
  async run(): Promise<void> {
    if (!isLegacyCronJobEnabled('quest_auto_close')) return;
    if (!isQuestAutoCloseEnabled()) return;

    try {
      const result = await this.sweep(new Date());
      if (result.closed > 0) {
        this.logger.log(
          `Quest auto-close: ${result.closed} quest(s) past their end date are now stored closed.`,
        );
      }
    } catch (error) {
      // A failed tick must never take the API process down. The next tick is
      // sixty seconds away and the sweep is idempotent.
      this.logger.error(
        `Quest auto-close sweep failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  async sweep(now: Date): Promise<QuestAutoCloseResult> {
    const candidates = (await this.questModel
      .find(
        { status: { $ne: 'close' } },
        {
          _id: 1,
          status: 1,
          start_date: 1,
          end_date: 1,
          campaign_revision: 1,
        },
      )
      .lean()) as unknown as Array<AutoCloseQuestCandidate & { _id: unknown }>;

    let closed = 0;
    let refused = 0;

    for (const quest of candidates) {
      if (!shouldAutoCloseQuest(quest, now)) continue;

      try {
        await this.questAdmin.closeQuest({
          quest_id: String(quest._id),
          expected_campaign_revision: questAutoCloseExpectedRevision(quest),
          status: 'close',
        });
        closed += 1;
      } catch (error) {
        // Losing the revision fence means the other stack closed it first —
        // the guard working, not an incident. Never let one loser strand the
        // quests queued behind it.
        refused += 1;
        this.logger.warn(
          `Quest auto-close refused for ${String(quest._id)}: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }

    return { closed, refused };
  }
}
