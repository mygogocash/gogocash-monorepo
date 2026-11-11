import { randomUUID } from 'node:crypto';

import { Injectable, Logger } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { Interval } from '@nestjs/schedule';
import mongoose, { Connection, Model, Types } from 'mongoose';
import { Point } from 'src/point/schemas/point.schema';
import { lockConfirmedCashbackAndLog } from 'src/withdraw/cashback-lock';
import {
  Conversion,
  ConversionDocument,
} from 'src/withdraw/schemas/conversion.schema';
import { FeeRate } from 'src/withdraw/schemas/feeRate.schema';

import { QuestConversionLifecycleService } from './conversion-lifecycle.service';
import { canonicalConversionIdentity } from './conversion-provider-identity';
import { QuestTaskTransactionService } from './quest-task-transaction.service';
import {
  QuestAccountTransition,
  QuestAccountTransitionDocument,
} from './schemas/quest-account-transition.schema';
import {
  QuestConversionQuarantine,
  QuestConversionQuarantineDocument,
} from './schemas/quest-conversion-quarantine.schema';
import {
  QuestConversionTransition,
  QuestConversionTransitionDocument,
} from './schemas/quest-conversion-transition.schema';
import {
  QuestOutbox,
  QuestOutboxDocument,
} from './schemas/quest-outbox.schema';

/**
 * One document holds the scheduled scan's lease and where it got to. Transition
 * rows are append-only and every field is immutable, so a row scanned once
 * never needs scanning again: the tick resumes after the stored `_id`.
 */
const RECONCILIATION_CURSOR_COLLECTION = 'quest_reconciliation_cursors';
const OUTBOX_RECONCILIATION_CURSOR_ID =
  'quest-task-v2:outbox-reconciliation:v1';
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

type ReconciliationCursor = {
  _id: string;
  owner_token?: string;
  lease_expires_at?: Date;
  account_high_water_id?: Types.ObjectId;
  conversion_high_water_id?: Types.ObjectId;
};

const CURSOR_FIELD = {
  account_registration: 'account_high_water_id',
  affiliate_conversion: 'conversion_high_water_id',
} as const satisfies Record<OutboxSourceType, keyof ReconciliationCursor>;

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
    @InjectConnection() private readonly connection: Connection,
    @InjectModel(QuestAccountTransition.name)
    private readonly accountTransitionModel: Model<QuestAccountTransitionDocument>,
    @InjectModel(QuestConversionTransition.name)
    private readonly conversionTransitionModel: Model<QuestConversionTransitionDocument>,
    @InjectModel(QuestConversionQuarantine.name)
    private readonly quarantineModel: Model<QuestConversionQuarantineDocument>,
    @InjectModel(QuestOutbox.name)
    private readonly outboxModel: Model<QuestOutboxDocument>,
    @InjectModel(Point.name) private readonly pointModel: Model<Point>,
    private readonly lifecycle: QuestConversionLifecycleService,
    private readonly transactions: QuestTaskTransactionService,
    // #3106: the cashback lock after a verified resolution reads and writes the
    // order, and reads the live global Max cap for an order whose cap is Off.
    @InjectModel(Conversion.name)
    private readonly conversionModel: Model<ConversionDocument>,
    @InjectModel(FeeRate.name)
    private readonly feeRateModel: Model<FeeRate>,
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
    const rows = await this.quarantineModel
      .find({
        status: 'pending',
        authoritative_payload: mongoose.trusted({ $type: 'object' }),
        authoritative_verified_at: mongoose.trusted({ $type: 'date' }),
      })
      .sort({ createdAt: 1 })
      .limit(limit);
    let resolved = 0;
    for (const row of rows) {
      const outcome = await this.lifecycle.ingest(row.authoritative_payload!, {
        adapter: 'reconciliation',
        authoritative: true,
        occurred_at: row.authoritative_verified_at,
      });
      if (outcome.outcome === 'ignored_regression') {
        // #3107 — the verified partner state would move a final row back to
        // open, which statuses never do. Left pending, it would be replayed
        // every tick and hold one of the oldest-first slots for good.
        await this.quarantineModel.updateOne(
          { _id: row._id, status: 'pending' },
          { $set: { status: 'dismissed', resolved_at: new Date() } },
        );
        continue;
      }
      if (outcome.outcome !== 'applied' && outcome.outcome !== 'duplicate') {
        continue;
      }
      // #3106: the verified state can make the order Confirmed. Lock it now, as
      // a hold release does, and before the row is marked resolved: a run that
      // stops in between replays the payload as `duplicate`, which locks it
      // then. Off while CASHBACK_LOCK_ENABLED is not `1`; never throws.
      await lockConfirmedCashbackAndLog(
        {
          conversionModel: this.conversionModel as never,
          feeRateModel: this.feeRateModel as never,
        },
        row.authoritative_payload!,
        'after_reconciliation',
        this.logger,
      );
      const update = await this.quarantineModel.updateOne(
        { _id: row._id, status: 'pending' },
        {
          $set: {
            status: 'resolved',
            resolved_at: new Date(),
            ...(outcome.source_event_id
              ? { resolution_transition_id: outcome.source_event_id }
              : {}),
          },
        },
      );
      if (update.matchedCount === 1) resolved += 1;
    }
    return resolved;
  }

  async requeueRetryable(limit = 500): Promise<number> {
    if (!this.transactions.enabled) return 0;
    await this.transactions.assertReady();
    const rows = await this.outboxModel
      .find({ status: 'retryable' })
      .sort({ available_at: 1, createdAt: 1 })
      .limit(limit)
      .select('_id');
    if (rows.length === 0) return 0;
    const result = await this.outboxModel.updateMany(
      {
        _id: mongoose.trusted({ $in: rows.map((row) => row._id) }),
        status: 'retryable',
      },
      { $set: { available_at: new Date() } },
    );
    return result.modifiedCount;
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
        const advanced = await this.cursorCollection().updateOne(
          {
            _id: OUTBOX_RECONCILIATION_CURSOR_ID,
            owner_token: lease.owner_token,
          },
          { $set: { [field]: after } },
        );
        if (advanced.matchedCount !== 1) return false;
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
    const idRange = mongoose.trusted({
      ...(range.after ? { $gt: range.after } : {}),
      ...(range.before ? { $lt: range.before } : {}),
    });
    const idFilter = Object.keys(idRange).length > 0 ? { _id: idRange } : {};

    if (sourceType === 'account_registration') {
      const rows = await this.accountTransitionModel
        .find(idFilter)
        .sort({ _id: 1 })
        .limit(size);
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

    const rows = await this.conversionTransitionModel
      .find({ quarantined: mongoose.trusted({ $ne: true }), ...idFilter })
      .sort({ _id: 1 })
      .limit(size);
    return rows.map((transition) => ({
      _id: transition._id,
      source_event_id: transition.transition_id,
      outbox: () => {
        const payload = transition.toObject();
        return {
          source_type: sourceType,
          source_event_id: transition.transition_id,
          aggregate_id: canonicalConversionIdentity(
            payload as unknown as Record<string, unknown>,
          ),
          event_type: transition.event_type,
          transition_version: transition.transition_version,
          occurred_at: transition.occurred_at,
          payload,
        };
      },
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
      (
        await this.outboxModel
          .find({
            source_type: sourceType,
            source_event_id: mongoose.trusted({
              $in: page.map((row) => row.source_event_id),
            }),
          })
          .select({ source_event_id: 1, _id: 0 })
          .lean()
      ).map((row) => row.source_event_id),
    );
    let repaired = 0;
    for (const row of page) {
      if (repaired >= limit) break;
      if (present.has(row.source_event_id)) continue;
      const inserted = await this.outboxModel.updateOne(
        { source_type: sourceType, source_event_id: row.source_event_id },
        {
          $setOnInsert: {
            ...row.outbox(),
            status: 'pending',
            attempts: 0,
            available_at: new Date(),
          },
        },
        { upsert: true },
      );
      repaired += inserted.upsertedCount;
    }
    return repaired;
  }

  private cursorCollection() {
    return this.connection.db!.collection<ReconciliationCursor>(
      RECONCILIATION_CURSOR_COLLECTION,
    );
  }

  /** The cursor, now leased to this process, or null when another holds it. */
  private async acquireCursorLease(): Promise<
    (ReconciliationCursor & { owner_token: string }) | null
  > {
    const ownerToken = randomUUID();
    const now = new Date(Date.now());
    let cursor: ReconciliationCursor | null;
    try {
      cursor = await this.cursorCollection().findOneAndUpdate(
        {
          _id: OUTBOX_RECONCILIATION_CURSOR_ID,
          $or: [
            { lease_expires_at: mongoose.trusted({ $lte: now }) },
            { lease_expires_at: mongoose.trusted({ $exists: false }) },
          ],
        },
        {
          $set: {
            owner_token: ownerToken,
            lease_expires_at: new Date(now.getTime() + RECONCILIATION_LEASE_MS),
          },
        },
        { upsert: true, returnDocument: 'after' },
      );
    } catch (error) {
      // A held lease fails the filter, so the upsert collides on `_id`.
      if ((error as { code?: number })?.code === 11000) return null;
      throw error;
    }
    return cursor?.owner_token === ownerToken
      ? { ...cursor, owner_token: ownerToken }
      : null;
  }

  private async releaseCursorLease(ownerToken: string): Promise<void> {
    await this.cursorCollection().updateOne(
      { _id: OUTBOX_RECONCILIATION_CURSOR_ID, owner_token: ownerToken },
      {
        $set: { lease_expires_at: new Date(Date.now()) },
        $unset: { owner_token: 1 },
      },
    );
  }
}
