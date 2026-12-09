import type { Types } from 'mongoose';
import type { Pool } from 'pg';

import {
  pgJoin,
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
  type PgRawSql,
  type PgSqlFragment,
} from 'src/data-access/postgres/pg-sql';
import {
  lockConfirmedCashbackAndLog,
  type CashbackLockStage,
} from 'src/withdraw/cashback-lock';
import { storedRowFilter } from 'src/withdraw/purchase-terms-snapshot';

import {
  QuestReconciliationPort,
  type AccountTransitionRow,
  type CashbackLockLogger,
  type ConversionTransitionRow,
  type ReconciliationCursor,
  type ReconciliationHighWaterField,
  type TransitionIdRange,
  type VerifiedQuarantineRow,
} from './quest-reconciliation.port';
import {
  parseUtcDate,
  toObjectId,
  toObjectIdHex,
  utcDateBind,
  utcIsoSelect,
} from './quest-task-engine.postgres.helpers';

const CURSOR_ID = 'quest-task-v2:outbox-reconciliation:v1';

type RawQuarantineRow = {
  id: string;
  ambiguity_key: string;
  source: string;
  provider_account: string;
  provider_conversion_id: string;
  reason: string;
  observed_high_water_version: number;
  payload: Record<string, unknown>;
  authoritative_payload: Record<string, unknown>;
  authoritative_verified_at: string;
  authoritative_source: string | null;
  status: string;
  resolved_at: string | null;
  resolution_transition_id: string | null;
  created_at: string | null;
  updated_at: string | null;
};

type RawAccountTransitionRow = {
  id: string;
  transition_id: string;
  user_id: string;
  version: number;
  registration_source: string;
  referrer_id: string | null;
  occurred_at: string;
  payload_hash: string;
  created_at: string | null;
  updated_at: string | null;
};

type RawConversionTransitionRow = {
  id: string;
  transition_id: string;
  source: string;
  provider_account: string;
  provider_conversion_id: string;
  conversion_id: string | null;
  transition_version: number;
  from_status: string | null;
  to_status: string;
  event_type: string;
  occurred_at: string;
  ordering_key: string;
  payload_hash: string;
  previous: Record<string, unknown> | null;
  current: Record<string, unknown>;
  quarantined: boolean;
  quarantine_reason: string | null;
  created_at: string | null;
  updated_at: string | null;
};

type RawCursorRow = {
  id: string;
  owner_token: string | null;
  lease_expires_at: string | null;
  account_high_water_id: string | null;
  conversion_high_water_id: string | null;
};

type RawConversionLockRow = {
  id: string;
  conversion_status: string | null;
  source: string | null;
  offer_name: string | null;
  quest_synthetic_reward: boolean | null;
  datetime_conversion: string | null;
  partner_status: string | null;
  partner_paid_at: string | null;
  partner_approved_at: string | null;
  partner_reversal_open_at: string | null;
  ingest_fx_pending: boolean | null;
  payout: string | null;
  terms_fee_percent: string | null;
  terms_max_cap: string | null;
  locked_cashback: string | null;
  stored_absent_keys: string[] | null;
};

type RawFeeRateRow = {
  system: string | null;
  max_cap: string | null;
};

function idRangeWhere(range: TransitionIdRange): PgSqlFragment[] {
  const clauses: PgSqlFragment[] = [];
  if (range.after) {
    clauses.push(pgSql`id > ${toObjectIdHex(range.after)} COLLATE "C"`);
  }
  if (range.before) {
    clauses.push(pgSql`id < ${toObjectIdHex(range.before)} COLLATE "C"`);
  }
  return clauses;
}

function cursorFromRaw(raw: RawCursorRow): ReconciliationCursor {
  const out: ReconciliationCursor = { _id: raw.id };
  if (raw.owner_token !== null) out.owner_token = raw.owner_token;
  const leaseExpiresAt = parseUtcDate(raw.lease_expires_at);
  if (leaseExpiresAt !== undefined) out.lease_expires_at = leaseExpiresAt;
  if (raw.account_high_water_id !== null) {
    out.account_high_water_id = toObjectId(raw.account_high_water_id);
  }
  if (raw.conversion_high_water_id !== null) {
    out.conversion_high_water_id = toObjectId(raw.conversion_high_water_id);
  }
  return out;
}

/**
 * Direct-`pg` implementation of {@link QuestReconciliationPort} backed by
 * `quest_conversion_quarantine`, `quest_account_transitions`,
 * `quest_conversion_transitions` (`0048`), `quest_reconciliation_cursors`
 * (`0054`), `conversions` (`0006`/`0055`), and `fee_rates` (`0034`).
 */
export class PostgresQuestReconciliationAdapter extends QuestReconciliationPort {
  private readonly db: PgQueryExecutor;
  private readonly quarantineTable: PgRawSql;
  private readonly accountTransitionsTable: PgRawSql;
  private readonly conversionTransitionsTable: PgRawSql;
  private readonly cursorsTable: PgRawSql;
  private readonly conversionsTable: PgRawSql;
  private readonly feeRatesTable: PgRawSql;

  constructor(connection: PgConnection | Pool, schema?: string) {
    super();
    this.db = toPgExecutor(connection);
    this.quarantineTable = pgTable('quest_conversion_quarantine', schema);
    this.accountTransitionsTable = pgTable('quest_account_transitions', schema);
    this.conversionTransitionsTable = pgTable(
      'quest_conversion_transitions',
      schema,
    );
    this.cursorsTable = pgTable('quest_reconciliation_cursors', schema);
    this.conversionsTable = pgTable('conversions', schema);
    this.feeRatesTable = pgTable('fee_rates', schema);
  }

  async findVerifiedPendingQuarantine(
    limit: number,
  ): Promise<VerifiedQuarantineRow[]> {
    const safeLimit = Math.max(0, Math.floor(limit));
    const rows = await this.db.query<RawQuarantineRow>(pgSql`
      SELECT
        id,
        ambiguity_key,
        source,
        provider_account,
        provider_conversion_id,
        reason,
        observed_high_water_version,
        payload,
        authoritative_payload,
        ${utcIsoSelect('authoritative_verified_at', 'authoritative_verified_at')},
        authoritative_source,
        status,
        ${utcIsoSelect('resolved_at', 'resolved_at')},
        resolution_transition_id,
        ${utcIsoSelect('created_at', 'created_at')},
        ${utcIsoSelect('updated_at', 'updated_at')}
      FROM ${this.quarantineTable}
      WHERE status = 'pending'
        AND jsonb_typeof(authoritative_payload) = 'object'
        AND authoritative_verified_at IS NOT NULL
      ORDER BY created_at ASC NULLS FIRST, id COLLATE "C" ASC
      LIMIT ${safeLimit}
    `);

    return rows.map((raw) => {
      const row: VerifiedQuarantineRow = {
        _id: toObjectId(raw.id),
        ambiguity_key: raw.ambiguity_key,
        source: raw.source,
        provider_account: raw.provider_account,
        provider_conversion_id: raw.provider_conversion_id,
        reason: raw.reason,
        observed_high_water_version: Number(raw.observed_high_water_version),
        payload: raw.payload,
        authoritative_payload: raw.authoritative_payload,
        authoritative_verified_at: parseUtcDate(raw.authoritative_verified_at)!,
        status: raw.status,
      };
      if (raw.authoritative_source !== null) {
        row.authoritative_source = raw.authoritative_source;
      }
      const resolvedAt = parseUtcDate(raw.resolved_at);
      if (resolvedAt !== undefined) row.resolved_at = resolvedAt;
      if (raw.resolution_transition_id !== null) {
        row.resolution_transition_id = raw.resolution_transition_id;
      }
      const createdAt = parseUtcDate(raw.created_at);
      if (createdAt !== undefined) row.createdAt = createdAt;
      const updatedAt = parseUtcDate(raw.updated_at);
      if (updatedAt !== undefined) row.updatedAt = updatedAt;
      return row;
    });
  }

  async dismissPendingQuarantine(
    id: Types.ObjectId,
    resolvedAt: Date,
  ): Promise<void> {
    const idHex = toObjectIdHex(id);
    await this.db.execute(pgSql`
      UPDATE ${this.quarantineTable}
      SET status = 'dismissed',
          resolved_at = ${utcDateBind(resolvedAt)},
          updated_at = ${utcDateBind(new Date())}
      WHERE id = ${idHex}
        AND status = 'pending'
    `);
  }

  async resolvePendingQuarantine(
    id: Types.ObjectId,
    resolvedAt: Date,
    resolutionTransitionId: string | undefined,
  ): Promise<boolean> {
    const idHex = toObjectIdHex(id);
    const sets: PgSqlFragment[] = [
      pgSql`status = 'resolved'`,
      pgSql`resolved_at = ${utcDateBind(resolvedAt)}`,
      pgSql`updated_at = ${utcDateBind(new Date())}`,
    ];
    if (resolutionTransitionId !== undefined) {
      sets.push(pgSql`resolution_transition_id = ${resolutionTransitionId}`);
    }
    const row = await this.db.queryOne<{ id: string }>(pgSql`
      UPDATE ${this.quarantineTable}
      SET ${pgJoin(sets, ', ')}
      WHERE id = ${idHex}
        AND status = 'pending'
      RETURNING id
    `);
    return Boolean(row);
  }

  async accountTransitionPage(
    range: TransitionIdRange,
    size: number,
  ): Promise<AccountTransitionRow[]> {
    const safeSize = Math.max(0, Math.floor(size));
    const clauses = idRangeWhere(range);
    const whereSql =
      clauses.length > 0 ? pgJoin(clauses, ' AND ') : pgSql`TRUE`;

    const rows = await this.db.query<RawAccountTransitionRow>(pgSql`
      SELECT
        id,
        transition_id,
        user_id,
        version,
        registration_source,
        referrer_id,
        ${utcIsoSelect('occurred_at', 'occurred_at')},
        payload_hash,
        ${utcIsoSelect('created_at', 'created_at')},
        ${utcIsoSelect('updated_at', 'updated_at')}
      FROM ${this.accountTransitionsTable}
      WHERE ${whereSql}
      ORDER BY id COLLATE "C" ASC
      LIMIT ${safeSize}
    `);

    return rows.map((raw) => {
      const row: AccountTransitionRow = {
        _id: toObjectId(raw.id),
        transition_id: raw.transition_id,
        user_id: toObjectId(raw.user_id),
        version: Number(raw.version),
        registration_source: raw.registration_source,
        occurred_at: parseUtcDate(raw.occurred_at)!,
        payload_hash: raw.payload_hash,
      };
      if (raw.referrer_id !== null) {
        row.referrer_id = toObjectId(raw.referrer_id);
      }
      const createdAt = parseUtcDate(raw.created_at);
      if (createdAt !== undefined) row.createdAt = createdAt;
      const updatedAt = parseUtcDate(raw.updated_at);
      if (updatedAt !== undefined) row.updatedAt = updatedAt;
      return row;
    });
  }

  async conversionTransitionPage(
    range: TransitionIdRange,
    size: number,
  ): Promise<ConversionTransitionRow[]> {
    const safeSize = Math.max(0, Math.floor(size));
    const clauses = [
      pgSql`quarantined IS DISTINCT FROM true`,
      ...idRangeWhere(range),
    ];

    const rows = await this.db.query<RawConversionTransitionRow>(pgSql`
      SELECT
        id,
        transition_id,
        source,
        provider_account,
        provider_conversion_id,
        conversion_id,
        transition_version,
        from_status,
        to_status,
        event_type,
        ${utcIsoSelect('occurred_at', 'occurred_at')},
        ordering_key,
        payload_hash,
        previous,
        "current",
        quarantined,
        quarantine_reason,
        ${utcIsoSelect('created_at', 'created_at')},
        ${utcIsoSelect('updated_at', 'updated_at')}
      FROM ${this.conversionTransitionsTable}
      WHERE ${pgJoin(clauses, ' AND ')}
      ORDER BY id COLLATE "C" ASC
      LIMIT ${safeSize}
    `);

    return rows.map((raw) => {
      const row: ConversionTransitionRow = {
        _id: toObjectId(raw.id),
        transition_id: raw.transition_id,
        source: raw.source,
        provider_account: raw.provider_account,
        provider_conversion_id: raw.provider_conversion_id,
        transition_version: Number(raw.transition_version),
        to_status: raw.to_status,
        event_type: raw.event_type,
        occurred_at: parseUtcDate(raw.occurred_at)!,
        ordering_key: raw.ordering_key,
        payload_hash: raw.payload_hash,
        current: raw.current,
        quarantined: raw.quarantined,
      };
      if (raw.conversion_id !== null) {
        row.conversion_id = toObjectId(raw.conversion_id);
      }
      if (raw.from_status !== null) row.from_status = raw.from_status;
      if (raw.previous !== null) row.previous = raw.previous;
      if (raw.quarantine_reason !== null) {
        row.quarantine_reason = raw.quarantine_reason;
      }
      const createdAt = parseUtcDate(raw.created_at);
      if (createdAt !== undefined) row.createdAt = createdAt;
      const updatedAt = parseUtcDate(raw.updated_at);
      if (updatedAt !== undefined) row.updatedAt = updatedAt;
      return row;
    });
  }

  async acquireCursorLease(
    ownerToken: string,
    now: Date,
    leaseExpiresAt: Date,
  ): Promise<ReconciliationCursor | null> {
    const row = await this.db.queryOne<RawCursorRow>(pgSql`
      INSERT INTO ${this.cursorsTable} (
        id, owner_token, lease_expires_at, updated_at, extra
      ) VALUES (
        ${CURSOR_ID},
        ${ownerToken},
        ${utcDateBind(leaseExpiresAt)},
        ${utcDateBind(new Date())},
        NULL
      )
      ON CONFLICT (id) DO UPDATE
        SET owner_token = EXCLUDED.owner_token,
            lease_expires_at = EXCLUDED.lease_expires_at,
            updated_at = EXCLUDED.updated_at,
            extra = CASE
              WHEN ${this.cursorsTable}.extra IS NULL THEN NULL
              ELSE NULLIF(${this.cursorsTable}.extra - '__null_lease', '{}'::jsonb)
            END
        WHERE (
          ${this.cursorsTable}.lease_expires_at <= ${utcDateBind(now)}
          OR (
            ${this.cursorsTable}.lease_expires_at IS NULL
            AND COALESCE((${this.cursorsTable}.extra->>'__null_lease')::boolean, false) = false
          )
        )
      RETURNING
        id,
        owner_token,
        ${utcIsoSelect('lease_expires_at', 'lease_expires_at')},
        account_high_water_id,
        conversion_high_water_id
    `);
    return row ? cursorFromRaw(row) : null;
  }

  async advanceCursor(
    ownerToken: string,
    field: ReconciliationHighWaterField,
    highWater: Types.ObjectId,
  ): Promise<boolean> {
    if (
      field !== 'account_high_water_id' &&
      field !== 'conversion_high_water_id'
    ) {
      throw new TypeError(`Invalid cursor high-water field: ${String(field)}`);
    }
    const hwHex = toObjectIdHex(highWater);
    const updated = await this.db.queryOne<{ id: string }>(pgSql`
      UPDATE ${this.cursorsTable}
      SET ${pgSql`${field === 'account_high_water_id' ? pgSql`account_high_water_id` : pgSql`conversion_high_water_id`} = ${hwHex}`},
          updated_at = ${utcDateBind(new Date())}
      WHERE id = ${CURSOR_ID}
        AND owner_token = ${ownerToken}
      RETURNING id
    `);
    return Boolean(updated);
  }

  async releaseCursorLease(
    ownerToken: string,
    releasedAt: Date,
  ): Promise<void> {
    await this.db.execute(pgSql`
      UPDATE ${this.cursorsTable}
      SET lease_expires_at = ${utcDateBind(releasedAt)},
          owner_token = NULL,
          updated_at = ${utcDateBind(new Date())},
          extra = CASE
            WHEN extra IS NULL THEN NULL
            ELSE NULLIF(extra - '__null_lease', '{}'::jsonb)
          END
      WHERE id = ${CURSOR_ID}
        AND owner_token = ${ownerToken}
    `);
  }

  async lockConfirmedCashback(
    conversion: Record<string, unknown>,
    stage: CashbackLockStage,
    logger: CashbackLockLogger,
  ): Promise<void> {
    const db = this.db;
    const conversionsTable = this.conversionsTable;
    const feeRatesTable = this.feeRatesTable;

    await lockConfirmedCashbackAndLog(
      {
        conversionModel: {
          findOne: () => ({
            lean: async () => {
              const targetFilter = storedRowFilter(conversion);
              const clauses = buildConversionAddressClauses(targetFilter);
              if (clauses.length === 0) return null;
              const raw = await db.queryOne<RawConversionLockRow>(pgSql`
                SELECT
                  id,
                  conversion_status,
                  source,
                  offer_name,
                  quest_synthetic_reward,
                  ${utcIsoSelect('datetime_conversion', 'datetime_conversion')},
                  partner_status,
                  ${utcIsoSelect('partner_paid_at', 'partner_paid_at')},
                  ${utcIsoSelect('partner_approved_at', 'partner_approved_at')},
                  ${utcIsoSelect('partner_reversal_open_at', 'partner_reversal_open_at')},
                  ingest_fx_pending,
                  payout::text AS payout,
                  terms_fee_percent::text AS terms_fee_percent,
                  terms_max_cap::text AS terms_max_cap,
                  locked_cashback::text AS locked_cashback,
                  stored_absent_keys
                FROM ${conversionsTable}
                WHERE ${pgJoin(clauses, ' AND ')}
                LIMIT 1
              `);
              return raw ? lockRowToPlain(raw) : null;
            },
          }),
          updateOne: async (filter, update) => {
            const setFields = Object.values(
              update as Record<string, Record<string, unknown>>,
            )[0];
            const idHex = toObjectIdHex(filter._id);
            const payout = Number(filter.payout);
            const conversionStatus = String(filter.conversion_status);
            const lockedCashback = setFields?.locked_cashback as number;
            const lockedPayout = setFields?.locked_payout as number;
            const lockedAt = setFields?.locked_at as Date;

            const updated = await db.queryOne<{ id: string }>(pgSql`
              UPDATE ${conversionsTable}
              SET locked_cashback = ${String(lockedCashback)},
                  locked_payout = ${String(lockedPayout)},
                  locked_at = ${utcDateBind(lockedAt)},
                  stored_absent_keys = NULLIF(
                    array_remove(
                      array_remove(
                        array_remove(
                          COALESCE(stored_absent_keys, ARRAY[]::text[]),
                          'locked_cashback'
                        ),
                        'locked_payout'
                      ),
                      'locked_at'
                    ),
                    ARRAY[]::text[]
                  ),
                  updated_at = ${utcDateBind(new Date())}
              WHERE id = ${idHex}
                AND locked_cashback IS NULL
                AND payout = ${String(payout)}::numeric
                AND conversion_status = ${conversionStatus}
              RETURNING id
            `);
            return { modifiedCount: updated ? 1 : 0 };
          },
        },
        feeRateModel: {
          findOne: () => ({
            lean: async () => {
              const raw = await db.queryOne<RawFeeRateRow>(pgSql`
                SELECT system::text AS system, max_cap::text AS max_cap
                FROM ${feeRatesTable}
                ORDER BY row_id ASC
                LIMIT 1
              `);
              if (!raw) return null;
              return {
                ...(raw.system !== null ? { system: Number(raw.system) } : {}),
                ...(raw.max_cap !== null
                  ? { max_cap: Number(raw.max_cap) }
                  : {}),
              };
            },
          }),
        },
      },
      conversion,
      stage,
      logger,
    );
  }
}

function buildConversionAddressClauses(
  filter: Record<string, unknown>,
): PgSqlFragment[] {
  const clauses: PgSqlFragment[] = [];
  if (typeof filter.conversion_id === 'number') {
    clauses.push(pgSql`conversion_id = ${filter.conversion_id}::bigint`);
  }
  if (typeof filter.source === 'string') {
    clauses.push(pgSql`source = ${filter.source}`);
  }
  if (typeof filter.provider_account === 'string') {
    clauses.push(pgSql`provider_account = ${filter.provider_account}`);
  }
  if (typeof filter.provider_conversion_id === 'string') {
    clauses.push(
      pgSql`provider_conversion_id = ${filter.provider_conversion_id}`,
    );
  }
  return clauses;
}

function lockRowToPlain(raw: RawConversionLockRow): Record<string, unknown> {
  const absent = new Set(raw.stored_absent_keys ?? []);
  const out: Record<string, unknown> = {
    _id: toObjectId(raw.id),
  };
  if (raw.conversion_status !== null && !absent.has('conversion_status')) {
    out.conversion_status = raw.conversion_status;
  }
  if (raw.source !== null && !absent.has('source')) {
    out.source = raw.source;
  }
  if (raw.offer_name !== null && !absent.has('offer_name')) {
    out.offer_name = raw.offer_name;
  }
  if (
    raw.quest_synthetic_reward !== null &&
    !absent.has('quest_synthetic_reward')
  ) {
    out.quest_synthetic_reward = raw.quest_synthetic_reward;
  }
  const dt = parseUtcDate(raw.datetime_conversion);
  if (dt !== undefined && !absent.has('datetime_conversion')) {
    out.datetime_conversion = dt;
  }
  if (raw.partner_status !== null) out.partner_status = raw.partner_status;
  const partnerPaid = parseUtcDate(raw.partner_paid_at);
  if (partnerPaid !== undefined) out.partner_paid_at = partnerPaid;
  const partnerApproved = parseUtcDate(raw.partner_approved_at);
  if (partnerApproved !== undefined) out.partner_approved_at = partnerApproved;
  const partnerRevOpen = parseUtcDate(raw.partner_reversal_open_at);
  if (partnerRevOpen !== undefined) {
    out.partner_reversal_open_at = partnerRevOpen;
  }
  if (raw.ingest_fx_pending !== null) {
    out.ingest_fx_pending = raw.ingest_fx_pending;
  }
  if (raw.payout !== null && !absent.has('payout')) {
    out.payout = Number(raw.payout);
  }
  if (raw.terms_fee_percent !== null) {
    out.terms_fee_percent = Number(raw.terms_fee_percent);
  }
  if (raw.terms_max_cap !== null) {
    out.terms_max_cap = Number(raw.terms_max_cap);
  }
  if (raw.locked_cashback !== null && !absent.has('locked_cashback')) {
    out.locked_cashback = Number(raw.locked_cashback);
  }
  return out;
}
