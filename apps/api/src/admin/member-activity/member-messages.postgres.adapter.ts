import {
  ADMIN_V2_MEMBER_MESSAGE_CHANNELS,
  type AdminV2MemberMessageOutcomeTimes,
} from '@gogocash/contracts';
import { Injectable } from '@nestjs/common';
import { Types } from 'mongoose';
import type { Pool } from 'pg';

import {
  pgRaw,
  pgSql,
  pgTable,
  toPgPoolExecutor,
  type PgPoolExecutor,
} from 'src/data-access/postgres/pg-sql';

import {
  MEMBER_MESSAGES_MAX_TIME_MS,
  MemberMessagesPort,
  type MemberMessageRow,
  type MemberMessagesPageQuery,
  type MemberMessagesQuery,
} from './member-messages.port';

const TABLE_NAME = 'notification_deliveries';
const CHANNELS: readonly string[] = [...ADMIN_V2_MEMBER_MESSAGE_CHANNELS];
const UTC_FMT = `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`;
const ISO_TIMESTAMP_RE =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

function utcCol(col: string, alias = col): string {
  return `to_char(${col} AT TIME ZONE 'UTC', ${UTC_FMT}) AS ${alias}`;
}

function toUtcDate(value: Date | string, label: string): Date {
  if (value instanceof Date) return value;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    throw new Error(`Invalid UTC timestamp for ${label}: ${value}`);
  }
  return parsed;
}

function reviveOutcomeTimes(
  raw: AdminV2MemberMessageOutcomeTimes,
): AdminV2MemberMessageOutcomeTimes {
  const revived: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value === 'string' && ISO_TIMESTAMP_RE.test(value)) {
      revived[key] = toUtcDate(value, `provider_outcome.${key}`);
    } else {
      revived[key] = value;
    }
  }
  return revived as AdminV2MemberMessageOutcomeTimes;
}

type RawDeliveryRow = {
  id: string;
  event_key: string;
  channel: string;
  status: string;
  provider_error_kind: string | null;
  provider_message_id: string | null;
  provider_outcome: AdminV2MemberMessageOutcomeTimes | null;
  sent_at: Date | string | null;
  created_at: Date | string | null;
};

function mapRow(row: RawDeliveryRow): MemberMessageRow {
  const mapped: MemberMessageRow = {
    _id: row.id,
    event_key: row.event_key,
    channel: row.channel,
    status: row.status,
  };
  if (
    row.provider_error_kind !== null &&
    row.provider_error_kind !== undefined
  ) {
    mapped.provider_error_kind = row.provider_error_kind;
  }
  if (
    row.provider_message_id !== null &&
    row.provider_message_id !== undefined
  ) {
    mapped.provider_message_id = row.provider_message_id;
  }
  if (row.provider_outcome !== null && row.provider_outcome !== undefined) {
    mapped.provider_outcome = reviveOutcomeTimes(row.provider_outcome);
  }
  if (row.sent_at !== null && row.sent_at !== undefined) {
    mapped.sent_at = toUtcDate(row.sent_at, 'sent_at');
  }
  if (row.created_at !== null && row.created_at !== undefined) {
    mapped.createdAt = toUtcDate(row.created_at, 'created_at');
  }
  return mapped;
}

/**
 * `MemberMessagesPort` on PostgreSQL (`notification_deliveries`, migration
 * `0045_user_identity_and_erasure_tables.sql`). Enforces statement timeout
 * matching `MEMBER_MESSAGES_MAX_TIME_MS`, projects only non-private columns
 * (never `vars`, `idempotency_key`, or `user_id`), and orders newest first with
 * NULL `created_at` last and higher `id` first on ties.
 */
@Injectable()
export class PostgresMemberMessagesAdapter extends MemberMessagesPort {
  private readonly poolExecutor: PgPoolExecutor;
  private readonly table;
  private readonly statementTimeoutMs: number;

  constructor(
    pool: Pool,
    schema?: string,
    statementTimeoutMs = MEMBER_MESSAGES_MAX_TIME_MS,
  ) {
    super();
    this.poolExecutor = toPgPoolExecutor(pool);
    this.table = pgTable(TABLE_NAME, schema);
    this.statementTimeoutMs = statementTimeoutMs;
  }

  messageRows(query: MemberMessagesPageQuery): Promise<MemberMessageRow[]> {
    const memberHex = new Types.ObjectId(query.memberId)
      .toHexString()
      .toLowerCase();
    const channelFilter =
      query.channel !== null
        ? pgSql`channel = ${query.channel}`
        : pgSql`channel = ANY(${CHANNELS})`;
    const offset = (query.page - 1) * query.limit;

    return this.poolExecutor.runWithStatementTimeout(
      String(this.statementTimeoutMs),
      async (txExec) => {
        const rows = await txExec.query<RawDeliveryRow>(pgSql`
          SELECT
            id,
            event_key,
            channel,
            status,
            provider_error_kind,
            provider_message_id,
            provider_outcome,
            ${pgRaw(utcCol('sent_at'))},
            ${pgRaw(utcCol('created_at'))}
          FROM ${this.table}
          WHERE user_id = ${memberHex}
            AND ${channelFilter}
          ORDER BY created_at DESC NULLS LAST, id COLLATE "C" DESC
          LIMIT ${query.limit}
          OFFSET ${offset}
        `);
        return rows.map(mapRow);
      },
    );
  }

  countMessages(query: MemberMessagesQuery): Promise<number> {
    const memberHex = new Types.ObjectId(query.memberId)
      .toHexString()
      .toLowerCase();
    const channelFilter =
      query.channel !== null
        ? pgSql`channel = ${query.channel}`
        : pgSql`channel = ANY(${CHANNELS})`;

    return this.poolExecutor.runWithStatementTimeout(
      String(this.statementTimeoutMs),
      async (txExec) => {
        const row = await txExec.queryOne<{ total: number }>(pgSql`
          SELECT COUNT(*)::integer AS total
          FROM ${this.table}
          WHERE user_id = ${memberHex}
            AND ${channelFilter}
        `);
        return row?.total ?? 0;
      },
    );
  }
}
