import { Types } from 'mongoose';
import type { Pool } from 'pg';

import {
  DirectPgTransactionAdapter,
  pgRaw,
  pgSql,
  type PgConnection,
  type DirectPgTransactionOptions,
  type PgQueryExecutor,
  type PgRawSql,
  type PgSqlFragment,
} from 'src/data-access/postgres/pg-sql';
import type { TransactionToken } from 'src/data-access/transaction.port';
import {
  MergedAccountUnresolvedError,
  followMergedAccount,
} from 'src/user/merged-account';
import {
  hasMergePointer,
  mergedAccountRefusal,
} from 'src/user/merged-account-lock';
import { buildReferralAttributionRepairedOutboxDoc } from 'src/quest-task-engine/referral-phone-verified-recovery';

import { fromUtcIso, newObjectIdHex, toIsoParam } from './admin-b2-pg.helpers';
import {
  marketScopeFilter,
  type AdminGeoAccess,
} from './scope/admin-geo-scope';

const OBJECT_ID_HEX = /^[0-9a-f]{24}$/i;

export const PG_NOT_MERGED_USER_SQL = pgSql`merged_into_user_id IS NULL AND merged_into_user_id_raw IS NULL`;

function pgStripExtraCompatMarkersSql(keys: readonly string[]): PgSqlFragment {
  const arr = [...keys];
  return pgSql`
    CASE
      WHEN extra IS NULL THEN NULL
      ELSE (
        SELECT e5
        FROM (SELECT extra AS e0) _s0
        CROSS JOIN LATERAL (
          SELECT CASE WHEN e0 ? '__pg_raw'
            THEN jsonb_set(e0, '{__pg_raw}', (e0->'__pg_raw') - ${arr}::text[], false)
            ELSE e0 END AS e1
        ) _s1
        CROSS JOIN LATERAL (
          SELECT CASE WHEN e1 ? '__pg_extra_fields'
            THEN jsonb_set(e1, '{__pg_extra_fields}', (e1->'__pg_extra_fields') - ${arr}::text[], false)
            ELSE e1 END AS e2
        ) _s2
        CROSS JOIN LATERAL (
          SELECT CASE WHEN e2 ? '__raw_fields'
            THEN jsonb_set(e2, '{__raw_fields}', (e2->'__raw_fields') - ${arr}::text[], false)
            ELSE e2 END AS e3
        ) _s3
        CROSS JOIN LATERAL (
          SELECT CASE WHEN e3 ? '__absent_keys'
            THEN jsonb_set(e3, '{__absent_keys}', COALESCE((SELECT jsonb_agg(k) FROM jsonb_array_elements_text(e3->'__absent_keys') AS k WHERE NOT (k = ANY(${arr}::text[]))), '[]'::jsonb), false)
            ELSE e3 END AS e4
        ) _s4
        CROSS JOIN LATERAL (
          SELECT CASE WHEN e4 ? '__null_keys'
            THEN jsonb_set(e4, '{__null_keys}', COALESCE((SELECT jsonb_agg(k) FROM jsonb_array_elements_text(e4->'__null_keys') AS k WHERE NOT (k = ANY(${arr}::text[]))), '[]'::jsonb), false)
            ELSE e4 END AS e5
        ) _s5
      )
    END
  `;
}

/** Strips stale `users` compatibility markers (`stored_null_keys`, `extra`) for updated keys. */
export function pgStripUsersMarkersSql(keys: readonly string[]): PgSqlFragment {
  const arr = [...keys];
  return pgSql`
    stored_null_keys = NULLIF(
      ARRAY(
        SELECT k FROM unnest(COALESCE(stored_null_keys, '{}'::text[])) AS k
        WHERE NOT (k = ANY(${arr}::text[]))
      ),
      '{}'::text[]
    ),
    extra = ${pgStripExtraCompatMarkersSql(arr)}
  `;
}

/** Strips stale `conversions` / `withdraws` compatibility markers (`stored_absent_keys`, `stored_null_keys`, `extra`). */
export function pgStripRowMarkersSql(keys: readonly string[]): PgSqlFragment {
  const arr = [...keys];
  return pgSql`
    stored_absent_keys = NULLIF(
      ARRAY(
        SELECT k FROM unnest(COALESCE(stored_absent_keys, '{}'::text[])) AS k
        WHERE NOT (k = ANY(${arr}::text[]))
      ),
      '{}'::text[]
    ),
    stored_null_keys = NULLIF(
      ARRAY(
        SELECT k FROM unnest(COALESCE(stored_null_keys, '{}'::text[])) AS k
        WHERE NOT (k = ANY(${arr}::text[]))
      ),
      '{}'::text[]
    ),
    extra = ${pgStripExtraCompatMarkersSql(arr)}
  `;
}

/** Runs a callback inside a direct-`pg` transaction on a `Pool`. */
export function pgRunTransaction<T>(
  connection: PgConnection,
  fn: (tx: TransactionToken) => Promise<T>,
  options: DirectPgTransactionOptions = {},
): Promise<T> {
  const pool = connection as Partial<Pick<Pool, 'connect'>>;
  if (typeof pool.connect !== 'function') {
    throw new Error(
      'Direct PostgreSQL transactions require a Pool with connect().',
    );
  }
  const adapter = new DirectPgTransactionAdapter(
    pool as Pick<Pool, 'connect'>,
    options,
  );
  return adapter.run(fn);
}

/** Parses a nullable PostgreSQL `exact_decimal` / numeric value to `number | undefined`. */
export function pgNum(value: unknown): number | undefined {
  if (value === null || value === undefined) return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

/** Converts a non-empty 24-hex id string to `Types.ObjectId`. */
export function pgObjectId(value: string): Types.ObjectId;
export function pgObjectId(
  value: string | null | undefined,
): Types.ObjectId | undefined;
export function pgObjectId(
  value: string | null | undefined,
): Types.ObjectId | undefined {
  if (!value || !OBJECT_ID_HEX.test(value)) return undefined;
  return new Types.ObjectId(value);
}

/** Formats a nullable UTC iso column read via `utcCol` back into `Date | null`. */
export function pgNullableDate(value: unknown): Date | null {
  if (value === null || value === undefined) return null;
  return fromUtcIso(value) ?? null;
}

/** Reads `marketScopeFilter(countrySet)` into a parameterized PostgreSQL predicate. */
export function pgMarketScopeWhere(
  countrySet: AdminGeoAccess['countrySet'],
  columnSql: PgRawSql = pgRaw('market'),
): PgSqlFragment {
  const scoped = marketScopeFilter(countrySet);
  if (scoped === null) return pgSql`TRUE`;
  const values = scoped.market.$in;
  const nonNull = values.filter((v): v is string => typeof v === 'string');
  const allowNull = values.includes(null);
  if (nonNull.length === 0 && !allowNull) return pgSql`FALSE`;
  if (nonNull.length === 0 && allowNull) {
    return pgSql`${columnSql} IS NULL`;
  }
  if (allowNull) {
    return pgSql`(${columnSql} = ANY(${nonNull}::text[]) OR ${columnSql} IS NULL)`;
  }
  return pgSql`${columnSql} = ANY(${nonNull}::text[])`;
}

export interface PgAdminActivityInput {
  occurred_at?: Date;
  actor_type: 'admin' | 'customer' | 'system';
  actor_id?: string;
  actor_label?: string;
  action: string;
  entity_type: string;
  entity_id?: string;
  summary: string;
  metadata?: Record<string, unknown>;
}

/** Appends a durable admin audit event inside the caller's Postgres executor/transaction. */
export async function insertPgAdminActivity(
  exec: PgQueryExecutor,
  eventsTable: PgRawSql,
  input: PgAdminActivityInput,
): Promise<void> {
  const id = newObjectIdHex();
  const occurredAt = input.occurred_at ?? new Date();
  const metadataJson =
    input.metadata === undefined ? null : JSON.stringify(input.metadata);
  await exec.execute(pgSql`
    INSERT INTO ${eventsTable} (
      id,
      occurred_at,
      actor_type,
      actor_id,
      actor_label,
      action,
      entity_type,
      entity_id,
      summary,
      metadata
    ) VALUES (
      ${id},
      ${toIsoParam(occurredAt)}::timestamptz,
      ${input.actor_type},
      ${input.actor_id ?? null},
      ${input.actor_label ?? null},
      ${input.action},
      ${input.entity_type},
      ${input.entity_id ?? null},
      ${input.summary},
      ${metadataJson}::jsonb
    )
  `);
}

type MergeRowSql = {
  id: string;
  merged_into_user_id: string | null;
  merged_into_user_id_raw: unknown;
};

function decodeMergePointer(row: MergeRowSql): unknown {
  if (row.merged_into_user_id !== null) return row.merged_into_user_id;
  if (
    row.merged_into_user_id_raw !== null &&
    row.merged_into_user_id_raw !== undefined
  ) {
    return row.merged_into_user_id_raw;
  }
  return null;
}

async function readPgMergeRow(
  exec: PgQueryExecutor,
  usersTable: PgRawSql,
  userIdHex: string,
): Promise<{ _id: Types.ObjectId; merged_into_user_id?: unknown } | null> {
  const row = await exec.queryOne<MergeRowSql>(pgSql`
    SELECT id, merged_into_user_id, merged_into_user_id_raw
    FROM ${usersTable}
    WHERE id = ${userIdHex.toLowerCase()}
    LIMIT 1
  `);
  if (!row) return null;
  const pointer = decodeMergePointer(row);
  return {
    _id: new Types.ObjectId(row.id),
    ...(pointer !== null ? { merged_into_user_id: pointer } : {}),
  };
}

/** Throws {@link mergedAccountRefusal} if the given user exists and holds a merge pointer. */
export async function pgRefuseIfMerged(
  exec: PgQueryExecutor,
  usersTable: PgRawSql,
  userId: Types.ObjectId,
): Promise<void> {
  const row = await readPgMergeRow(exec, usersTable, userId.toHexString());
  if (hasMergePointer(row)) throw mergedAccountRefusal();
}

/** Collects `userId` + each valid hop along its merge chain, mirroring `mergedKeyOwners`. */
export async function pgMergedKeyOwners(
  exec: PgQueryExecutor,
  usersTable: PgRawSql,
  userId: Types.ObjectId,
): Promise<string[] | null> {
  const start = await readPgMergeRow(exec, usersTable, userId.toHexString());
  if (!start || !hasMergePointer(start)) return null;
  const owners: string[] = [userId.toHexString().toLowerCase()];
  try {
    await followMergedAccount(start, async (nextId) => {
      const row = await readPgMergeRow(exec, usersTable, nextId.toHexString());
      if (row) owners.push(row._id.toHexString().toLowerCase());
      return row;
    });
  } catch (error) {
    if (!(error instanceof MergedAccountUnresolvedError)) throw error;
  }
  return owners;
}

/** Inserts an idempotent `account_registration` / `attribution_repaired` outbox row. */
export async function insertPgReferralJoinPointsOutbox(
  exec: PgQueryExecutor,
  outboxTable: PgRawSql,
  friendId: Types.ObjectId,
  inviterId: Types.ObjectId,
  occurredAt: Date,
): Promise<'queued' | 'already_queued'> {
  const doc = buildReferralAttributionRepairedOutboxDoc({
    userId: friendId,
    referrerId: inviterId,
    occurredAt,
  });
  const id = newObjectIdHex();
  const inserted = await exec.queryOne<{ id: string }>(pgSql`
    INSERT INTO ${outboxTable} (
      id,
      source_type,
      source_event_id,
      aggregate_id,
      event_type,
      transition_version,
      occurred_at,
      payload,
      status,
      attempts,
      available_at,
      created_at,
      updated_at
    ) VALUES (
      ${id},
      ${doc.source_type},
      ${doc.source_event_id},
      ${doc.aggregate_id},
      ${doc.event_type},
      ${doc.transition_version},
      ${toIsoParam(doc.occurred_at)}::timestamptz,
      ${JSON.stringify(doc.payload)}::jsonb,
      ${doc.status},
      ${doc.attempts},
      ${toIsoParam(doc.available_at)}::timestamptz,
      now(),
      now()
    )
    ON CONFLICT (source_type, source_event_id) DO NOTHING
    RETURNING id
  `);
  return inserted ? 'queued' : 'already_queued';
}
