import { Inject, Injectable, Optional } from '@nestjs/common';
import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import {
  pgDirectExecutorOf,
  pgRaw,
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
  type PgRawSql,
} from 'src/data-access/postgres/pg-sql';
import type { TransactionToken } from 'src/data-access/transaction.port';

import { TRACKED_PENDING_POLICY } from './quest-provisional-score.policy';
import {
  decodeQuestRow,
  parsePgDate,
  pgQuestSelectColumns,
  pgUtcBind,
  pgUtcSelect,
  requireObjectIdHex,
  toObjectId,
  type PgQuestRow,
} from './quest-provisional-score.postgres.helpers';
import {
  QuestProvisionalScoreQueuePort,
  type ActiveScoreState,
  type ActiveScoreStateQuery,
  type ClaimedScoreJob,
  type ConversionAddress,
  type EnqueueQuestQuery,
  type EnqueueQuestRow,
  type GapScanCheckpoint,
  type GapScanPageQuery,
  type HeldGapScanLease,
  type JobClaim,
  type OrderStatusRow,
  type PendingJob,
  type StoredConversion,
} from './quest-provisional-score.queue.port';

export interface PostgresQuestProvisionalScoreQueueAdapterOptions {
  readonly schema?: string;
}

type PgConversionQueueRow = {
  id: string;
  conversion_id: string | number;
  conversion_id_kind: string | null;
  conversion_id_raw: unknown;
  provider_conversion_id: string | null;
  provider_account: string | null;
  offer_id: string | number;
  offer_name: string;
  merchant_id: string | number;
  source: string | null;
  user_id: string | null;
  user_id_kind: string | null;
  user_id_raw: unknown;
  conversion_status: string;
  conversion_status_raw: unknown;
  datetime_conversion: unknown;
  currency: string;
  sale_amount: string;
  payout: string;
  lifecycle_transition_version: number | null;
  updated_at: unknown;
  created_at: unknown;
  stored_null_keys: string[] | null;
  stored_absent_keys: string[] | null;
  extra: Record<string, unknown> | null;
};

type PgJobRow = {
  id: string;
  job_key: string;
  quest_id: string | null;
  conversion_id: string | null;
  source_payload_hash: string | null;
  observed_at: unknown;
  source_authoritative: boolean | null;
  source_transition_version: number | null;
  status: string | null;
  attempts: number | null;
  lease_token: string | null;
  lease_expires_at: unknown;
  lease_expires_at_stored: boolean;
  available_at: unknown;
  available_at_stored: boolean;
  completed_at: unknown;
  last_error_code: string | null;
  created_at: unknown;
  updated_at: unknown;
  version: number | null;
};

type PgLeaseRow = {
  id: string;
  lease_key: string | null;
  owner_token: string | null;
  expires_at: unknown;
  expires_at_stored: boolean;
  last_completed_at: unknown;
  last_completed_at_stored: boolean;
  point_scan_completed_at: unknown;
  last_completed_id: string | null;
  reconciliation_cursor_id: string | null;
  reconciliation_high_water_id: string | null;
  last_reconciliation_at: unknown;
  backoff_until: unknown;
  backoff_attempts: number | null;
  last_error_code: string | null;
  fenced_writes: number | null;
  created_at: unknown;
  updated_at: unknown;
  version: number | null;
};

const CONVERSION_QUEUE_COLUMNS = pgSql`
  id,
  conversion_id,
  conversion_id_kind,
  conversion_id_raw,
  provider_conversion_id,
  provider_account,
  offer_id,
  offer_name,
  merchant_id,
  source,
  user_id,
  user_id_kind,
  user_id_raw,
  conversion_status,
  conversion_status_raw,
  ${pgUtcSelect('datetime_conversion', 'datetime_conversion')},
  currency,
  sale_amount,
  payout,
  lifecycle_transition_version,
  ${pgUtcSelect('updated_at', 'updated_at')},
  ${pgUtcSelect('created_at', 'created_at')},
  stored_null_keys,
  stored_absent_keys,
  extra
`;

export function decodeQueueConversionRow(
  row: PgConversionQueueRow,
): StoredConversion {
  const absent = new Set(row.stored_absent_keys ?? []);
  const nulls = new Set(row.stored_null_keys ?? []);
  const out: Record<string, unknown> = {
    _id: toObjectId(row.id),
  };

  if (!absent.has('conversion_id')) {
    if (row.conversion_id_kind === 'null' || nulls.has('conversion_id')) {
      out.conversion_id = null;
    } else if (
      row.conversion_id_kind === 'raw' &&
      row.conversion_id_raw !== undefined
    ) {
      out.conversion_id = row.conversion_id_raw;
    } else {
      out.conversion_id = Number(row.conversion_id);
    }
  }

  if (row.provider_conversion_id !== null) {
    out.provider_conversion_id = row.provider_conversion_id;
  } else if (nulls.has('provider_conversion_id')) {
    out.provider_conversion_id = null;
  }

  if (row.provider_account !== null) {
    out.provider_account = row.provider_account;
  } else if (nulls.has('provider_account')) {
    out.provider_account = null;
  }

  if (!absent.has('offer_id')) out.offer_id = Number(row.offer_id);
  if (!absent.has('offer_name')) out.offer_name = row.offer_name;
  if (!absent.has('merchant_id')) out.merchant_id = Number(row.merchant_id);

  if (row.source !== null) out.source = row.source;
  else if (nulls.has('source')) out.source = null;

  if (row.user_id !== null) {
    out.user_id =
      row.user_id_kind === 'string' ? row.user_id : toObjectId(row.user_id);
  } else if (row.user_id_kind === 'raw' && row.user_id_raw !== undefined) {
    out.user_id = row.user_id_raw;
  } else if (nulls.has('user_id')) {
    out.user_id = null;
  }

  if (!absent.has('conversion_status')) {
    out.conversion_status =
      row.conversion_status_raw !== null &&
      row.conversion_status_raw !== undefined
        ? row.conversion_status_raw
        : row.conversion_status;
  }

  if (!absent.has('datetime_conversion')) {
    const dt = parsePgDate(row.datetime_conversion);
    if (dt !== undefined) out.datetime_conversion = dt;
  }

  if (!absent.has('currency')) out.currency = row.currency;
  if (!absent.has('sale_amount')) out.sale_amount = Number(row.sale_amount);
  if (!absent.has('payout')) out.payout = Number(row.payout);
  if (
    row.lifecycle_transition_version !== null &&
    row.lifecycle_transition_version !== undefined
  ) {
    out.lifecycle_transition_version = Number(row.lifecycle_transition_version);
  }

  if (!absent.has('updatedAt')) {
    const updatedAt = parsePgDate(row.updated_at);
    if (updatedAt !== undefined) out.updatedAt = updatedAt;
    else if (nulls.has('updatedAt')) out.updatedAt = null;
  }
  if (!absent.has('createdAt')) {
    const createdAt = parsePgDate(row.created_at);
    if (createdAt !== undefined) out.createdAt = createdAt;
    else if (nulls.has('createdAt')) out.createdAt = null;
  }

  if (row.extra && typeof row.extra === 'object') {
    for (const [k, v] of Object.entries(row.extra)) {
      if (!k.startsWith('_pg_')) out[k] = v;
    }
  }
  return out;
}

export function decodeScoreJobRow(row: PgJobRow): ClaimedScoreJob {
  const out: Record<string, unknown> = {
    _id: toObjectId(row.id),
    job_key: row.job_key,
  };
  if (row.quest_id !== null) out.quest_id = toObjectId(row.quest_id);
  if (row.conversion_id !== null) {
    out.conversion_id = toObjectId(row.conversion_id);
  }
  if (row.source_payload_hash !== null) {
    out.source_payload_hash = row.source_payload_hash;
  }
  const observedAt = parsePgDate(row.observed_at);
  if (observedAt !== undefined) out.observed_at = observedAt;
  if (row.source_authoritative !== null) {
    out.source_authoritative = row.source_authoritative;
  }
  if (row.source_transition_version !== null) {
    out.source_transition_version = Number(row.source_transition_version);
  }
  if (row.status !== null) out.status = row.status;
  if (row.attempts !== null) out.attempts = Number(row.attempts);
  if (row.lease_token !== null) out.lease_token = row.lease_token;

  if (row.lease_expires_at_stored) {
    const d = parsePgDate(row.lease_expires_at);
    out.lease_expires_at = d !== undefined ? d : null;
  }
  if (row.available_at_stored) {
    const d = parsePgDate(row.available_at);
    out.available_at = d !== undefined ? d : null;
  }
  const completedAt = parsePgDate(row.completed_at);
  if (completedAt !== undefined) out.completed_at = completedAt;
  if (row.last_error_code !== null) out.last_error_code = row.last_error_code;
  const createdAt = parsePgDate(row.created_at);
  if (createdAt !== undefined) out.createdAt = createdAt;
  const updatedAt = parsePgDate(row.updated_at);
  if (updatedAt !== undefined) out.updatedAt = updatedAt;
  if (row.version !== null) out.__v = row.version;

  return out as unknown as ClaimedScoreJob;
}

export function decodeScoreLeaseRow(
  row: PgLeaseRow,
  options: { readonly hydrate: boolean },
): HeldGapScanLease {
  const out: Record<string, unknown> = {
    _id: toObjectId(row.id),
  };
  if (row.lease_key !== null) out.lease_key = row.lease_key;
  if (row.owner_token !== null) out.owner_token = row.owner_token;
  if (row.expires_at_stored) {
    const d = parsePgDate(row.expires_at);
    out.expires_at = d !== undefined ? d : null;
  }
  if (row.last_completed_at_stored) {
    const d = parsePgDate(row.last_completed_at);
    out.last_completed_at = d !== undefined ? d : null;
  }
  const pointScan = parsePgDate(row.point_scan_completed_at);
  if (pointScan !== undefined) out.point_scan_completed_at = pointScan;
  if (row.last_completed_id !== null) {
    out.last_completed_id = toObjectId(row.last_completed_id);
  }
  if (row.reconciliation_cursor_id !== null) {
    out.reconciliation_cursor_id = toObjectId(row.reconciliation_cursor_id);
  }
  if (row.reconciliation_high_water_id !== null) {
    out.reconciliation_high_water_id = toObjectId(
      row.reconciliation_high_water_id,
    );
  }
  const lastRecon = parsePgDate(row.last_reconciliation_at);
  if (lastRecon !== undefined) out.last_reconciliation_at = lastRecon;
  const backoffUntil = parsePgDate(row.backoff_until);
  if (backoffUntil !== undefined) out.backoff_until = backoffUntil;
  if (row.backoff_attempts !== null) {
    out.backoff_attempts = Number(row.backoff_attempts);
  } else if (options.hydrate) {
    out.backoff_attempts = 0;
  }
  if (row.last_error_code !== null) out.last_error_code = row.last_error_code;
  if (row.fenced_writes !== null) out.fenced_writes = Number(row.fenced_writes);
  const createdAt = parsePgDate(row.created_at);
  if (createdAt !== undefined) out.createdAt = createdAt;
  const updatedAt = parsePgDate(row.updated_at);
  if (updatedAt !== undefined) out.updatedAt = updatedAt;
  if (row.version !== null) out.__v = row.version;

  return out as HeldGapScanLease;
}

/**
 * Direct-`pg` PostgreSQL adapter for {@link QuestProvisionalScoreQueuePort}
 * backed by `quest_conversion_score_states`, `quest_provisional_score_jobs`,
 * `quest_provisional_score_leases` (`0018`, `0043`, `0056`), `quests` (`0030`),
 * and `conversions` (`0006`, `0055`).
 */
@Injectable()
export class PostgresQuestProvisionalScoreQueueAdapter extends QuestProvisionalScoreQueuePort {
  private readonly db: PgQueryExecutor;
  private readonly statesTable: PgRawSql;
  private readonly conversionsTable: PgRawSql;
  private readonly questsTable: PgRawSql;
  private readonly jobsTable: PgRawSql;
  private readonly leasesTable: PgRawSql;

  constructor(
    @Optional()
    @Inject(POSTGRES_POOL)
    pool: PgConnection | Pool,
    options: PostgresQuestProvisionalScoreQueueAdapterOptions = {},
  ) {
    super();
    this.db = toPgExecutor(pool);
    this.statesTable = pgTable('quest_conversion_score_states', options.schema);
    this.conversionsTable = pgTable('conversions', options.schema);
    this.questsTable = pgTable('quests', options.schema);
    this.jobsTable = pgTable('quest_provisional_score_jobs', options.schema);
    this.leasesTable = pgTable(
      'quest_provisional_score_leases',
      options.schema,
    );
  }

  async findActiveScoreStates(
    query: ActiveScoreStateQuery,
  ): Promise<ActiveScoreState[]> {
    if (query.userIds.length === 0) return [];
    const questHex = requireObjectIdHex(query.questId);
    const userHexes = query.userIds.map((id) => requireObjectIdHex(id));
    const rows = await this.db.query<{
      id: string;
      user_id: string;
      conversion_id: string | null;
    }>(pgSql`
      SELECT id, user_id, conversion_id
      FROM ${this.statesTable}
      WHERE quest_id = ${questHex}
        AND projection_version = ${query.projectionVersion}::int
        AND user_id = ANY(${userHexes}::text[])
        AND score_active IS TRUE
    `);
    return rows.map((row) => {
      const out: ActiveScoreState = {
        _id: toObjectId(row.id),
        user_id: toObjectId(row.user_id),
      };
      if (row.conversion_id !== null) {
        out.conversion_id = toObjectId(row.conversion_id);
      }
      return out;
    });
  }

  async findConversionStatuses(
    conversionIds: readonly unknown[],
  ): Promise<OrderStatusRow[]> {
    if (conversionIds.length === 0) return [];
    const hexIds = conversionIds.map((id) => requireObjectIdHex(id));
    const rows = await this.db.query<{
      id: string;
      conversion_status: string;
      conversion_status_raw: unknown;
      stored_absent_keys: string[] | null;
    }>(pgSql`
      SELECT id, conversion_status, conversion_status_raw, stored_absent_keys
      FROM ${this.conversionsTable}
      WHERE id = ANY(${hexIds}::text[])
    `);
    return rows.map((row) => {
      const out: OrderStatusRow = { _id: toObjectId(row.id) };
      if (!new Set(row.stored_absent_keys ?? []).has('conversion_status')) {
        out.conversion_status =
          row.conversion_status_raw !== null &&
          row.conversion_status_raw !== undefined
            ? String(row.conversion_status_raw)
            : row.conversion_status;
      }
      return out;
    });
  }

  async findPersistedConversion(
    address: ConversionAddress,
    legacyConversionId: number | null,
  ): Promise<StoredConversion | null> {
    const legacyClause =
      legacyConversionId !== null && Number.isSafeInteger(legacyConversionId)
        ? pgSql`OR (
            conversion_id = ${String(legacyConversionId)}::bigint
            AND (conversion_id_kind IS NULL OR conversion_id_kind = 'number')
            AND NOT ('conversion_id' = ANY(COALESCE(stored_absent_keys, '{}')))
            AND (
              source = 'involve'
              OR (
                source IS NULL
                AND NOT ('source' = ANY(COALESCE(stored_null_keys, '{}')))
              )
            )
          )`
        : pgSql``;

    const row = await this.db.queryOne<PgConversionQueueRow>(pgSql`
      SELECT ${CONVERSION_QUEUE_COLUMNS}
      FROM ${this.conversionsTable}
      WHERE (
        source = ${address.source}
        AND provider_account = ${address.provider_account}
        AND provider_conversion_id = ${address.provider_conversion_id}
      )
      ${legacyClause}
      ORDER BY seq ASC NULLS LAST, id ASC
      LIMIT 1
    `);
    return row ? decodeQueueConversionRow(row) : null;
  }

  async distinctScoredQuestIds(
    questIds: readonly string[],
    conversionId: string,
  ): Promise<unknown[]> {
    if (questIds.length === 0) return [];
    const questHexes = questIds.map((id) => requireObjectIdHex(id));
    const convHex = requireObjectIdHex(conversionId);
    const rows = await this.db.query<{ quest_id: string }>(pgSql`
      SELECT DISTINCT quest_id
      FROM ${this.statesTable}
      WHERE quest_id = ANY(${questHexes}::text[])
        AND conversion_id = ${convHex}
    `);
    return rows.map((row) => toObjectId(row.quest_id));
  }

  async findEnqueueQuests(
    query: EnqueueQuestQuery,
  ): Promise<EnqueueQuestRow[]> {
    if (query.questIds.length === 0) return [];
    const questHexes = query.questIds.map((id) => requireObjectIdHex(id));
    const scoredHexes = query.scoredQuestIds.map((id) =>
      requireObjectIdHex(id),
    );

    let scopeClause = pgSql`FALSE`;
    if (query.conversionAt && scoredHexes.length > 0) {
      scopeClause = pgSql`(
        (
          provisional_scoring_window_start_at <= ${pgUtcBind(query.conversionAt)}
          AND provisional_scoring_window_end_exclusive_at IS NOT NULL
          AND provisional_scoring_window_end_exclusive_at_is_null IS NOT TRUE
          AND provisional_scoring_window_end_exclusive_at > ${pgUtcBind(query.conversionAt)}
        )
        OR id = ANY(${scoredHexes}::text[])
      )`;
    } else if (query.conversionAt) {
      scopeClause = pgSql`(
        provisional_scoring_window_start_at <= ${pgUtcBind(query.conversionAt)}
        AND provisional_scoring_window_end_exclusive_at IS NOT NULL
        AND provisional_scoring_window_end_exclusive_at_is_null IS NOT TRUE
        AND provisional_scoring_window_end_exclusive_at > ${pgUtcBind(query.conversionAt)}
      )`;
    } else if (scoredHexes.length > 0) {
      scopeClause = pgSql`id = ANY(${scoredHexes}::text[])`;
    }

    const rows = await this.db.query<PgQuestRow>(pgSql`
      SELECT ${pgQuestSelectColumns()}
      FROM ${this.questsTable}
      WHERE id = ANY(${questHexes}::text[])
        AND provisional_scoring_policy = ${TRACKED_PENDING_POLICY}
        AND provisional_scoring_state IN ('shadow', 'live')
        AND provisional_scoring_arrival_grace_end_at > ${pgUtcBind(query.observedAt)}
        AND ${scopeClause}
    `);

    return rows.map((row) => {
      const decoded = decodeQuestRow(row);
      const out: EnqueueQuestRow = { _id: decoded._id };
      if (decoded.provisional_scoring !== undefined) {
        out.provisional_scoring = decoded.provisional_scoring;
      }
      return out;
    });
  }

  async upsertPendingJobs(jobs: readonly PendingJob[]): Promise<void> {
    if (jobs.length === 0) return;
    const nowIso = new Date().toISOString();
    for (const job of jobs) {
      const id = new Types.ObjectId().toHexString();
      const questHex = requireObjectIdHex(job.questId);
      const convHex = requireObjectIdHex(job.conversionId);
      await this.db.execute(pgSql`
        INSERT INTO ${this.jobsTable} (
          id,
          job_key,
          quest_id,
          conversion_id,
          source_payload_hash,
          observed_at,
          source_authoritative,
          source_transition_version,
          status,
          attempts,
          available_at,
          available_at_stored,
          lease_expires_at_stored,
          version,
          created_at,
          updated_at
        )
        VALUES (
          ${id},
          ${job.jobKey},
          ${questHex},
          ${convHex},
          ${job.sourcePayloadHash},
          ${pgUtcBind(job.observedAt)},
          ${job.sourceAuthoritative},
          ${job.sourceTransitionVersion ?? null}::integer,
          'pending',
          0,
          ${pgUtcBind(job.observedAt)},
          TRUE,
          FALSE,
          0,
          ${nowIso}::timestamptz,
          ${nowIso}::timestamptz
        )
        ON CONFLICT (job_key)
        DO UPDATE SET
          updated_at = EXCLUDED.updated_at
      `);
    }
  }

  async findHeldGapScanLease(
    leaseKey: string,
    ownerToken: string,
  ): Promise<HeldGapScanLease | null> {
    const row = await this.db.queryOne<PgLeaseRow>(pgSql`
      SELECT
        id,
        lease_key,
        owner_token,
        ${pgUtcSelect('expires_at', 'expires_at')},
        expires_at_stored,
        ${pgUtcSelect('last_completed_at', 'last_completed_at')},
        last_completed_at_stored,
        ${pgUtcSelect('point_scan_completed_at', 'point_scan_completed_at')},
        last_completed_id,
        reconciliation_cursor_id,
        reconciliation_high_water_id,
        ${pgUtcSelect('last_reconciliation_at', 'last_reconciliation_at')},
        ${pgUtcSelect('backoff_until', 'backoff_until')},
        backoff_attempts,
        last_error_code,
        fenced_writes,
        ${pgUtcSelect('created_at', 'created_at')},
        ${pgUtcSelect('updated_at', 'updated_at')},
        version
      FROM ${this.leasesTable}
      WHERE lease_key = ${leaseKey}
        AND owner_token = ${ownerToken}
      LIMIT 1
    `);
    return row ? decodeScoreLeaseRow(row, { hydrate: true }) : null;
  }

  async findGapScanConversions(
    query: GapScanPageQuery,
  ): Promise<StoredConversion[]> {
    const fromBind = pgUtcBind(query.from);
    const nowBind = pgUtcBind(query.now);
    const cursorClause = query.cursorId
      ? pgSql`(
          (updated_at > ${fromBind} AND updated_at <= ${nowBind})
          OR (updated_at = ${fromBind} AND id > ${requireObjectIdHex(query.cursorId)})
        )`
      : pgSql`(updated_at > ${fromBind} AND updated_at <= ${nowBind})`;
    const limit = Math.max(0, Math.trunc(query.limit));

    const rows = await this.db.query<PgConversionQueueRow>(pgSql`
      SELECT ${CONVERSION_QUEUE_COLUMNS}
      FROM ${this.conversionsTable}
      WHERE updated_at IS NOT NULL
        AND NOT ('updatedAt' = ANY(COALESCE(stored_absent_keys, '{}')))
        AND ${cursorClause}
      ORDER BY updated_at ASC, id COLLATE "C" ASC
      LIMIT ${limit}
    `);
    return rows.map(decodeQueueConversionRow);
  }

  async checkpointGapScan(checkpoint: GapScanCheckpoint): Promise<boolean> {
    const nowIso = new Date().toISOString();
    const nextCursorId =
      checkpoint.hasMore && checkpoint.highWaterId
        ? requireObjectIdHex(checkpoint.highWaterId)
        : null;
    const count = await this.db.execute(pgSql`
      UPDATE ${this.leasesTable}
      SET
        last_completed_at = ${pgUtcBind(checkpoint.highWaterAt)},
        last_completed_at_stored = TRUE,
        last_completed_id = ${nextCursorId},
        last_error_code = NULL,
        updated_at = ${nowIso}::timestamptz
      WHERE lease_key = ${checkpoint.leaseKey}
        AND owner_token = ${checkpoint.ownerToken}
    `);
    return count === 1;
  }

  async markGapScanFailed(
    leaseKey: string,
    ownerToken: string,
    errorCode: string,
  ): Promise<void> {
    const nowIso = new Date().toISOString();
    await this.db.execute(pgSql`
      UPDATE ${this.leasesTable}
      SET
        last_error_code = ${errorCode},
        updated_at = ${nowIso}::timestamptz
      WHERE lease_key = ${leaseKey}
        AND owner_token = ${ownerToken}
    `);
  }

  async claimNextJob(claim: JobClaim): Promise<ClaimedScoreJob | null> {
    const nowBind = pgUtcBind(claim.now);
    const expiresBind = pgUtcBind(claim.leaseExpiresAt);
    const updatedIso = new Date().toISOString();

    const row = await this.db.queryOne<PgJobRow>(pgSql`
      WITH candidate AS (
        SELECT id
        FROM ${this.jobsTable}
        WHERE (
          (
            status IN ('pending', 'retryable')
            AND (
              available_at_stored IS FALSE
              OR (available_at IS NOT NULL AND available_at <= ${nowBind})
            )
          )
          OR (
            status = 'leased'
            AND lease_expires_at_stored IS TRUE
            AND lease_expires_at IS NOT NULL
            AND lease_expires_at <= ${nowBind}
          )
        )
        ORDER BY created_at ASC NULLS FIRST, id COLLATE "C" ASC
        LIMIT 1
        FOR UPDATE SKIP LOCKED
      )
      UPDATE ${this.jobsTable} AS j
      SET
        status = 'leased',
        lease_token = ${claim.leaseToken},
        lease_expires_at = ${expiresBind},
        lease_expires_at_stored = TRUE,
        attempts = COALESCE(j.attempts, 0) + 1,
        last_error_code = NULL,
        updated_at = ${updatedIso}::timestamptz
      FROM candidate
      WHERE j.id = candidate.id
      RETURNING
        j.id,
        j.job_key,
        j.quest_id,
        j.conversion_id,
        j.source_payload_hash,
        to_char(j.observed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS observed_at,
        j.source_authoritative,
        j.source_transition_version,
        j.status,
        j.attempts,
        j.lease_token,
        to_char(j.lease_expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS lease_expires_at,
        j.lease_expires_at_stored,
        to_char(j.available_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS available_at,
        j.available_at_stored,
        to_char(j.completed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS completed_at,
        j.last_error_code,
        to_char(j.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at,
        to_char(j.updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS updated_at,
        j.version
    `);
    return row ? decodeScoreJobRow(row) : null;
  }

  async markJobSuperseded(
    jobId: unknown,
    leaseToken: string,
    completedAt: Date,
  ): Promise<void> {
    const idHex = requireObjectIdHex(jobId);
    const updatedIso = new Date().toISOString();
    await this.db.execute(pgSql`
      UPDATE ${this.jobsTable}
      SET
        status = 'superseded',
        completed_at = ${pgUtcBind(completedAt)},
        last_error_code = 'source_snapshot_superseded',
        lease_token = NULL,
        lease_expires_at = NULL,
        lease_expires_at_stored = FALSE,
        updated_at = ${updatedIso}::timestamptz
      WHERE id = ${idHex}
        AND status = 'leased'
        AND lease_token = ${leaseToken}
    `);
  }

  async findOwnedJob(
    jobId: unknown,
    leaseToken: string,
    tx: TransactionToken,
  ): Promise<boolean> {
    const exec = pgDirectExecutorOf(tx);
    const idHex = requireObjectIdHex(jobId);
    const row = await exec.queryOne<{ id: string }>(pgSql`
      SELECT id
      FROM ${this.jobsTable}
      WHERE id = ${idHex}
        AND status = 'leased'
        AND lease_token = ${leaseToken}
      LIMIT 1
    `);
    return row !== null;
  }

  async completeJobInTransaction(
    jobId: unknown,
    leaseToken: string,
    completedAt: Date,
    tx: TransactionToken,
  ): Promise<boolean> {
    const exec = pgDirectExecutorOf(tx);
    const idHex = requireObjectIdHex(jobId);
    const updatedIso = new Date().toISOString();
    const count = await exec.execute(pgSql`
      UPDATE ${this.jobsTable}
      SET
        status = 'completed',
        completed_at = ${pgUtcBind(completedAt)},
        lease_token = NULL,
        lease_expires_at = NULL,
        lease_expires_at_stored = FALSE,
        last_error_code = NULL,
        updated_at = ${updatedIso}::timestamptz
      WHERE id = ${idHex}
        AND status = 'leased'
        AND lease_token = ${leaseToken}
    `);
    return count === 1;
  }

  async quarantineJob(
    jobId: unknown,
    leaseToken: string,
    errorCode: string,
    completedAt: Date,
  ): Promise<void> {
    const idHex = requireObjectIdHex(jobId);
    const updatedIso = new Date().toISOString();
    await this.db.execute(pgSql`
      UPDATE ${this.jobsTable}
      SET
        status = 'quarantined',
        completed_at = ${pgUtcBind(completedAt)},
        last_error_code = ${errorCode},
        lease_token = NULL,
        lease_expires_at = NULL,
        lease_expires_at_stored = FALSE,
        updated_at = ${updatedIso}::timestamptz
      WHERE id = ${idHex}
        AND status = 'leased'
        AND lease_token = ${leaseToken}
    `);
  }

  async retryJob(
    jobId: unknown,
    leaseToken: string,
    retryAt: Date,
  ): Promise<void> {
    const idHex = requireObjectIdHex(jobId);
    const updatedIso = new Date().toISOString();
    await this.db.execute(pgSql`
      UPDATE ${this.jobsTable}
      SET
        status = 'retryable',
        available_at = ${pgUtcBind(retryAt)},
        available_at_stored = TRUE,
        last_error_code = 'internal_processing_error',
        lease_token = NULL,
        lease_expires_at = NULL,
        lease_expires_at_stored = FALSE,
        updated_at = ${updatedIso}::timestamptz
      WHERE id = ${idHex}
        AND status = 'leased'
        AND lease_token = ${leaseToken}
    `);
  }

  async completeJob(
    jobId: unknown,
    leaseToken: string,
    completedAt: Date,
    observationCode?: string,
  ): Promise<boolean> {
    const idHex = requireObjectIdHex(jobId);
    const updatedIso = new Date().toISOString();
    const errorCodeAssign = observationCode
      ? pgSql`last_error_code = ${observationCode},`
      : pgSql`last_error_code = NULL,`;
    const count = await this.db.execute(pgSql`
      UPDATE ${this.jobsTable}
      SET
        status = 'completed',
        completed_at = ${pgUtcBind(completedAt)},
        ${pgRaw('')}${errorCodeAssign}
        lease_token = NULL,
        lease_expires_at = NULL,
        lease_expires_at_stored = FALSE,
        updated_at = ${updatedIso}::timestamptz
      WHERE id = ${idHex}
        AND status = 'leased'
        AND lease_token = ${leaseToken}
    `);
    return count === 1;
  }
}
