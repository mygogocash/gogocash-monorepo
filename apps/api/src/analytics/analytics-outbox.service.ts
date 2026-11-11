import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import mongoose, { Model } from 'mongoose';
import {
  AnalyticsOutbox,
  AnalyticsOutboxDocument,
} from './schemas/analytics-outbox.schema';

/** All money-authoritative outbox rows share this source_type; `source_event_id` (the caller's deterministic `insertId`) is what makes the pair unique. */
const ANALYTICS_MONEY_EVENT_SOURCE_TYPE = 'analytics_money_event';

export type EnqueueMoneyEventInput = {
  /** Deterministic idempotency key from the caller (e.g. `conversion:<id>:<status>`, `withdraw:<id>:requested`, `points:<ledgerKey>`). */
  insertId: string;
  eventName: string;
  distinctId: string;
  payload: Record<string, unknown>;
  occurredAt: Date;
};

@Injectable()
export class AnalyticsOutboxService {
  constructor(
    @InjectModel(AnalyticsOutbox.name)
    private readonly model: Model<AnalyticsOutboxDocument>,
  ) {}

  async enqueueMoneyEvent(
    input: EnqueueMoneyEventInput,
  ): Promise<AnalyticsOutboxDocument> {
    const insertId = input.insertId?.trim();
    if (!insertId) {
      throw new Error('enqueueMoneyEvent requires a non-empty insertId');
    }

    const now = new Date();
    return this.model.findOneAndUpdate(
      {
        source_type: ANALYTICS_MONEY_EVENT_SOURCE_TYPE,
        source_event_id: insertId,
      },
      {
        $setOnInsert: {
          source_type: ANALYTICS_MONEY_EVENT_SOURCE_TYPE,
          source_event_id: insertId,
          event_name: input.eventName,
          distinct_id: input.distinctId,
          payload: input.payload,
          occurred_at: input.occurredAt,
          status: 'pending',
          attempts: 0,
          available_at: now,
        },
      },
      { upsert: true, returnDocument: 'after' },
    );
  }

  /** Delivered rows older than the retention window (default 30 days) — safe to trim, PostHog is already durable for them. */
  async pruneDelivered(cutoff: Date): Promise<number> {
    const result = await this.model.deleteMany({
      status: 'completed',
      delivered_at: mongoose.trusted({ $lte: cutoff }),
    });
    return result.deletedCount ?? 0;
  }

  /**
   * Reconciliation stub (PH-1.4). `enqueueMoneyEvent` is only as durable as
   * every call site that's been updated to call it — today that's none; see
   * `docs/posthog-environments.md` for the rollout gap. A real
   * reconciliation job would scan `Conversion` / withdraw / point-ledger
   * collections for rows in the lookback window with no matching
   * `(analytics_money_event, insertId)` outbox row and re-enqueue them.
   *
   * That requires injecting those collections' models here, which would
   * pull unrelated business modules into `AnalyticsModule` — deliberately
   * deferred until money-path call sites actually populate `insertId`, so
   * this stub does not silently under-report a gap that isn't wired yet.
   */
  async reconcileMissingRows(): Promise<{ scanned: number; enqueued: number }> {
    return { scanned: 0, enqueued: 0 };
  }
}
