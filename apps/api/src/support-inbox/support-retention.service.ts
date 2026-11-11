import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import mongoose, { Model, Types } from 'mongoose';

import { trustMongoOperators } from '../common/mongo-query';

import {
  CampaignInboxCursor,
  type CampaignInboxCursorDocument,
} from '../notification-campaign/schemas/campaign-inbox-cursor.schema';
import {
  CampaignInboxItem,
  type CampaignInboxItemDocument,
} from '../notification-campaign/schemas/campaign-inbox-item.schema';
import { MissionOrder } from '../offer/schemas/missing-order.schema';

import {
  SupportMessage,
  type SupportMessageDocument,
} from './schemas/support-message.schema';
import {
  SupportThread,
  type SupportThreadDocument,
} from './schemas/support-thread.schema';

/**
 * Fail-closed gate for the support retention sweep (plan §12, §14, D-13).
 * Only the literal `1` opens it — unset, `0`, `true` or `' 1 '` keep it off.
 * The daily cron also needs the `CRON_ENABLED` owner. A dry run is always
 * allowed: it is how the owner gets the report that must come before the
 * flag is turned on (Gate 2; deletions cannot be undone).
 */
export function isSupportRetentionSweepEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return env.SUPPORT_RETENTION_SWEEP_ENABLED === '1';
}

/** A deleting sweep was asked for while the flag is off. */
export class SupportRetentionDisabledError extends Error {
  readonly code = 'SUPPORT_RETENTION_SWEEP_DISABLED';

  constructor() {
    super(
      'SUPPORT_RETENTION_SWEEP_ENABLED is not 1; only a dry run is allowed.',
    );
    this.name = 'SupportRetentionDisabledError';
  }
}

/** "GoGoCash updates" items and read cursors are kept 12 months (plan §14). */
const CAMPAIGN_INBOX_RETENTION_MS = 365 * 24 * 60 * 60 * 1000;
/** Deleting runs stop after this many threads; the next run continues. */
const DEFAULT_MAX_THREADS_PER_RUN = 1_000;
const DEFAULT_PAGE_SIZE = 200;
/**
 * Each run deletes at most this many "GoGoCash updates" items, and as many
 * read cursors, in pages of `DEFAULT_CAMPAIGN_PAGE_SIZE` ids; the next run
 * continues. A broadcast adds one item per member, so a first run after a
 * year of broadcasts must never be one unbounded delete on the primary.
 */
const DEFAULT_MAX_CAMPAIGN_ROWS_PER_RUN = 50_000;
const DEFAULT_CAMPAIGN_PAGE_SIZE = 1_000;
/**
 * A claim in these states is an open dispute: the member's threads are kept
 * past `retain_until` until it settles. `investigating` is the legacy name of
 * `under_review` still found on migrated rows.
 */
const OPEN_DISPUTE_STATUSES = ['pending', 'under_review', 'investigating'];

/** Counts only — never ids, members or text. */
export type SupportRetentionReport = {
  mode: 'dry_run' | 'apply';
  /** Threads past `retain_until` that this run looked at. */
  threads_due: number;
  /** Kept: the linked member has an open missing-order claim. */
  threads_paused_open_dispute: number;
  /** Deleted (dry run: would be deleted). */
  threads_deleted: number;
  /** Kept: new activity moved `retain_until` while the sweep ran. */
  threads_kept_new_activity: number;
  /** No `retain_until` yet (rows untouched since before S4): never swept. */
  threads_unscheduled: number;
  /** Deleted (dry run: would be deleted). */
  messages_deleted: number;
  campaign_inbox_items_deleted: number;
  campaign_inbox_cursors_deleted: number;
  /**
   * The run stopped at a per-run cap (threads, or "GoGoCash updates" items or
   * cursors); the next run continues.
   */
  truncated: boolean;
};

export type SupportRetentionSweepOptions = {
  dryRun: boolean;
  now?: Date;
  /** Thread deletions (or would-be deletions) per run. Default 1000. */
  maxThreads?: number;
  pageSize?: number;
  /**
   * "GoGoCash updates" item deletions per run, and cursor deletions per run.
   * Default 50000 each.
   */
  maxCampaignRows?: number;
  /** Ids per "GoGoCash updates" delete. Default 1000. */
  campaignPageSize?: number;
};

type IdRow = { _id: Types.ObjectId };

type DueThread = {
  _id: Types.ObjectId;
  gogocash_user_id?: Types.ObjectId | null;
  retain_until: Date;
};

/**
 * Support retention sweep (plan §14, D-13, T5). Built and shipped OFF.
 *
 * Support threads: a thread whose `retain_until` (last activity + 730 days,
 * maintained on every write since S4) has passed is deleted — its messages
 * up to `retain_until` first, then the thread. A thread is kept while its
 * linked member has an open missing-order claim. The thread delete is
 * conditional on `retain_until` not having moved, and every path that adds
 * a message to an existing thread moves `retain_until` first: the member
 * paths (in-app send, LINE and Messenger inbound) in their find-or-create
 * step, and staff replies, Messenger page echoes and the staff close line on
 * the thread by id, refusing the write when the thread is already gone
 * (auto-replies and the LINE ack only follow a member write that has just
 * moved it, so their thread is never due). So a write during the sweep
 * keeps both the thread and the new message (or, when the delete won first,
 * a member write creates a new thread and a staff write is refused, before
 * any provider call). Once the thread is gone, every message still
 * pointing at it is deleted too, as a backstop for rows whose `retain_until`
 * write failed; a run cut short between those two deletes can leave such a
 * row, which neither this sweep nor PDPA erasure then reaches (erasure does
 * delete a member's own in-app rows by key). Threads without `retain_until`
 * (untouched since before S4) are only counted.
 *
 * "GoGoCash updates": feed items 12 months after delivery, and read cursors
 * that have neither moved nor been written for 12 months, in pages of ids
 * with a per-run cap. A cursor older than every remaining item marks exactly
 * what no cursor marks (all unread), so removing it changes nothing a member
 * sees.
 *
 * S15 (images) must delete each thread's `support_attachments` objects from
 * storage before its messages.
 */
@Injectable()
export class SupportRetentionService {
  constructor(
    @InjectModel(SupportThread.name)
    private readonly threads: Model<SupportThreadDocument>,
    @InjectModel(SupportMessage.name)
    private readonly messages: Model<SupportMessageDocument>,
    @InjectModel(MissionOrder.name)
    private readonly missingOrders: Model<MissionOrder>,
    @InjectModel(CampaignInboxItem.name)
    private readonly campaignItems: Model<CampaignInboxItemDocument>,
    @InjectModel(CampaignInboxCursor.name)
    private readonly campaignCursors: Model<CampaignInboxCursorDocument>,
  ) {}

  async sweep(
    options: SupportRetentionSweepOptions,
  ): Promise<SupportRetentionReport> {
    if (!options.dryRun && !isSupportRetentionSweepEnabled()) {
      throw new SupportRetentionDisabledError();
    }
    const now = options.now ?? new Date();
    const report: SupportRetentionReport = {
      mode: options.dryRun ? 'dry_run' : 'apply',
      threads_due: 0,
      threads_paused_open_dispute: 0,
      threads_deleted: 0,
      threads_kept_new_activity: 0,
      threads_unscheduled: await this.threads.countDocuments({
        retain_until: null,
      }),
      messages_deleted: 0,
      campaign_inbox_items_deleted: 0,
      campaign_inbox_cursors_deleted: 0,
      truncated: false,
    };
    await this.sweepThreads(report, now, options);
    await this.sweepCampaignInbox(report, now, options);
    return report;
  }

  private async sweepThreads(
    report: SupportRetentionReport,
    now: Date,
    options: SupportRetentionSweepOptions,
  ): Promise<void> {
    const maxThreads = options.maxThreads ?? DEFAULT_MAX_THREADS_PER_RUN;
    const pageSize = options.pageSize ?? DEFAULT_PAGE_SIZE;
    let handled = 0;
    let after: DueThread | null = null;
    for (;;) {
      // Keyset paging on (retain_until, _id), so kept threads (open disputes)
      // at the front can never stall the run.
      const page = (await this.threads
        .find({
          retain_until: mongoose.trusted({ $lte: now }),
          ...(after
            ? {
                $or: [
                  {
                    retain_until: mongoose.trusted({ $gt: after.retain_until }),
                  },
                  {
                    retain_until: after.retain_until,
                    _id: mongoose.trusted({ $gt: after._id }),
                  },
                ],
              }
            : {}),
        })
        .sort({ retain_until: 1, _id: 1 })
        .limit(pageSize)
        .select({ _id: 1, gogocash_user_id: 1, retain_until: 1 })
        .lean()) as unknown as DueThread[];
      if (page.length === 0) return;
      const disputed = await this.membersWithOpenDisputes(page);
      for (const thread of page) {
        if (handled >= maxThreads) {
          report.truncated = true;
          return;
        }
        report.threads_due += 1;
        if (
          thread.gogocash_user_id &&
          disputed.has(String(thread.gogocash_user_id))
        ) {
          report.threads_paused_open_dispute += 1;
          continue;
        }
        handled += 1;
        await this.expireThread(report, thread, options.dryRun);
      }
      if (page.length < pageSize) return;
      after = page[page.length - 1];
    }
  }

  private async expireThread(
    report: SupportRetentionReport,
    thread: DueThread,
    dryRun: boolean,
  ): Promise<void> {
    if (dryRun) {
      // Nothing moves in a dry run, so the thread would go with every
      // message it has (see the last delete below).
      report.messages_deleted += await this.messages.countDocuments({
        thread_id: thread._id,
      });
      report.threads_deleted += 1;
      return;
    }
    const removedMessages = await this.messages.deleteMany({
      thread_id: thread._id,
      $or: [
        { createdAt: mongoose.trusted({ $lte: thread.retain_until }) },
        { createdAt: mongoose.trusted({ $exists: false }) },
      ],
    });
    report.messages_deleted += removedMessages.deletedCount ?? 0;
    const removedThread = await this.threads.deleteOne({
      _id: thread._id,
      retain_until: thread.retain_until,
    });
    if (!removedThread.deletedCount) {
      report.threads_kept_new_activity += 1;
      return;
    }
    report.threads_deleted += 1;
    // `retain_until` did not move, so no member write reached this thread;
    // anything written since the first delete (or newer than `retain_until`)
    // would otherwise point at nothing.
    const stragglers = await this.messages.deleteMany({
      thread_id: thread._id,
    });
    report.messages_deleted += stragglers.deletedCount ?? 0;
  }

  private async membersWithOpenDisputes(
    page: readonly DueThread[],
  ): Promise<Set<string>> {
    const members = [
      ...new Map(
        page
          .filter((thread) => thread.gogocash_user_id)
          .map((thread) => [
            String(thread.gogocash_user_id),
            thread.gogocash_user_id as Types.ObjectId,
          ]),
      ).values(),
    ];
    if (members.length === 0) return new Set();
    // A plain filter: `investigating` is not in the schema enum, but legacy
    // rows carry it.
    const filter: Record<string, unknown> = {
      user_id: mongoose.trusted({ $in: members }),
      status: mongoose.trusted({ $in: OPEN_DISPUTE_STATUSES }),
    };
    const open = (await this.missingOrders
      .find(filter)
      .select({ user_id: 1 })
      .lean()) as Array<{ user_id: Types.ObjectId }>;
    return new Set(open.map((row) => String(row.user_id)));
  }

  private async sweepCampaignInbox(
    report: SupportRetentionReport,
    now: Date,
    options: SupportRetentionSweepOptions,
  ): Promise<void> {
    const cutoff = new Date(now.getTime() - CAMPAIGN_INBOX_RETENTION_MS);
    const limits = {
      dryRun: options.dryRun,
      cap: options.maxCampaignRows ?? DEFAULT_MAX_CAMPAIGN_ROWS_PER_RUN,
      pageSize: options.campaignPageSize ?? DEFAULT_CAMPAIGN_PAGE_SIZE,
    };
    // `_id` is minted in the same upsert that stamps `created_at`, so its
    // embedded time bounds the scan with the default `_id` index; the
    // `created_at` clause keeps the rule exact.
    const items = await this.purgeInPages(
      this.campaignItems as unknown as Model<unknown>,
      { created_at: mongoose.trusted({ $lt: cutoff }) },
      {
        $lt: Types.ObjectId.createFromTime(Math.floor(cutoff.getTime() / 1000)),
      },
      limits,
    );
    // Paged on `_id` too: one pass over the collection per run, in order.
    const cursors = await this.purgeInPages(
      this.campaignCursors as unknown as Model<unknown>,
      {
        read_through_at: mongoose.trusted({ $lt: cutoff }),
        updatedAt: mongoose.trusted({ $lt: cutoff }),
      },
      {},
      limits,
    );
    report.campaign_inbox_items_deleted = items.deleted;
    report.campaign_inbox_cursors_deleted = cursors.deleted;
    if (items.capped || cursors.capped) report.truncated = true;
  }

  /**
   * Deletes rows matching `rule` (and the `_id` bound) in `_id` order, one
   * page of ids per statement, and stops at `cap`. Each delete repeats the
   * rule, so a row that changed after its page was read (a cursor the member
   * just moved) is kept. A dry run counts up to `cap + 1` (all of them when
   * `cap` is Infinity) and deletes nothing.
   */
  private async purgeInPages(
    model: Model<unknown>,
    rule: Record<string, unknown>,
    idBound: Record<string, unknown>,
    limits: { dryRun: boolean; cap: number; pageSize: number },
  ): Promise<{ deleted: number; capped: boolean }> {
    const filterAfter = (after: Types.ObjectId | null) => {
      const id = trustMongoOperators(
        after ? { ...idBound, $gt: after } : idBound,
      );
      return Object.keys(id).length > 0 ? { ...rule, _id: id } : { ...rule };
    };
    if (limits.dryRun) {
      // An uncapped dry run (the Gate 2 CLI) counts everything: `$limit`
      // must be a positive integer, so Infinity is never sent.
      const matching = await model.countDocuments(
        filterAfter(null),
        Number.isFinite(limits.cap) ? { limit: limits.cap + 1 } : undefined,
      );
      return {
        deleted: Math.min(matching, limits.cap),
        capped: matching > limits.cap,
      };
    }
    let deleted = 0;
    let after: Types.ObjectId | null = null;
    while (deleted < limits.cap) {
      const want = Math.min(limits.pageSize, limits.cap - deleted);
      const page = (await model
        .find(filterAfter(after))
        .sort({ _id: 1 })
        .limit(want)
        .select({ _id: 1 })
        .lean()) as unknown as IdRow[];
      if (page.length === 0) return { deleted, capped: false };
      const removed = await model.deleteMany({
        ...rule,
        _id: mongoose.trusted({ $in: page.map((row) => row._id) }),
      });
      deleted += removed.deletedCount ?? 0;
      after = page[page.length - 1]._id;
      if (page.length < want) return { deleted, capped: false };
    }
    const more = (await model
      .find(filterAfter(after))
      .sort({ _id: 1 })
      .limit(1)
      .select({ _id: 1 })
      .lean()) as unknown as IdRow[];
    return { deleted, capped: more.length > 0 };
  }
}

/** One log line of counts, e.g. for the cron and the CLI. */
export function formatSupportRetentionReport(
  report: SupportRetentionReport,
): string {
  return Object.entries(report)
    .map(([key, value]) => `${key}=${String(value)}`)
    .join(' ');
}
