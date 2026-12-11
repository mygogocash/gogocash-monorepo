import { Injectable, type Provider } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import type { Model, PipelineStage, QueryFilter, Types } from 'mongoose';
import type { Pool } from 'pg';

import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';

import {
  PosthogPersonDeletionPort,
  type PosthogPersonDeletionClaim,
  type PosthogPersonDeletionRearmCounts,
  type PosthogPersonDeletionRow,
  type PosthogPersonDeletionSummary,
  type PosthogPersonDeletionWrite,
} from './posthog-person-deletion.port';
import {
  PosthogPersonDeletion,
  type PosthogPersonDeletionDocument,
  type PosthogPersonDeletionVerification,
  type PosthogVendorReceipt,
} from './schemas/posthog-person-deletion.schema';

/**
 * `PosthogPersonDeletionPort` on MongoDB, the `posthog_person_deletions`
 * collection. Every method sends the query `PosthogPersonDeletionService` sent
 * itself before the move, argument for argument. None is awaited through
 * `.exec()`: a Mongoose query is awaited as it was.
 */
const DAY_MS = 24 * 60 * 60 * 1000;
/** The operating document's limit: a row older than this is a breach. */
const OVERDUE_DAYS = 14;
/** A slow count must not stall the daily report. */
const SUMMARY_MAX_TIME_MS = 20_000;

/**
 * The rows `rearmUnchecked` takes: no `verification` field at all. `$exists`
 * is true for a stored `null`, so a null is a verification and is left alone.
 */
const REARM_FAILED: QueryFilter<PosthogPersonDeletionDocument> = {
  status: 'failed',
  verification: { $exists: false },
};
const REARM_CLOSED: QueryFilter<PosthogPersonDeletionDocument> = {
  status: { $in: ['suppressed', 'completed'] },
  verification: { $exists: false },
};

/** The group stage's answer: one row, or none for an empty collection. */
type SummaryGroup = {
  waiting: number;
  oldest: Date | null;
  olderThan14: number;
  withErrors: number;
  asked: number;
  noDate: number;
  proven: number;
  noPerson: number;
  absent: number;
  unchecked: number;
  failed: number;
  other: number;
};

/**
 * The one aggregation behind `summarize`. Stage 1 keeps only what is counted
 * on: a fixed label for the status and for the way a row was closed, two
 * booleans (one read from `vendor_requests_sent`, which itself never leaves
 * this stage) and the request date. No id, hash, error text, token or UUID
 * survives it. Stage 2 sums. The cut date comes from the caller's `now`.
 */
export function summaryPipeline(now: Date): PipelineStage[] {
  const cutoff = new Date(now.getTime() - OVERDUE_DAYS * DAY_MS);
  const is = (field: string, label: string) => ({
    $cond: [{ $eq: [field, label] }, 1, 0],
  });
  const waiting = { $eq: ['$bucket', 'waiting'] };
  return [
    {
      $project: {
        _id: 0,
        bucket: {
          $switch: {
            branches: [
              {
                case: { $in: ['$status', ['pending', 'leased']] },
                then: 'waiting',
              },
              {
                case: { $in: ['$status', ['suppressed', 'completed']] },
                then: 'closed',
              },
              { case: { $eq: ['$status', 'failed'] }, then: 'failed' },
            ],
            default: 'other',
          },
        },
        closedAs: {
          $switch: {
            branches: [
              {
                case: { $eq: ['$verification', 'provider_completed'] },
                then: 'proven',
              },
              {
                case: { $eq: ['$verification', 'no_person_found'] },
                then: 'noPerson',
              },
              {
                case: {
                  $eq: ['$verification', 'person_absent_events_unverified'],
                },
                then: 'absent',
              },
            ],
            default: 'unchecked',
          },
        },
        // A request was sent when its answer was recorded (`vendor_job_id`) or
        // when the count written before every send is above 0
        // (`vendor_requests_sent`): the answer may never have been read.
        asked: {
          $or: [
            {
              $and: [
                { $eq: [{ $type: '$vendor_job_id' }, 'string'] },
                { $ne: ['$vendor_job_id', ''] },
              ],
            },
            {
              $and: [
                { $isNumber: '$vendor_requests_sent' },
                { $gt: ['$vendor_requests_sent', 0] },
              ],
            },
          ],
        },
        hasError: {
          $and: [{ $isNumber: '$error_count' }, { $gt: ['$error_count', 0] }],
        },
        requested: {
          $cond: [
            { $eq: [{ $type: '$requested_at' }, 'date'] },
            '$requested_at',
            null,
          ],
        },
      },
    },
    {
      $group: {
        _id: null,
        waiting: { $sum: is('$bucket', 'waiting') },
        oldest: {
          $min: { $cond: [waiting, '$requested', null] },
        },
        olderThan14: {
          $sum: {
            $cond: [
              {
                $and: [
                  waiting,
                  { $ne: ['$requested', null] },
                  { $lt: ['$requested', cutoff] },
                ],
              },
              1,
              0,
            ],
          },
        },
        withErrors: {
          $sum: { $cond: [{ $and: [waiting, '$hasError'] }, 1, 0] },
        },
        asked: { $sum: { $cond: [{ $and: [waiting, '$asked'] }, 1, 0] } },
        noDate: {
          $sum: {
            $cond: [{ $and: [waiting, { $eq: ['$requested', null] }] }, 1, 0],
          },
        },
        proven: {
          $sum: {
            $cond: [
              {
                $and: [
                  { $eq: ['$bucket', 'closed'] },
                  { $eq: ['$closedAs', 'proven'] },
                ],
              },
              1,
              0,
            ],
          },
        },
        noPerson: {
          $sum: {
            $cond: [
              {
                $and: [
                  { $eq: ['$bucket', 'closed'] },
                  { $eq: ['$closedAs', 'noPerson'] },
                ],
              },
              1,
              0,
            ],
          },
        },
        absent: {
          $sum: {
            $cond: [
              {
                $and: [
                  { $eq: ['$bucket', 'closed'] },
                  { $eq: ['$closedAs', 'absent'] },
                ],
              },
              1,
              0,
            ],
          },
        },
        unchecked: {
          $sum: {
            $cond: [
              {
                $and: [
                  { $eq: ['$bucket', 'closed'] },
                  { $eq: ['$closedAs', 'unchecked'] },
                ],
              },
              1,
              0,
            ],
          },
        },
        failed: { $sum: is('$bucket', 'failed') },
        other: { $sum: is('$bucket', 'other') },
      },
    },
  ];
}

@Injectable()
export class MongoPosthogPersonDeletionAdapter extends PosthogPersonDeletionPort {
  constructor(
    @InjectModel(PosthogPersonDeletion.name)
    private readonly model: Model<PosthogPersonDeletionDocument>,
  ) {
    super();
  }

  async enqueue(input: {
    readonly distinctId: string;
    readonly userIdHash?: string;
    readonly now: Date;
  }): Promise<PosthogPersonDeletionRow> {
    const row = await this.model.findOneAndUpdate(
      { distinct_id: input.distinctId },
      {
        $setOnInsert: {
          distinct_id: input.distinctId,
          user_id_hash: input.userIdHash,
          status: 'pending',
          attempts: 0,
          available_at: input.now,
          requested_at: input.now,
        },
      },
      { upsert: true, returnDocument: 'after' },
    );
    return plain(row);
  }

  async suppress(
    distinctId: string,
    now: Date,
    reason?: string,
  ): Promise<PosthogPersonDeletionRow> {
    const row = await this.model.findOneAndUpdate(
      { distinct_id: distinctId },
      {
        $set: {
          status: 'suppressed',
          completed_at: now,
          ...(reason ? { last_error: reason } : {}),
        },
        $setOnInsert: {
          distinct_id: distinctId,
          attempts: 0,
          available_at: now,
          requested_at: now,
        },
        $unset: { lease_token: 1, lease_expires_at: 1 },
      },
      { upsert: true, returnDocument: 'after' },
    );
    return plain(row);
  }

  async isSuppressed(distinctId: string): Promise<boolean> {
    const row = await this.model
      .findOne({
        distinct_id: distinctId,
        status: { $in: ['completed', 'suppressed'] },
      })
      .lean();
    return Boolean(row);
  }

  async isErased(distinctId: string): Promise<boolean> {
    const row = await this.model
      .findOne({ distinct_id: distinctId }, { distinct_id: 1, _id: 0 })
      .lean();
    return Boolean(row);
  }

  async listErasedDistinctIds(
    limit: number,
  ): Promise<{ ids: string[]; truncated: boolean }> {
    if (!Number.isInteger(limit) || limit < 1) {
      throw new Error(
        'listErasedDistinctIds requires a positive integer limit',
      );
    }
    // One more than asked: the extra row is how a hit limit is told apart from
    // a set that is exactly `limit` long. Sorted by `distinct_id` and projected
    // to it alone, so the unique index covers the read: no document is fetched.
    const rows = (await this.model
      .find({}, { distinct_id: 1, _id: 0 })
      .sort({ distinct_id: 1 })
      .limit(limit + 1)
      .lean()) as Array<{ distinct_id: string }>;
    return {
      ids: rows.slice(0, limit).map((r) => r.distinct_id),
      truncated: rows.length > limit,
    };
  }

  async countQueued(): Promise<number> {
    return this.model.countDocuments({
      status: { $in: ['pending', 'leased'] },
    });
  }

  async summarize(now: Date): Promise<PosthogPersonDeletionSummary> {
    const groups = (await this.model.aggregate(summaryPipeline(now), {
      maxTimeMS: SUMMARY_MAX_TIME_MS,
    })) as SummaryGroup[];
    // An empty collection groups to nothing: every count is zero.
    const g = groups[0];
    const n = (value: number | undefined) => (value ? value : 0);
    const waiting = n(g?.waiting);
    const asked = n(g?.asked);
    return {
      waiting: {
        count: waiting,
        oldestRequestedAt: g?.oldest instanceof Date ? g.oldest : null,
        olderThan14Days: n(g?.olderThan14),
        withErrors: n(g?.withErrors),
        asked,
        notAsked: waiting - asked,
        withoutRequestedAt: n(g?.noDate),
      },
      closed: {
        proven: n(g?.proven),
        noPersonFound: n(g?.noPerson),
        personAbsentEventsUnverified: n(g?.absent),
        unchecked: n(g?.unchecked),
      },
      failed: n(g?.failed),
      other: n(g?.other),
    };
  }

  async rearmUnchecked(now: Date): Promise<PosthogPersonDeletionRearmCounts> {
    const update = {
      $set: { status: 'pending', available_at: now, error_count: 0 },
      $unset: {
        lease_token: 1,
        lease_expires_at: 1,
        completed_at: 1,
        last_error: 1,
      },
    };
    // One write per kind, in this order: a row is in one kind only, and the
    // first write leaves nothing for the second filter to match twice.
    const failed = await this.model.updateMany(REARM_FAILED, update);
    const closed = await this.model.updateMany(REARM_CLOSED, update);
    return {
      failed: failed.modifiedCount ?? 0,
      closedUnchecked: closed.modifiedCount ?? 0,
    };
  }

  async countRearmable(): Promise<PosthogPersonDeletionRearmCounts> {
    const [failed, closedUnchecked] = await Promise.all([
      this.model.countDocuments(REARM_FAILED),
      this.model.countDocuments(REARM_CLOSED),
    ]);
    return { failed, closedUnchecked };
  }

  async claimNext(
    claim: PosthogPersonDeletionClaim,
  ): Promise<PosthogPersonDeletionRow | null> {
    const leased = await this.model.findOneAndUpdate(
      {
        $or: [
          { status: 'pending', available_at: { $lte: claim.now } },
          { status: 'leased', lease_expires_at: { $lte: claim.now } },
          // A row a crashed process left with no expiry stays recoverable.
          { status: 'leased', lease_expires_at: null },
        ],
      },
      {
        $set: {
          status: 'leased',
          lease_token: claim.leaseToken,
          lease_expires_at: claim.leaseExpiresAt,
        },
        $inc: { attempts: 1 },
      },
      { returnDocument: 'after', sort: { requested_at: 1 } },
    );
    if (!leased) return null;
    return plain(leased);
  }

  async recordAttempt(
    id: Types.ObjectId,
    leaseToken: string,
    attempt: {
      readonly personUuids: readonly string[];
      readonly personRequestedAt?: Date;
    },
  ): Promise<PosthogPersonDeletionWrite> {
    return this.writePersons(id, leaseToken, attempt, true);
  }

  async recordPersons(
    id: Types.ObjectId,
    leaseToken: string,
    persons: {
      readonly personUuids: readonly string[];
      readonly personRequestedAt?: Date;
    },
  ): Promise<PosthogPersonDeletionWrite> {
    return this.writePersons(id, leaseToken, persons, false);
  }

  /**
   * One update pipeline, so what the row already holds is read in the same
   * write: a time already stored is kept (`$ifNull`), the counter adds to
   * its own value, and an empty list leaves the stored list as it is.
   * `$literal` keeps the values from being read as expressions.
   */
  private async writePersons(
    id: Types.ObjectId,
    leaseToken: string,
    persons: {
      readonly personUuids: readonly string[];
      readonly personRequestedAt?: Date;
    },
    countRequest: boolean,
  ): Promise<PosthogPersonDeletionWrite> {
    const set: Record<string, unknown> = {};
    if (persons.personUuids.length > 0) {
      set.vendor_person_uuids = { $literal: [...persons.personUuids] };
    }
    if (persons.personRequestedAt) {
      set.vendor_person_requested_at = {
        $ifNull: [
          '$vendor_person_requested_at',
          { $literal: persons.personRequestedAt },
        ],
      };
    }
    if (countRequest) {
      set.vendor_requests_sent = {
        $add: [{ $ifNull: ['$vendor_requests_sent', 0] }, 1],
      };
    }
    if (Object.keys(set).length === 0) {
      // Nothing to write, but the token is still the guard.
      const row = await this.model.countDocuments({
        _id: id,
        lease_token: leaseToken,
      });
      return row === 1 ? 'applied' : 'lost';
    }
    const result = await this.model.updateOne(
      { _id: id, lease_token: leaseToken },
      [{ $set: set }],
      { updatePipeline: true },
    );
    return applied(result);
  }

  async recordRequest(
    id: Types.ObjectId,
    leaseToken: string,
    request: {
      readonly vendorJobId: string;
      readonly receipt: PosthogVendorReceipt;
    },
  ): Promise<PosthogPersonDeletionWrite> {
    const result = await this.model.updateOne(
      { _id: id, lease_token: leaseToken },
      {
        $set: {
          vendor_job_id: request.vendorJobId,
          vendor_receipt: request.receipt,
        },
        $inc: { vendor_answers_read: 1 },
      },
    );
    return applied(result);
  }

  async markPending(
    id: Types.ObjectId,
    leaseToken: string,
    availableAt: Date,
  ): Promise<PosthogPersonDeletionWrite> {
    const result = await this.model.updateOne(
      { _id: id, lease_token: leaseToken },
      {
        $set: {
          status: 'pending',
          available_at: availableAt,
          error_count: 0,
        },
        $unset: { lease_token: 1, lease_expires_at: 1, last_error: 1 },
      },
    );
    return applied(result);
  }

  async markRetry(
    id: Types.ObjectId,
    leaseToken: string,
    retry: { readonly availableAt: Date; readonly message: string },
  ): Promise<PosthogPersonDeletionWrite> {
    const result = await this.model.updateOne(
      { _id: id, lease_token: leaseToken },
      {
        $set: {
          status: 'pending',
          available_at: retry.availableAt,
          last_error: retry.message,
        },
        $inc: { error_count: 1 },
        $unset: { lease_token: 1, lease_expires_at: 1 },
      },
    );
    return applied(result);
  }

  async markDone(
    id: Types.ObjectId,
    leaseToken: string,
    done: {
      readonly at: Date;
      readonly verification: PosthogPersonDeletionVerification;
    },
  ): Promise<PosthogPersonDeletionWrite> {
    const result = await this.model.updateOne(
      { _id: id, lease_token: leaseToken },
      {
        $set: {
          status: 'suppressed',
          completed_at: done.at,
          // Only a provider_completed row is a proof.
          ...(done.verification === 'provider_completed'
            ? { verified_at: done.at }
            : {}),
          verification: done.verification,
          error_count: 0,
        },
        $unset: {
          lease_token: 1,
          lease_expires_at: 1,
          last_error: 1,
          vendor_person_uuids: 1,
        },
      },
    );
    return applied(result);
  }
}

/**
 * The upserts and the claim answer a hydrated document (the schema's casts
 * apply). Its plain form is the row the service saw.
 */
function plain(
  document: PosthogPersonDeletionDocument | null,
): PosthogPersonDeletionRow {
  return (document as PosthogPersonDeletionDocument).toObject({
    minimize: false,
  }) as unknown as PosthogPersonDeletionRow;
}

function applied(result: {
  matchedCount?: number;
}): PosthogPersonDeletionWrite {
  return result.matchedCount === 1 ? 'applied' : 'lost';
}

/** The person-deletion port, switching between MongoDB and Postgres on `DATA_STORE`. */
export const POSTHOG_PERSON_DELETION_PORT_PROVIDER: Provider = {
  provide: PosthogPersonDeletionPort,
  useFactory: (
    pool: Pool | null | undefined,
    model: Model<PosthogPersonDeletionDocument> | undefined,
  ): PosthogPersonDeletionPort => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pool) {
        throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      }
      const { PostgresPosthogPersonDeletionAdapter } =
        require('./posthog-person-deletion.postgres.adapter') as typeof import('./posthog-person-deletion.postgres.adapter');
      return new PostgresPosthogPersonDeletionAdapter(pool);
    }
    if (!model) {
      throw new Error(
        'PosthogPersonDeletion model is required when DATA_STORE is mongo',
      );
    }
    return new MongoPosthogPersonDeletionAdapter(model);
  },
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(PosthogPersonDeletion.name), optional: true },
  ],
};
