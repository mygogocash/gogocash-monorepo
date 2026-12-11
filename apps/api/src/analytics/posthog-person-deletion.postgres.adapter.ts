import { randomBytes } from 'node:crypto';

import { Types } from 'mongoose';

import {
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
} from 'src/data-access/postgres/pg-sql';

import {
  PosthogPersonDeletionPort,
  type PosthogPersonDeletionClaim,
  type PosthogPersonDeletionRearmCounts,
  type PosthogPersonDeletionRow,
  type PosthogPersonDeletionSummary,
  type PosthogPersonDeletionWrite,
} from './posthog-person-deletion.port';
import type {
  PosthogPersonDeletionStatus,
  PosthogPersonDeletionVerification,
  PosthogVendorReceipt,
} from './schemas/posthog-person-deletion.schema';

const POSTHOG_DELETIONS_TABLE = pgTable('posthog_person_deletions');
const OBJECT_ID_HEX_REGEX = /^[0-9a-fA-F]{24}$/;
const DAY_MS = 24 * 60 * 60 * 1000;
const OVERDUE_DAYS = 14;

type DeletionDbRow = {
  id: string;
  distinct_id: string;
  user_id_hash: string | null;
  status: string;
  attempts: number;
  available_at: Date;
  lease_token: string | null;
  lease_expires_at: Date | null;
  completed_at: Date | null;
  last_error: string | null;
  vendor_job_id: string | null;
  vendor_person_uuids: string[] | null;
  vendor_person_requested_at: Date | null;
  vendor_requests_sent: number | null;
  vendor_answers_read: number | null;
  vendor_receipt: unknown;
  error_count: number;
  verified_at: Date | null;
  verification: string | null;
  requested_at: Date;
  created_at: Date | null;
  updated_at: Date | null;
};

type SummaryQueryRow = {
  waiting: number;
  oldest: Date | null;
  older_than_14: number;
  with_errors: number;
  asked: number;
  no_date: number;
  proven: number;
  no_person: number;
  absent: number;
  unchecked: number;
  failed: number;
  other: number;
};

function newHexId(): string {
  return randomBytes(12).toString('hex');
}

function normalizeObjectId(id: Types.ObjectId | string): string {
  const text = typeof id === 'string' ? id : id.toHexString();
  if (!OBJECT_ID_HEX_REGEX.test(text)) {
    throw new Error('id must be a 24-character hex id.');
  }
  return text.toLowerCase();
}

function mapDeletionRow(raw: DeletionDbRow): PosthogPersonDeletionRow {
  const mapped: PosthogPersonDeletionRow = {
    _id: new Types.ObjectId(raw.id),
    distinct_id: raw.distinct_id,
    status: raw.status as PosthogPersonDeletionStatus,
    attempts: raw.attempts,
    available_at: new Date(raw.available_at),
    error_count: raw.error_count,
    requested_at: new Date(raw.requested_at),
  };
  if (raw.user_id_hash !== null) mapped.user_id_hash = raw.user_id_hash;
  if (raw.lease_token !== null) mapped.lease_token = raw.lease_token;
  if (raw.lease_expires_at !== null) {
    mapped.lease_expires_at = new Date(raw.lease_expires_at);
  }
  if (raw.completed_at !== null) {
    mapped.completed_at = new Date(raw.completed_at);
  }
  if (raw.last_error !== null) mapped.last_error = raw.last_error;
  if (raw.vendor_job_id !== null) mapped.vendor_job_id = raw.vendor_job_id;
  if (raw.vendor_person_uuids !== null) {
    mapped.vendor_person_uuids = [...raw.vendor_person_uuids];
  }
  if (raw.vendor_person_requested_at !== null) {
    mapped.vendor_person_requested_at = new Date(
      raw.vendor_person_requested_at,
    );
  }
  if (raw.vendor_requests_sent !== null) {
    mapped.vendor_requests_sent = raw.vendor_requests_sent;
  }
  if (raw.vendor_answers_read !== null) {
    mapped.vendor_answers_read = raw.vendor_answers_read;
  }
  if (raw.vendor_receipt !== null) {
    mapped.vendor_receipt = raw.vendor_receipt as PosthogVendorReceipt;
  }
  if (raw.verified_at !== null) {
    mapped.verified_at = new Date(raw.verified_at);
  }
  if (raw.verification !== null) {
    mapped.verification = raw.verification as PosthogPersonDeletionVerification;
  }
  if (raw.created_at !== null) mapped.createdAt = new Date(raw.created_at);
  if (raw.updated_at !== null) mapped.updatedAt = new Date(raw.updated_at);
  return mapped;
}

/**
 * `PosthogPersonDeletionPort` on PostgreSQL (`posthog_person_deletions`,
 * migration 0051).
 */
export class PostgresPosthogPersonDeletionAdapter extends PosthogPersonDeletionPort {
  private readonly pg: PgQueryExecutor;

  constructor(pool: PgConnection) {
    super();
    this.pg = toPgExecutor(pool);
  }

  async enqueue(input: {
    readonly distinctId: string;
    readonly userIdHash?: string;
    readonly now: Date;
  }): Promise<PosthogPersonDeletionRow> {
    const id = newHexId();
    const inserted = await this.pg.queryOne<DeletionDbRow>(
      pgSql`
        INSERT INTO ${POSTHOG_DELETIONS_TABLE} (
          id,
          distinct_id,
          user_id_hash,
          status,
          attempts,
          error_count,
          available_at,
          requested_at,
          created_at,
          updated_at
        ) VALUES (
          ${id},
          ${input.distinctId},
          ${input.userIdHash ?? null},
          'pending',
          0,
          0,
          ${input.now},
          ${input.now},
          ${input.now},
          ${input.now}
        )
        ON CONFLICT (distinct_id) DO NOTHING
        RETURNING *
      `,
    );
    if (inserted) {
      return mapDeletionRow(inserted);
    }

    const existing = await this.pg.queryOne<DeletionDbRow>(
      pgSql`
        SELECT *
        FROM ${POSTHOG_DELETIONS_TABLE}
        WHERE distinct_id = ${input.distinctId}
      `,
    );
    if (!existing) {
      throw new Error('posthog person deletion enqueue answered no row');
    }
    return mapDeletionRow(existing);
  }

  async suppress(
    distinctId: string,
    now: Date,
    reason?: string,
  ): Promise<PosthogPersonDeletionRow> {
    const id = newHexId();
    const hasReason = Boolean(reason);
    const updated = await this.pg.queryOne<DeletionDbRow>(
      pgSql`
        INSERT INTO ${POSTHOG_DELETIONS_TABLE} (
          id,
          distinct_id,
          status,
          attempts,
          error_count,
          available_at,
          completed_at,
          last_error,
          requested_at,
          created_at,
          updated_at
        ) VALUES (
          ${id},
          ${distinctId},
          'suppressed',
          0,
          0,
          ${now},
          ${now},
          ${reason ? reason : null},
          ${now},
          ${now},
          ${now}
        )
        ON CONFLICT (distinct_id) DO UPDATE
          SET status = 'suppressed',
              completed_at = EXCLUDED.completed_at,
              lease_token = NULL,
              lease_expires_at = NULL,
              last_error = CASE
                WHEN ${hasReason} THEN EXCLUDED.last_error
                ELSE ${POSTHOG_DELETIONS_TABLE}.last_error
              END,
              updated_at = EXCLUDED.updated_at
        RETURNING *
      `,
    );
    if (!updated) {
      throw new Error('posthog person deletion suppress answered no row');
    }
    return mapDeletionRow(updated);
  }

  async isSuppressed(distinctId: string): Promise<boolean> {
    const row = await this.pg.queryOne<{ found: number }>(
      pgSql`
        SELECT 1 AS found
        FROM ${POSTHOG_DELETIONS_TABLE}
        WHERE distinct_id = ${distinctId}
          AND status IN ('completed', 'suppressed')
        LIMIT 1
      `,
    );
    return row !== null;
  }

  async isErased(distinctId: string): Promise<boolean> {
    const row = await this.pg.queryOne<{ found: number }>(
      pgSql`
        SELECT 1 AS found
        FROM ${POSTHOG_DELETIONS_TABLE}
        WHERE distinct_id = ${distinctId}
        LIMIT 1
      `,
    );
    return row !== null;
  }

  async listErasedDistinctIds(
    limit: number,
  ): Promise<{ ids: string[]; truncated: boolean }> {
    if (!Number.isInteger(limit) || limit < 1) {
      throw new Error(
        'listErasedDistinctIds requires a positive integer limit',
      );
    }
    const rows = await this.pg.query<{ distinct_id: string }>(
      pgSql`
        SELECT distinct_id
        FROM ${POSTHOG_DELETIONS_TABLE}
        ORDER BY distinct_id COLLATE "C" ASC
        LIMIT ${limit + 1}
      `,
    );
    return {
      ids: rows.slice(0, limit).map((row) => row.distinct_id),
      truncated: rows.length > limit,
    };
  }

  async countQueued(): Promise<number> {
    const row = await this.pg.queryOne<{ count: number }>(
      pgSql`
        SELECT COUNT(*)::int AS count
        FROM ${POSTHOG_DELETIONS_TABLE}
        WHERE status IN ('pending', 'leased')
      `,
    );
    return row?.count ?? 0;
  }

  async summarize(now: Date): Promise<PosthogPersonDeletionSummary> {
    const cutoff = new Date(now.getTime() - OVERDUE_DAYS * DAY_MS);
    const row = await this.pg.queryOne<SummaryQueryRow>(
      pgSql`
        SELECT
          COUNT(*) FILTER (WHERE status IN ('pending', 'leased'))::int AS waiting,
          MIN(requested_at) FILTER (
            WHERE status IN ('pending', 'leased') AND requested_at IS NOT NULL
          ) AS oldest,
          COUNT(*) FILTER (
            WHERE status IN ('pending', 'leased')
              AND requested_at IS NOT NULL
              AND requested_at < ${cutoff}
          )::int AS older_than_14,
          COUNT(*) FILTER (
            WHERE status IN ('pending', 'leased') AND error_count > 0
          )::int AS with_errors,
          COUNT(*) FILTER (
            WHERE status IN ('pending', 'leased')
              AND (
                (vendor_job_id IS NOT NULL AND vendor_job_id <> '')
                OR (vendor_requests_sent IS NOT NULL AND vendor_requests_sent > 0)
              )
          )::int AS asked,
          COUNT(*) FILTER (
            WHERE status IN ('pending', 'leased') AND requested_at IS NULL
          )::int AS no_date,
          COUNT(*) FILTER (
            WHERE status IN ('suppressed', 'completed')
              AND verification = 'provider_completed'
          )::int AS proven,
          COUNT(*) FILTER (
            WHERE status IN ('suppressed', 'completed')
              AND verification = 'no_person_found'
          )::int AS no_person,
          COUNT(*) FILTER (
            WHERE status IN ('suppressed', 'completed')
              AND verification = 'person_absent_events_unverified'
          )::int AS absent,
          COUNT(*) FILTER (
            WHERE status IN ('suppressed', 'completed')
              AND COALESCE(verification, '') NOT IN (
                'provider_completed',
                'no_person_found',
                'person_absent_events_unverified'
              )
          )::int AS unchecked,
          COUNT(*) FILTER (WHERE status = 'failed')::int AS failed,
          COUNT(*) FILTER (
            WHERE status NOT IN ('pending', 'leased', 'suppressed', 'completed', 'failed')
          )::int AS other
        FROM ${POSTHOG_DELETIONS_TABLE}
      `,
    );

    const waiting = row?.waiting ?? 0;
    const asked = row?.asked ?? 0;
    return {
      waiting: {
        count: waiting,
        oldestRequestedAt:
          row?.oldest instanceof Date ? new Date(row.oldest) : null,
        olderThan14Days: row?.older_than_14 ?? 0,
        withErrors: row?.with_errors ?? 0,
        asked,
        notAsked: waiting - asked,
        withoutRequestedAt: row?.no_date ?? 0,
      },
      closed: {
        proven: row?.proven ?? 0,
        noPersonFound: row?.no_person ?? 0,
        personAbsentEventsUnverified: row?.absent ?? 0,
        unchecked: row?.unchecked ?? 0,
      },
      failed: row?.failed ?? 0,
      other: row?.other ?? 0,
    };
  }

  async claimNext(
    claim: PosthogPersonDeletionClaim,
  ): Promise<PosthogPersonDeletionRow | null> {
    const leased = await this.pg.queryOne<DeletionDbRow>(
      pgSql`
        WITH next_row AS (
          SELECT id
          FROM ${POSTHOG_DELETIONS_TABLE}
          WHERE (status = 'pending' AND available_at <= ${claim.now})
             OR (
               status = 'leased'
               AND (lease_expires_at IS NULL OR lease_expires_at <= ${claim.now})
             )
          ORDER BY requested_at ASC, id ASC
          LIMIT 1
          FOR UPDATE SKIP LOCKED
        )
        UPDATE ${POSTHOG_DELETIONS_TABLE} AS target
        SET status = 'leased',
            lease_token = ${claim.leaseToken},
            lease_expires_at = ${claim.leaseExpiresAt},
            attempts = target.attempts + 1,
            updated_at = ${claim.now}
        FROM next_row
        WHERE target.id = next_row.id
        RETURNING target.*
      `,
    );
    return leased ? mapDeletionRow(leased) : null;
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

  private async writePersons(
    id: Types.ObjectId,
    leaseToken: string,
    persons: {
      readonly personUuids: readonly string[];
      readonly personRequestedAt?: Date;
    },
    countRequest: boolean,
  ): Promise<PosthogPersonDeletionWrite> {
    const hexId = normalizeObjectId(id);
    const hasUuids = persons.personUuids.length > 0;
    const hasRequestedAt = persons.personRequestedAt !== undefined;

    if (!hasUuids && !hasRequestedAt && !countRequest) {
      const matched = await this.pg.queryOne<{ found: number }>(
        pgSql`
          SELECT 1 AS found
          FROM ${POSTHOG_DELETIONS_TABLE}
          WHERE id = ${hexId}
            AND lease_token = ${leaseToken}
          LIMIT 1
        `,
      );
      return matched ? 'applied' : 'lost';
    }

    const uuids = hasUuids ? [...persons.personUuids] : null;
    const requestedAt = persons.personRequestedAt ?? null;
    const now = new Date();
    const count = await this.pg.execute(
      pgSql`
        UPDATE ${POSTHOG_DELETIONS_TABLE}
        SET vendor_person_uuids = CASE
              WHEN ${hasUuids} THEN ${uuids}::text[]
              ELSE vendor_person_uuids
            END,
            vendor_person_requested_at = CASE
              WHEN ${hasRequestedAt} THEN COALESCE(vendor_person_requested_at, ${requestedAt})
              ELSE vendor_person_requested_at
            END,
            vendor_requests_sent = CASE
              WHEN ${countRequest} THEN COALESCE(vendor_requests_sent, 0) + 1
              ELSE vendor_requests_sent
            END,
            updated_at = ${now}
        WHERE id = ${hexId}
          AND lease_token = ${leaseToken}
      `,
    );
    return count === 1 ? 'applied' : 'lost';
  }

  async recordRequest(
    id: Types.ObjectId,
    leaseToken: string,
    request: {
      readonly vendorJobId: string;
      readonly receipt: PosthogVendorReceipt;
    },
  ): Promise<PosthogPersonDeletionWrite> {
    const hexId = normalizeObjectId(id);
    const now = new Date();
    const count = await this.pg.execute(
      pgSql`
        UPDATE ${POSTHOG_DELETIONS_TABLE}
        SET vendor_job_id = ${request.vendorJobId},
            vendor_receipt = ${JSON.stringify(request.receipt)}::jsonb,
            vendor_answers_read = COALESCE(vendor_answers_read, 0) + 1,
            updated_at = ${now}
        WHERE id = ${hexId}
          AND lease_token = ${leaseToken}
      `,
    );
    return count === 1 ? 'applied' : 'lost';
  }

  async markPending(
    id: Types.ObjectId,
    leaseToken: string,
    availableAt: Date,
  ): Promise<PosthogPersonDeletionWrite> {
    const hexId = normalizeObjectId(id);
    const now = new Date();
    const count = await this.pg.execute(
      pgSql`
        UPDATE ${POSTHOG_DELETIONS_TABLE}
        SET status = 'pending',
            available_at = ${availableAt},
            error_count = 0,
            lease_token = NULL,
            lease_expires_at = NULL,
            last_error = NULL,
            updated_at = ${now}
        WHERE id = ${hexId}
          AND lease_token = ${leaseToken}
      `,
    );
    return count === 1 ? 'applied' : 'lost';
  }

  async markRetry(
    id: Types.ObjectId,
    leaseToken: string,
    retry: { readonly availableAt: Date; readonly message: string },
  ): Promise<PosthogPersonDeletionWrite> {
    const hexId = normalizeObjectId(id);
    const now = new Date();
    const count = await this.pg.execute(
      pgSql`
        UPDATE ${POSTHOG_DELETIONS_TABLE}
        SET status = 'pending',
            available_at = ${retry.availableAt},
            last_error = ${retry.message},
            error_count = error_count + 1,
            lease_token = NULL,
            lease_expires_at = NULL,
            updated_at = ${now}
        WHERE id = ${hexId}
          AND lease_token = ${leaseToken}
      `,
    );
    return count === 1 ? 'applied' : 'lost';
  }

  async markDone(
    id: Types.ObjectId,
    leaseToken: string,
    done: {
      readonly at: Date;
      readonly verification: PosthogPersonDeletionVerification;
    },
  ): Promise<PosthogPersonDeletionWrite> {
    const hexId = normalizeObjectId(id);
    const count = await this.pg.execute(
      pgSql`
        UPDATE ${POSTHOG_DELETIONS_TABLE}
        SET status = 'suppressed',
            completed_at = ${done.at},
            verified_at = CASE
              WHEN ${done.verification === 'provider_completed'} THEN ${done.at}
              ELSE verified_at
            END,
            verification = ${done.verification},
            error_count = 0,
            lease_token = NULL,
            lease_expires_at = NULL,
            last_error = NULL,
            vendor_person_uuids = NULL,
            updated_at = ${done.at}
        WHERE id = ${hexId}
          AND lease_token = ${leaseToken}
      `,
    );
    return count === 1 ? 'applied' : 'lost';
  }

  async rearmUnchecked(now: Date): Promise<PosthogPersonDeletionRearmCounts> {
    const failed = await this.pg.execute(
      pgSql`
        UPDATE ${POSTHOG_DELETIONS_TABLE}
        SET status = 'pending',
            available_at = ${now},
            error_count = 0,
            lease_token = NULL,
            lease_expires_at = NULL,
            completed_at = NULL,
            last_error = NULL,
            updated_at = ${now}
        WHERE status = 'failed'
          AND verification IS NULL
      `,
    );
    const closedUnchecked = await this.pg.execute(
      pgSql`
        UPDATE ${POSTHOG_DELETIONS_TABLE}
        SET status = 'pending',
            available_at = ${now},
            error_count = 0,
            lease_token = NULL,
            lease_expires_at = NULL,
            completed_at = NULL,
            last_error = NULL,
            updated_at = ${now}
        WHERE status IN ('suppressed', 'completed')
          AND verification IS NULL
      `,
    );
    return { failed, closedUnchecked };
  }

  async countRearmable(): Promise<PosthogPersonDeletionRearmCounts> {
    const row = await this.pg.queryOne<{
      failed: number;
      closed_unchecked: number;
    }>(
      pgSql`
        SELECT
          COUNT(*) FILTER (WHERE status = 'failed' AND verification IS NULL)::int AS failed,
          COUNT(*) FILTER (
            WHERE status IN ('suppressed', 'completed') AND verification IS NULL
          )::int AS closed_unchecked
        FROM ${POSTHOG_DELETIONS_TABLE}
      `,
    );
    return {
      failed: row?.failed ?? 0,
      closedUnchecked: row?.closed_unchecked ?? 0,
    };
  }
}
