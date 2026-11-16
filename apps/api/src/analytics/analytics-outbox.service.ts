import { Injectable } from '@nestjs/common';
import {
  AnalyticsOutboxPort,
  type AnalyticsOutboxRow,
} from './analytics-outbox.port';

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
  constructor(private readonly port: AnalyticsOutboxPort) {}

  async enqueueMoneyEvent(
    input: EnqueueMoneyEventInput,
  ): Promise<AnalyticsOutboxRow> {
    const insertId = input.insertId?.trim();
    if (!insertId) {
      throw new Error('enqueueMoneyEvent requires a non-empty insertId');
    }

    const now = new Date();
    return this.port.enqueue({
      sourceType: ANALYTICS_MONEY_EVENT_SOURCE_TYPE,
      sourceEventId: insertId,
      eventName: input.eventName,
      distinctId: input.distinctId,
      payload: input.payload,
      occurredAt: input.occurredAt,
      availableAt: now,
    });
  }

  /** Delivered rows older than the retention window (default 30 days) — safe to trim, PostHog is already durable for them. */
  async pruneDelivered(cutoff: Date): Promise<number> {
    return this.port.deleteDeliveredUpTo(cutoff);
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
