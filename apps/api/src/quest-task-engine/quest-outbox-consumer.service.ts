import { randomUUID } from 'node:crypto';

import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { Types } from 'mongoose';

import { parseQuestTaskAwardKey } from 'src/ads/rewarded-ads-double';
import { AnalyticsService } from 'src/analytics/analytics.service';
import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import { mongoSessionOf } from 'src/data-access/transaction.mongo.adapter';
import { TransactionPort } from 'src/data-access/transaction.port';
import { NotificationService } from 'src/notification/notification.service';

import {
  QUEST_OUTBOX_DRAIN_TRANSACTION_PORT,
  QuestOutboxDrainPort,
} from './quest-outbox-drain.port';
import { QuestTaskProgressService } from './quest-task-progress.service';
import { QuestTaskTransactionService } from './quest-task-transaction.service';

const LEASE_MS = 30_000;

@Injectable()
export class QuestOutboxConsumerService {
  /** Analytics emits are fire-and-forget; a rejection must be logged, not thrown. */
  private readonly logger = new Logger(QuestOutboxConsumerService.name);
  private draining = false;

  constructor(
    // #6403 Part 3c-1: the award inside the run still writes through the
    // native session, so this is a MongoDB transaction whatever DATA_STORE says.
    @Inject(QUEST_OUTBOX_DRAIN_TRANSACTION_PORT)
    private readonly transaction: TransactionPort,
    private readonly drain: QuestOutboxDrainPort,
    private readonly progress: QuestTaskProgressService,
    private readonly transactions: QuestTaskTransactionService,
    private readonly analytics: AnalyticsService,
    @Optional()
    private readonly notifications?: NotificationService,
  ) {}

  @Interval('quest-task-v2-outbox', 1_000)
  async scheduledDrain(): Promise<void> {
    if (!this.transactions.enabled || this.draining) return;
    this.draining = true;
    try {
      for (let processed = 0; processed < 20; processed += 1) {
        if (!(await this.drainOne())) break;
      }
    } finally {
      this.draining = false;
    }
  }

  async drainOne(now = new Date()): Promise<boolean> {
    if (!this.transactions.enabled) return false;
    await this.transactions.assertReady();
    const leaseToken = randomUUID();
    const leased = await this.drain.claimNext(
      leaseToken,
      now,
      new Date(now.getTime() + LEASE_MS),
    );
    if (!leased) return false;

    // Awards to notify about, harvested inside the transaction and only sent
    // after it commits. withTransaction re-runs its callback on a transient
    // error, so this is overwritten (never appended to) per attempt.
    let outcome: Record<string, unknown> | undefined;
    // True from the call to run until its callback first starts. run opens the
    // session as its first step, so a rejection while this is true means the
    // event never ran (#6403 Part 3c-1, fix round 1).
    let openingTransaction = false;
    try {
      // #6458 Part 2: the THB quote this event can need is fetched here, after
      // the lease and before the transaction opens, so no network call holds
      // the transaction open. The payload is immutable, so the leased row asks
      // for the same quote the owned row reads. The callback only reads these
      // quotes: the driver's retry of it fetches nothing and sees the same
      // quote. A failed fetch is read back as it failed, and only when a task
      // needs the quote, so the event fails into the same retryable row and
      // back-off below.
      const eventFx = await this.progress.prefetchOutboxFx(leased);
      // The award's own error leaves the run as it threw it. Any other
      // duplicate key (the completion's) reaches the retry below as the
      // store's error, as it did when the drain held the session itself.
      let applyError: unknown;
      openingTransaction = true;
      try {
        await this.transaction.run(async (tx) => {
          openingTransaction = false;
          applyError = undefined;
          const owned = await this.drain.findOwned(leased._id, leaseToken, tx);
          if (!owned) {
            throw new Error('Quest outbox lease ownership was lost.');
          }
          try {
            outcome = await this.progress.applyOutboxInSession(
              owned,
              mongoSessionOf(tx),
              eventFx,
            );
          } catch (error) {
            applyError = error;
            throw error;
          }
          if (
            !(await this.drain.complete(owned._id, leaseToken, new Date(), tx))
          ) {
            throw new Error('Quest outbox completion CAS was lost.');
          }
        });
      } catch (error) {
        throw error !== applyError &&
          error instanceof DuplicateKeyError &&
          error.cause !== undefined
          ? error.cause
          : error;
      }
    } catch (error) {
      // A session that would not open leaves the lease to expire and drainOne
      // to reject, with no release and no ingestion write, as on main, where
      // startSession ran after the claim and outside this try. Failures once
      // the callback has started, commit failures included, are retried below.
      if (openingTransaction) throw error;
      const message =
        error instanceof Error ? error.message.slice(0, 1_000) : String(error);
      const attempt = Math.max(1, Number(leased.attempts ?? 1));
      const retryAt = new Date(
        Date.now() + Math.min(300_000, 1_000 * 2 ** Math.min(8, attempt - 1)),
      );
      await Promise.all([
        this.drain.release(leased._id, leaseToken, retryAt, message),
        this.markIngestionRetryable(
          leased.source_type,
          leased.source_event_id,
          message,
        ),
      ]);
      return true;
    }

    // Success path only — the catch above returns. Deliberately outside the try:
    // the points are already durably credited, so a mail failure must not reach
    // the retryable handler and re-run the effects. Reached only after commit, so
    // a rolled-back award is never emailed about. Analytics follows the same
    // rule: never emit from applyEffect inside the retryable transaction.
    await this.notifyQuestAwards(outcome);
    await this.captureQuestAnalytics(outcome);
    await this.reverseAdDoublesAfterCommit(outcome, String(leased._id));
    return true;
  }

  /**
   * "You earned N points" email, one per committed award in this outbox event.
   *
   * Idempotency reuses the point-ledger key: the very same string that stops the
   * ledger double-paying stops the email double-sending, so the money and the
   * mail can never disagree about how many times something happened. That makes
   * re-dispatching on a replayed outbox row safe (and desirable — it is how a
   * notification lost to a crash between commit and send eventually arrives).
   */
  private async notifyQuestAwards(
    outcome: Record<string, unknown> | undefined,
  ): Promise<void> {
    if (!this.notifications || !outcome) return;
    const effects = Array.isArray(outcome.effects) ? outcome.effects : [];
    for (const effect of effects) {
      const award = (effect ?? {}) as {
        ledger_type?: string;
        ledger_key?: string;
        beneficiary_user_id?: string;
        points_awarded?: number;
        quest_id?: string;
      };
      // 'remove' is a clawback (the source conversion reversed) and a missing
      // ledger row means progress advanced without an award. Neither earned
      // anything, so neither gets told it did.
      if (award.ledger_type !== 'add') continue;
      const userId = String(award.beneficiary_user_id ?? '');
      const occurrenceId = String(award.ledger_key ?? '');
      const points = Number(award.points_awarded ?? 0);
      if (!userId || !occurrenceId || !(points > 0)) continue;
      try {
        await this.notifications.dispatch({
          userId,
          event: 'quest.points_earned',
          occurrenceId,
          vars: {
            points: String(points),
            reference: String(award.quest_id ?? ''),
          },
        });
      } catch {
        // One member's mail failure must not stop the remaining awards in this
        // event from being notified.
      }
    }
  }

  /**
   * Post-commit quest funnel events. Iterates realized effects only — never
   * called from applyEffect inside the retryable transaction.
   */
  private async captureQuestAnalytics(
    outcome: Record<string, unknown> | undefined,
  ): Promise<void> {
    if (!outcome) return;
    const effects = Array.isArray(outcome.effects) ? outcome.effects : [];
    const questCompletenessChecked = new Set<string>();

    for (const effect of effects) {
      const realized = (effect ?? {}) as {
        completed?: boolean;
        quest_id?: string;
        task_key?: string;
        beneficiary_user_id?: string;
        points_awarded?: number;
      };
      if (realized.completed !== true) continue;

      const questId = String(realized.quest_id ?? '');
      const taskId = String(realized.task_key ?? '');
      const userId = String(realized.beneficiary_user_id ?? '');
      if (!questId || !taskId || !userId) continue;

      try {
        this.analytics
          .capture(
            'quest_task_completed',
            { userId, distinctId: userId, platform: 'api' },
            { quest_id: questId, task_id: taskId },
          )
          .catch((error: unknown) =>
            this.logger.error(
              `Analytics emit failed for quest_task_completed: ${
                error instanceof Error ? error.name : 'unknown error'
              }`,
            ),
          );
      } catch {
        // Analytics must not fail the outbox success path.
      }

      const completenessKey = `${questId}:${userId}`;
      if (questCompletenessChecked.has(completenessKey)) continue;
      questCompletenessChecked.add(completenessKey);

      try {
        const snapshot = await this.progress.questCompletionSnapshot(
          questId,
          userId,
        );
        if (!snapshot?.complete) continue;
        this.analytics
          .capture(
            'quest_completed',
            { userId, distinctId: userId, platform: 'api' },
            {
              quest_id: questId,
              tasks_completed: snapshot.tasks_completed,
              points_awarded: snapshot.points_awarded,
            },
          )
          .catch((error: unknown) =>
            this.logger.error(
              `Analytics emit failed for quest_completed: ${
                error instanceof Error ? error.name : 'unknown error'
              }`,
            ),
          );
      } catch {
        // Analytics must not fail the outbox success path.
      }
    }
  }

  /**
   * #4012: a reversed plain task award takes its rewarded-ad double back once
   * this event has committed. A double minted while the reversal ran is visible
   * now, and a reversal that committed first is visible to the after-mint check,
   * so whichever write lands second sees the first. The same current-award rule
   * applies, so a replayed outcome for an older epoch reverses nothing. No
   * session: the reversal is its own write, and a failure here never fails the
   * drain. The failure event carries the outbox id and the error name only.
   */
  private async reverseAdDoublesAfterCommit(
    outcome: Record<string, unknown> | undefined,
    outboxId: string,
  ): Promise<void> {
    if (!outcome) return;
    const effects = Array.isArray(outcome.effects) ? outcome.effects : [];
    for (const effect of effects) {
      const removal = (effect ?? {}) as {
        ledger_type?: string;
        ledger_key?: string;
        beneficiary_user_id?: string;
      };
      if (removal.ledger_type !== 'remove') continue;
      const memberHex = String(removal.beneficiary_user_id ?? '');
      const award = parseQuestTaskAwardKey(
        String(removal.ledger_key ?? '').replace(/:compensation$/, ''),
        memberHex,
      );
      if (!award) continue;
      try {
        const reversal = await this.drain.reverseAdDoubleIfAwardReversed(
          new Types.ObjectId(memberHex),
          award.identity,
        );
        if (reversal.created) {
          this.logger.warn('rewarded_ads_double_reversed_after_commit');
        }
      } catch (error) {
        const name = error instanceof Error ? error.name : 'unknown error';
        this.logger.error(
          `rewarded_ads_double_reverse_after_commit_failed outbox=${outboxId} error=${name}`,
        );
      }
    }
  }

  private async markIngestionRetryable(
    sourceType: string,
    sourceEventId: string,
    message: string,
  ): Promise<void> {
    const existing = await this.drain.findIngestion(sourceType, sourceEventId);
    if (
      existing &&
      ['completed', 'ignored', 'quarantined'].includes(existing.status)
    ) {
      return;
    }
    if (existing) {
      await this.drain.markIngestionRetryableById(existing._id, message);
      return;
    }
    const inserted = await this.drain.insertIngestionRetryableIfAbsent(
      sourceType,
      sourceEventId,
      message,
    );
    if (inserted === 'duplicate') {
      await this.drain.markIngestionRetryableByKey(
        sourceType,
        sourceEventId,
        message,
      );
    }
  }
}
