import { randomUUID } from 'node:crypto';

import { Inject, Injectable, Logger } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { Types } from 'mongoose';

import { QuestConversionLifecycleService } from './conversion-lifecycle.service';
import { canonicalConversionIdentity } from './conversion-provider-identity';
import { QuestTaskTransactionService } from './quest-task-transaction.service';
import { QuestOutboxPort, type QuestOutboxWrite } from './quest-outbox.port';
import {
  QuestReconciliationPort,
  type ReconciliationCursor,
  type ReconciliationHighWaterField,
} from './quest-reconciliation.port';

/**
 * One cursor holds the scheduled scan's lease and where it got to. Transition
 * rows are append-only and every field is immutable, so a row scanned once
 * never needs scanning again: the tick resumes after the stored `_id`.
 */
const RECONCILIATION_PAGE_SIZE = 100;
/** Pages per source per tick; a backlog is worked off over later ticks. */
const RECONCILIATION_MAX_PAGES_PER_TICK = 10;
/** Longer than a capped tick takes. A crashed owner frees it on expiry. */
const RECONCILIATION_LEASE_MS = 5 * 60_000;
/**
 * The cursor only passes transitions at least this old. An ObjectId is minted
 * before its insert commits, so a row with a lower `_id` can become visible
 * after a higher one (transactions run up to 60 s); scanning only settled rows
 * keeps the cursor from skipping it.
 */
const RECONCILIATION_SETTLE_MS = 2 * 60_000;

type OutboxSourceType = 'account_registration' | 'affiliate_conversion';

const CURSOR_FIELD = {
  account_registration: 'account_high_water_id',
  affiliate_conversion: 'conversion_high_water_id',
} as const satisfies Record<OutboxSourceType, ReconciliationHighWaterField>;

/** A transition row and, built only if it is needed, its outbox row. */
type TransitionCandidate = {
  _id: Types.ObjectId;
  source_event_id: string;
  outbox: () => Record<string, unknown>;
};

@Injectable()
export class QuestReconciliationService {
  private readonly logger = new Logger(QuestReconciliationService.name);
  private running = false;

  constructor(
    private readonly reconciliation: QuestReconciliationPort,
    @Inject(QuestOutboxPort)
    private readonly outbox: QuestOutboxPort,
    private readonly lifecycle: QuestConversionLifecycleService,
    private readonly transactions: QuestTaskTransactionService,
  ) {}

  /**
   * Every process with QUEST_TASK_V2_ENABLED runs this timer, so the work is
   * single-owned by a Mongo lease rather than by CRON_ENABLED (task-v2 jobs
   * never use the legacy cron gate; the cron-gate sweep spec enforces it). The
   * owner scans only transitions it has not seen, and the others skip the tick.
   */
  @Interval('quest-task-v2-reconciliation', 60_000)
  async scheduledReconcile(): Promise<void> {
    if (!this.transactions.enabled || this.running) return;
    this.running = true;
    try {
      await this.transactions.assertReady();
      const lease = await this.acquireCursorLease();
      if (!lease) return;
      try {
        if (await this.reconcileNewOutbox(lease)) {
          await this.resolveAuthoritativeQuarantine();
        }
      } finally {
        await this.releaseCursorLease(lease.owner_token);
      }
    } finally {
      this.running = false;
    }
  }

  /**
   * Operator repair (scripts/reconcile-quest-task-events.ts): scans every
   * transition from the start, ignoring the scheduled cursor, and stops after
   * `limit` repairs.
   */
  async reconcileMissingOutbox(limit = 100): Promise<number> {
    if (!this.transactions.enabled) return 0;
    await this.transactions.assertReady();
    const pageSize = Math.min(RECONCILIATION_PAGE_SIZE, Math.max(1, limit));
    let repaired = 0;
    for (const sourceType of Object.keys(CURSOR_FIELD) as OutboxSourceType[]) {
      let after: Types.ObjectId | undefined;
      while (repaired < limit) {
        const page = await this.transitionPage(sourceType, { after }, pageSize);
        if (page.length === 0) break;
        repaired += await this.repairOutboxPage(
          sourceType,
          page,
          limit - repaired,
        );
        after = page[page.length - 1]._id;
        if (page.length < pageSize) break;
      }
    }
    return repaired;
  }

  async resolveAuthoritativeQuarantine(limit = 25): Promise<number> {
    if (!this.transactions.enabled) return 0;
    await this.transactions.assertReady();
    const rows = await this.reconciliation.findVerifiedPendingQuarantine(limit);
    let resolved = 0;
    for (const row of rows) {
      const outcome = await this.lifecycle.ingest(row.authoritative_payload, {
        adapter: 'reconciliation',
        authoritative: true,
        occurred_at: row.authoritative_verified_at,
      });
      if (outcome.outcome === 'ignored_regression') {
        // #3107 — the verified partner state would move a final row back to
        // open, which statuses never do. Left pending, it would be replayed
        // every tick and hold one of the oldest-first slots for good.
        await this.reconciliation.dismissPendingQuarantine(row._id, new Date());
        continue;
      }
      if (outcome.outcome !== 'applied' && outcome.outcome !== 'duplicate') {
        continue;
      }
      // #3106: the verified state can make the order Confirmed. Lock it now, as
      // a hold release does, and before the row is marked resolved: a run that
      // stops in between replays the payload as `duplicate`, which locks it
      // then. Off while CASHBACK_LOCK_ENABLED is not `1`; never throws.
      await this.reconciliation.lockConfirmedCashback(
        row.authoritative_payload,
        'after_reconciliation',
        this.logger,
      );
      const marked = await this.reconciliation.resolvePendingQuarantine(
        row._id,
        new Date(),
        outcome.source_event_id,
      );
      if (marked) resolved += 1;
    }
    return resolved;
  }

  async requeueRetryable(limit = 500): Promise<number> {
    if (!this.transactions.enabled) return 0;
    await this.transactions.assertReady();
    const ids = await this.outbox.findRetryableIds(limit);
    if (ids.length === 0) return 0;
    return this.outbox.requeueRetryable(ids);
  }

  /**
   * Scans settled transitions after the stored cursor, repairs their missing
   * outbox rows and advances the cursor page by page. Returns false when the
   * lease was lost, so the caller stops.
   */
  private async reconcileNewOutbox(
    lease: ReconciliationCursor & { owner_token: string },
  ): Promise<boolean> {
    const before = Types.ObjectId.createFromTime(
      Math.floor((Date.now() - RECONCILIATION_SETTLE_MS) / 1000),
    );
    for (const sourceType of Object.keys(CURSOR_FIELD) as OutboxSourceType[]) {
      const field = CURSOR_FIELD[sourceType];
      let after = lease[field];
      for (let page = 0; page < RECONCILIATION_MAX_PAGES_PER_TICK; page += 1) {
        const rows = await this.transitionPage(
          sourceType,
          { after, before },
          RECONCILIATION_PAGE_SIZE,
        );
        if (rows.length === 0) break;
        await this.repairOutboxPage(sourceType, rows);
        after = rows[rows.length - 1]._id;
        const advanced = await this.reconciliation.advanceCursor(
          lease.owner_token,
          field,
          after,
        );
        if (!advanced) return false;
        if (rows.length < RECONCILIATION_PAGE_SIZE) break;
      }
    }
    return true;
  }

  private async transitionPage(
    sourceType: OutboxSourceType,
    range: { after?: Types.ObjectId; before?: Types.ObjectId },
    size: number,
  ): Promise<TransitionCandidate[]> {
    if (sourceType === 'account_registration') {
      const rows = await this.reconciliation.accountTransitionPage(range, size);
      return rows.map((transition) => ({
        _id: transition._id,
        source_event_id: transition.transition_id,
        outbox: () => {
          const referrerId = transition.referrer_id;
          return {
            source_type: sourceType,
            source_event_id: transition.transition_id,
            aggregate_id: String(transition.user_id),
            event_type: 'account_created',
            transition_version: transition.version,
            occurred_at: transition.occurred_at,
            payload: {
              user_id: String(transition.user_id),
              registration_source: transition.registration_source,
              referrer_id: referrerId ? String(referrerId) : null,
            },
          };
        },
      }));
    }

    const rows = await this.reconciliation.conversionTransitionPage(
      range,
      size,
    );
    return rows.map((transition) => ({
      _id: transition._id,
      source_event_id: transition.transition_id,
      outbox: () => ({
        source_type: sourceType,
        source_event_id: transition.transition_id,
        aggregate_id: canonicalConversionIdentity(transition),
        event_type: transition.event_type,
        transition_version: transition.transition_version,
        occurred_at: transition.occurred_at,
        // The adapter answers the row as `toObject()` gave it here before.
        payload: transition,
      }),
    }));
  }

  /**
   * Inserts the outbox row of every transition in the page that has none, up
   * to `limit` inserts. Existence is one indexed `$in` read per page.
   */
  private async repairOutboxPage(
    sourceType: OutboxSourceType,
    page: TransitionCandidate[],
    limit = Number.POSITIVE_INFINITY,
  ): Promise<number> {
    const present = new Set(
      await this.outbox.findExistingSourceEventIds(
        sourceType,
        page.map((row) => row.source_event_id),
      ),
    );
    let repaired = 0;
    for (const row of page) {
      if (repaired >= limit) break;
      if (present.has(row.source_event_id)) continue;
      const body = row.outbox();
      const inserted = await this.outbox.upsertIfAbsent({
        ...(body as QuestOutboxWrite),
        status: 'pending',
        attempts: 0,
        available_at: new Date(),
      });
      if (inserted.created) repaired += 1;
    }
    return repaired;
  }

  /** The cursor, now leased to this process, or null when another holds it. */
  private async acquireCursorLease(): Promise<
    (ReconciliationCursor & { owner_token: string }) | null
  > {
    const ownerToken = randomUUID();
    const now = new Date(Date.now());
    // `null` when another process holds the lease.
    const cursor = await this.reconciliation.acquireCursorLease(
      ownerToken,
      now,
      new Date(now.getTime() + RECONCILIATION_LEASE_MS),
    );
    return cursor?.owner_token === ownerToken
      ? { ...cursor, owner_token: ownerToken }
      : null;
  }

  private async releaseCursorLease(ownerToken: string): Promise<void> {
    await this.reconciliation.releaseCursorLease(
      ownerToken,
      new Date(Date.now()),
    );
  }
}
