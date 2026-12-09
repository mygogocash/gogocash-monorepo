import { randomBytes } from 'node:crypto';

import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  pgRaw,
  pgSql,
  type PgConnection,
} from 'src/data-access/postgres/pg-sql';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

export const ZONE_NEW_YORK = 'America/New_York';

export function ensurePgSpecGate(label: string): {
  describePostgres: typeof describe;
  describeZones: typeof describe;
} {
  const skipReason = postgresTestSkipReason();
  if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
    throw new Error(skipReason);
  }
  if (skipReason !== null) {
    console.warn(`[${label} postgres spec] skipped: ${skipReason}`);
  }
  return {
    describePostgres: skipReason === null ? describe : describe.skip,
    describeZones:
      skipReason === null && !externalPostgresConfigured()
        ? describe
        : describe.skip,
  };
}

async function createSupportBrokenViews(
  pool: Pool,
  brokenSchema: string,
): Promise<void> {
  const qSchema = `"${brokenSchema}"`;
  await pool.query(`
    CREATE SCHEMA IF NOT EXISTS ${qSchema};
    CREATE VIEW ${qSchema}.support_threads AS
    SELECT (1 / 0)::text AS id,
           (1 / 0)::text AS channel,
           (1 / 0)::text AS channel_user_id,
           (1 / 0)::text AS gogocash_user_id,
           (1 / 0)::text AS gogocash_user_id_kind,
           ((1 / 0) = 0) AS gogocash_user_id_is_null,
           (1 / 0)::text AS linked_how,
           ((1 / 0) = 0) AS linked_how_is_null,
           (1 / 0)::text AS status,
           now() AS last_inbound_at,
           (1 / 0)::text AS last_inbound_at_text,
           now() AS messaging_window_ends_at,
           now() AS last_message_at,
           ((1 / 0) = 0) AS last_message_at_is_null,
           now() AS member_last_read_at,
           ((1 / 0) = 0) AS member_last_read_at_is_null,
           (1 / 0)::text AS member_last_read_id,
           ((1 / 0) = 0) AS member_last_read_id_is_null,
           now() AS staff_last_read_at,
           ((1 / 0) = 0) AS staff_last_read_at_is_null,
           now() AS last_member_push_at,
           ((1 / 0) = 0) AS last_member_push_at_is_null,
           now() AS last_auto_ack_at,
           (1 / 0)::text AS last_auto_ack_at_text,
           ((1 / 0) = 0) AS last_auto_ack_at_is_null,
           now() AS closed_at,
           ((1 / 0) = 0) AS closed_at_is_null,
           (1 / 0)::text AS closed_by_admin_id,
           ((1 / 0) = 0) AS closed_by_admin_id_is_null,
           (1 / 0)::text AS resolved_via,
           ((1 / 0) = 0) AS resolved_via_is_null,
           (1 / 0)::text AS csat_score,
           (1 / 0)::text AS csat_reason,
           now() AS csat_at,
           ((1 / 0) = 0) AS csat_is_null,
           now() AS support_blocked_until,
           ((1 / 0) = 0) AS support_blocked_until_is_null,
           (1 / 0)::text AS support_block_reason,
           now() AS support_block_at,
           (1 / 0)::text AS support_block_by_admin_id,
           (1 / 0)::text AS support_block_by_label,
           ((1 / 0) = 0) AS support_block_present,
           ((1 / 0) = 0) AS support_block_is_null,
           ((1 / 0) = 0) AS staff_marked_unread,
           ((1 / 0) = 0) AS staff_marked_unread_is_null,
           ((1 / 0) = 0) AS staff_following,
           ((1 / 0) = 0) AS staff_following_is_null,
           ((1 / 0) = 0) AS staff_alerts_muted,
           ((1 / 0) = 0) AS staff_alerts_muted_is_null,
           now() AS retain_until,
           (1 / 0)::text AS assigned_admin_id,
           ((1 / 0) = 0) AS assigned_admin_id_is_null,
           now() AS created_at,
           now() AS updated_at
    WHERE (1 / 0) = 0;

    CREATE VIEW ${qSchema}.support_messages AS
    SELECT (1 / 0)::text AS id,
           (1 / 0)::text AS thread_id,
           (1 / 0)::text AS channel,
           (1 / 0)::text AS provider_message_id,
           (1 / 0)::text AS provider_retry_key,
           (1 / 0)::text AS direction,
           (1 / 0)::text AS body,
           (1 / 0)::text AS sent_by_admin_id,
           ((1 / 0) = 0) AS sent_by_admin_id_is_null,
           (1 / 0)::text AS kind,
           ((1 / 0) = 0) AS kind_is_null,
           (1 / 0)::text AS system_code,
           ((1 / 0) = 0) AS system_code_is_null,
           '{}'::jsonb AS system_vars,
           (1 / 0)::text AS topic,
           ((1 / 0) = 0) AS topic_is_null,
           (1 / 0)::text AS context_type,
           (1 / 0)::text AS context_ref_id,
           ((1 / 0) = 0) AS context_is_null,
           (1 / 0)::text AS snapshot_shop_name,
           ((1 / 0) = 0) AS snapshot_shop_name_is_null,
           (1 / 0)::text AS snapshot_source_status,
           ((1 / 0) = 0) AS snapshot_source_status_is_null,
           (1 / 0)::bigint AS snapshot_amount_minor,
           ((1 / 0) = 0) AS snapshot_amount_minor_is_null,
           (1 / 0)::text AS snapshot_currency,
           ((1 / 0) = 0) AS snapshot_currency_is_null,
           now() AS snapshot_occurred_at,
           ((1 / 0) = 0) AS snapshot_occurred_at_is_null,
           ((1 / 0) = 0) AS snapshot_is_null,
           (1 / 0)::text AS outcome,
           ((1 / 0) = 0) AS outcome_is_null,
           ARRAY[]::text[] AS attachment_ids,
           ((1 / 0) = 0) AS attachment_ids_is_null,
           (1 / 0)::text AS sender_display_name,
           ((1 / 0) = 0) AS sender_display_name_is_null,
           (1 / 0)::text AS delivery_kind,
           ((1 / 0) = 0) AS delivery_kind_is_null,
           (1 / 0)::text AS delivery_state,
           ((1 / 0) = 0) AS delivery_state_is_null,
           now() AS created_at,
           ((1 / 0) = 0) AS created_at_is_null,
           now() AS updated_at
    WHERE (1 / 0) = 0;

    CREATE VIEW ${qSchema}.users AS
    SELECT (1 / 0)::text AS id,
           (1 / 0)::text AS id_firebase,
           (1 / 0)::text AS market,
           (1 / 0)::text AS locale,
           (1 / 0)::text AS username
    WHERE (1 / 0) = 0;
  `);
}

export type SchemaQueryPool = {
  query: Pool['query'];
};

export type SupportPgEnv = {
  postgres: TestPostgres;
  schema: string;
  pool: SchemaQueryPool & PgConnection;
  brokenPool: PgConnection;
  reset: () => Promise<void>;
  close: () => Promise<void>;
};

function makeSchemaPool(
  rawPool: Pool,
  schema: string,
  timeZone?: string,
): SchemaQueryPool & PgConnection {
  const setupSql = timeZone
    ? `SET search_path TO "${schema}"; SET TIME ZONE '${timeZone}';`
    : `SET search_path TO "${schema}";`;
  return {
    query: (async (text: string, values?: unknown[]) => {
      const client = await rawPool.connect();
      try {
        await client.query(setupSql);
        return await client.query(text, values);
      } finally {
        client.release();
      }
    }) as Pool['query'],
  };
}

export async function setupSupportPgEnv(
  schemaPrefix: string,
  timeZone?: string,
): Promise<SupportPgEnv> {
  const postgres = await startTestPostgres();
  const schema = `${schemaPrefix}_${randomBytes(4).toString('hex')}`;
  const brokenSchema = `${schema}_broken`;

  const rawPool = postgres.newPool(6);
  try {
    await rawPool.query(`CREATE SCHEMA IF NOT EXISTS "${schema}"`);
    await applyAllMigrations(rawPool, schema);
    await createSupportBrokenViews(rawPool, brokenSchema);
  } catch (error) {
    await rawPool.end().catch(() => undefined);
    await postgres.stop().catch(() => undefined);
    throw error;
  }

  const pool = makeSchemaPool(rawPool, schema, timeZone);
  const brokenPool = makeSchemaPool(rawPool, brokenSchema, timeZone);

  return {
    postgres,
    schema,
    pool,
    brokenPool,
    reset: async () => {
      await pool.query(
        'TRUNCATE support_messages, support_threads, users CASCADE',
      );
    },
    close: async () => {
      await rawPool.end();
      await postgres.stop();
    },
  };
}

export function setupSupportZoneEnv(
  baseEnv: SupportPgEnv,
  timeZone: string,
): SupportPgEnv {
  const rawPool = baseEnv.postgres.newPool(4);
  const pool = makeSchemaPool(rawPool, baseEnv.schema, timeZone);
  const brokenPool = makeSchemaPool(
    rawPool,
    `${baseEnv.schema}_broken`,
    timeZone,
  );
  return {
    postgres: baseEnv.postgres,
    schema: baseEnv.schema,
    pool,
    brokenPool,
    reset: () => baseEnv.reset(),
    close: async () => {
      await rawPool.end();
    },
  };
}

function asHexId(value: unknown): string {
  if (value instanceof Types.ObjectId) return value.toHexString();
  return String(value);
}

function splitNullableField<T>(
  row: Record<string, unknown>,
  key: string,
  transform?: (val: unknown) => T,
): { present: boolean; value: T | null; isNull: boolean | null } {
  if (!(key in row) || row[key] === undefined) {
    return { present: false, value: null, isNull: null };
  }
  if (row[key] === null) {
    return { present: true, value: null, isNull: true };
  }
  const v = transform ? transform(row[key]) : (row[key] as T);
  return { present: true, value: v, isNull: null };
}

function toIso(value: unknown): string {
  return (
    value instanceof Date ? value : new Date(String(value))
  ).toISOString();
}

export async function seedThreadRow(
  pool: SchemaQueryPool,
  row: Record<string, unknown>,
  opts: { stringLinkIsText?: boolean } = {},
): Promise<void> {
  const id = asHexId(row._id);
  const channel = 'channel' in row ? (row.channel as string | null) : null;
  const channelUserId =
    'channel_user_id' in row ? (row.channel_user_id as string | null) : null;
  const status = 'status' in row ? (row.status as string | null) : null;

  let gogocashUserId: string | null = null;
  let gogocashUserIdKind: string | null = null;
  let gogocashUserIdIsNull: boolean | null = null;
  if ('gogocash_user_id' in row && row.gogocash_user_id !== undefined) {
    const raw = row.gogocash_user_id;
    if (raw === null) {
      gogocashUserIdIsNull = true;
    } else if (raw instanceof Types.ObjectId) {
      gogocashUserId = raw.toHexString();
      gogocashUserIdKind = 'objectid';
    } else if (
      typeof raw === 'object' &&
      raw !== null &&
      'text' in raw &&
      typeof (raw as { text?: unknown }).text === 'string'
    ) {
      gogocashUserId = (raw as { text: string }).text;
      gogocashUserIdKind = 'string';
    } else if (typeof raw === 'string') {
      if (!opts.stringLinkIsText && /^[0-9a-f]{24}$/.test(raw)) {
        gogocashUserId = raw;
        gogocashUserIdKind = 'objectid';
      } else {
        gogocashUserId = raw;
        gogocashUserIdKind = 'string';
      }
    }
  }

  const linkedHow = splitNullableField<string>(row, 'linked_how');
  const lastInboundRaw = row.last_inbound_at;
  const lastInboundAt =
    lastInboundRaw instanceof Date ? lastInboundRaw.toISOString() : null;
  const lastInboundAtText =
    typeof lastInboundRaw === 'string' ? lastInboundRaw : null;

  const messagingWindowEndsAt =
    row.messaging_window_ends_at instanceof Date
      ? row.messaging_window_ends_at.toISOString()
      : null;

  const lastMessageAt = splitNullableField<string>(
    row,
    'last_message_at',
    toIso,
  );
  const memberLastReadAt = splitNullableField<string>(
    row,
    'member_last_read_at',
    toIso,
  );
  const memberLastReadId = splitNullableField<string>(
    row,
    'member_last_read_id',
    asHexId,
  );
  const staffLastReadAt = splitNullableField<string>(
    row,
    'staff_last_read_at',
    toIso,
  );
  const lastMemberPushAt = splitNullableField<string>(
    row,
    'last_member_push_at',
    toIso,
  );

  let lastAutoAckAt: string | null = null;
  let lastAutoAckAtText: string | null = null;
  let lastAutoAckAtIsNull: boolean | null = null;
  if ('last_auto_ack_at' in row && row.last_auto_ack_at !== undefined) {
    if (row.last_auto_ack_at === null) {
      lastAutoAckAtIsNull = true;
    } else if (row.last_auto_ack_at instanceof Date) {
      lastAutoAckAt = row.last_auto_ack_at.toISOString();
    } else {
      lastAutoAckAtText = String(row.last_auto_ack_at);
    }
  }

  const closedAt = splitNullableField<string>(row, 'closed_at', toIso);
  const closedByAdminId = splitNullableField<string>(row, 'closed_by_admin_id');
  const resolvedVia = splitNullableField<string>(row, 'resolved_via');

  let csatScore: string | null = null;
  let csatReason: string | null = null;
  let csatAt: string | null = null;
  let csatIsNull: boolean | null = null;
  if ('csat' in row && row.csat !== undefined) {
    if (row.csat === null) {
      csatIsNull = true;
    } else {
      const c = row.csat as { score: string; reason?: string | null; at: Date };
      csatScore = c.score;
      csatReason = c.reason ?? null;
      csatAt = toIso(c.at);
    }
  }

  const blockedUntil = splitNullableField<string>(
    row,
    'support_blocked_until',
    toIso,
  );

  let blockPresent: boolean | null = null;
  let blockIsNull: boolean | null = null;
  let blockReason: string | null = null;
  let blockAt: string | null = null;
  let blockByAdminId: string | null = null;
  let blockByLabel: string | null = null;
  if ('support_block' in row && row.support_block !== undefined) {
    if (row.support_block === null) {
      blockIsNull = true;
    } else {
      blockPresent = true;
      const b = row.support_block as Record<string, unknown>;
      blockReason = typeof b.reason === 'string' ? b.reason : null;
      blockAt = b.at ? toIso(b.at) : null;
      blockByAdminId = typeof b.by_admin_id === 'string' ? b.by_admin_id : null;
      blockByLabel = typeof b.by_label === 'string' ? b.by_label : null;
    }
  }

  const staffUnread = splitNullableField<boolean>(row, 'staff_marked_unread');
  const staffFollowing = splitNullableField<boolean>(row, 'staff_following');
  const staffMuted = splitNullableField<boolean>(row, 'staff_alerts_muted');
  const retainUntil =
    row.retain_until instanceof Date ? row.retain_until.toISOString() : null;
  const assignedAdminId = splitNullableField<string>(row, 'assigned_admin_id');
  const createdAt =
    row.createdAt instanceof Date ? row.createdAt.toISOString() : null;
  const updatedAt =
    row.updatedAt instanceof Date ? row.updatedAt.toISOString() : null;

  const query = pgSql`INSERT INTO support_threads (
      id, channel, channel_user_id,
      gogocash_user_id, gogocash_user_id_kind, gogocash_user_id_is_null,
      linked_how, linked_how_is_null,
      status, last_inbound_at, last_inbound_at_text,
      messaging_window_ends_at,
      last_message_at, last_message_at_is_null,
      member_last_read_at, member_last_read_at_is_null,
      member_last_read_id, member_last_read_id_is_null,
      staff_last_read_at, staff_last_read_at_is_null,
      last_member_push_at, last_member_push_at_is_null,
      last_auto_ack_at, last_auto_ack_at_text, last_auto_ack_at_is_null,
      closed_at, closed_at_is_null,
      closed_by_admin_id, closed_by_admin_id_is_null,
      resolved_via, resolved_via_is_null,
      csat_score, csat_reason, csat_at, csat_is_null,
      support_blocked_until, support_blocked_until_is_null,
      support_block_reason, support_block_at, support_block_by_admin_id,
      support_block_by_label, support_block_present, support_block_is_null,
      staff_marked_unread, staff_marked_unread_is_null,
      staff_following, staff_following_is_null,
      staff_alerts_muted, staff_alerts_muted_is_null,
      retain_until,
      assigned_admin_id, assigned_admin_id_is_null,
      created_at, updated_at
    ) VALUES (
      ${id}, ${channel}, ${channelUserId},
      ${gogocashUserId}, ${gogocashUserIdKind}, ${gogocashUserIdIsNull},
      ${linkedHow.value}, ${linkedHow.isNull},
      ${status}, ${lastInboundAt}, ${lastInboundAtText},
      ${messagingWindowEndsAt},
      ${lastMessageAt.value}, ${lastMessageAt.isNull},
      ${memberLastReadAt.value}, ${memberLastReadAt.isNull},
      ${memberLastReadId.value}, ${memberLastReadId.isNull},
      ${staffLastReadAt.value}, ${staffLastReadAt.isNull},
      ${lastMemberPushAt.value}, ${lastMemberPushAt.isNull},
      ${lastAutoAckAt}, ${lastAutoAckAtText}, ${lastAutoAckAtIsNull},
      ${closedAt.value}, ${closedAt.isNull},
      ${closedByAdminId.value}, ${closedByAdminId.isNull},
      ${resolvedVia.value}, ${resolvedVia.isNull},
      ${csatScore}, ${csatReason}, ${csatAt}, ${csatIsNull},
      ${blockedUntil.value}, ${blockedUntil.isNull},
      ${blockReason}, ${blockAt}, ${blockByAdminId},
      ${blockByLabel}, ${blockPresent}, ${blockIsNull},
      ${staffUnread.value}, ${staffUnread.isNull},
      ${staffFollowing.value}, ${staffFollowing.isNull},
      ${staffMuted.value}, ${staffMuted.isNull},
      ${retainUntil},
      ${assignedAdminId.value}, ${assignedAdminId.isNull},
      ${createdAt}, ${updatedAt}
    )`.compile();
  await pool.query(query.text, query.values);
}

export async function seedMessageRow(
  pool: SchemaQueryPool,
  row: Record<string, unknown>,
): Promise<void> {
  const id = asHexId(row._id);
  const threadId = asHexId(row.thread_id);
  const channel = 'channel' in row ? (row.channel as string | null) : null;
  const providerMessageId =
    'provider_message_id' in row
      ? (row.provider_message_id as string | null)
      : null;
  const providerRetryKey =
    'provider_retry_key' in row
      ? (row.provider_retry_key as string | null)
      : null;
  const direction =
    'direction' in row ? (row.direction as string | null) : null;
  const body = 'body' in row ? (row.body as string | null) : null;

  const sentByAdminId = splitNullableField<string>(row, 'sent_by_admin_id');
  const kind = splitNullableField<string>(row, 'kind');
  const systemCode = splitNullableField<string>(row, 'system_code');
  const hasSystemVars = 'system_vars' in row && row.system_vars !== undefined;
  const systemVarsJson = hasSystemVars ? JSON.stringify(row.system_vars) : null;
  const topic = splitNullableField<string>(row, 'topic');

  let contextType: string | null = null;
  let contextRefId: string | null = null;
  let contextIsNull: boolean | null = null;
  let snapIsNull: boolean | null = null;
  let snapShopName: string | null = null;
  let snapShopNameIsNull: boolean | null = null;
  let snapStatus: string | null = null;
  let snapStatusIsNull: boolean | null = null;
  let snapAmountMinor: number | null = null;
  let snapAmountMinorIsNull: boolean | null = null;
  let snapCurrency: string | null = null;
  let snapCurrencyIsNull: boolean | null = null;
  let snapOccurredAt: string | null = null;
  let snapOccurredAtIsNull: boolean | null = null;

  if ('context' in row && row.context !== undefined) {
    if (row.context === null) {
      contextIsNull = true;
    } else {
      const ctx = row.context as Record<string, unknown>;
      contextType = String(ctx.type);
      contextRefId = asHexId(ctx.ref_id);
      if ('snapshot' in ctx && ctx.snapshot !== undefined) {
        if (ctx.snapshot === null) {
          snapIsNull = true;
        } else {
          const s = ctx.snapshot as Record<string, unknown>;
          const sn = splitNullableField<string>(s, 'shop_name');
          snapShopName = sn.value;
          snapShopNameIsNull = sn.isNull;
          const ss = splitNullableField<string>(s, 'source_status');
          snapStatus = ss.value;
          snapStatusIsNull = ss.isNull;
          const sa = splitNullableField<number>(s, 'amount_minor');
          snapAmountMinor = sa.value;
          snapAmountMinorIsNull = sa.isNull;
          const sc = splitNullableField<string>(s, 'currency');
          snapCurrency = sc.value;
          snapCurrencyIsNull = sc.isNull;
          const so = splitNullableField<string>(s, 'occurred_at', toIso);
          snapOccurredAt = so.value;
          snapOccurredAtIsNull = so.isNull;
        }
      }
    }
  }

  const outcome = splitNullableField<string>(row, 'outcome');
  const attachmentIds = splitNullableField<string[]>(row, 'attachment_ids');
  const senderDisplayName = splitNullableField<string>(
    row,
    'sender_display_name',
  );
  const deliveryKind = splitNullableField<string>(row, 'delivery_kind');
  const deliveryState = splitNullableField<string>(row, 'delivery_state');
  const createdAt = splitNullableField<string>(row, 'createdAt', toIso);
  const updatedAt =
    row.updatedAt instanceof Date ? row.updatedAt.toISOString() : null;

  const query = pgSql`INSERT INTO support_messages (
      id, thread_id, channel, provider_message_id, provider_retry_key,
      direction, body,
      sent_by_admin_id, sent_by_admin_id_is_null,
      kind, kind_is_null,
      system_code, system_code_is_null,
      system_vars,
      topic, topic_is_null,
      context_type, context_ref_id, context_is_null,
      snapshot_shop_name, snapshot_shop_name_is_null,
      snapshot_source_status, snapshot_source_status_is_null,
      snapshot_amount_minor, snapshot_amount_minor_is_null,
      snapshot_currency, snapshot_currency_is_null,
      snapshot_occurred_at, snapshot_occurred_at_is_null,
      snapshot_is_null,
      outcome, outcome_is_null,
      attachment_ids, attachment_ids_is_null,
      sender_display_name, sender_display_name_is_null,
      delivery_kind, delivery_kind_is_null,
      delivery_state, delivery_state_is_null,
      created_at, created_at_is_null, updated_at
    ) VALUES (
      ${id}, ${threadId}, ${channel}, ${providerMessageId}, ${providerRetryKey},
      ${direction}, ${body},
      ${sentByAdminId.value}, ${sentByAdminId.isNull},
      ${kind.value}, ${kind.isNull},
      ${systemCode.value}, ${systemCode.isNull},
      ${systemVarsJson}::jsonb,
      ${topic.value}, ${topic.isNull},
      ${contextType}, ${contextRefId}, ${contextIsNull},
      ${snapShopName}, ${snapShopNameIsNull},
      ${snapStatus}, ${snapStatusIsNull},
      ${snapAmountMinor}, ${snapAmountMinorIsNull},
      ${snapCurrency}, ${snapCurrencyIsNull},
      ${snapOccurredAt}, ${snapOccurredAtIsNull},
      ${snapIsNull},
      ${outcome.value}, ${outcome.isNull},
      ${attachmentIds.value}::text[], ${attachmentIds.isNull},
      ${senderDisplayName.value}, ${senderDisplayName.isNull},
      ${deliveryKind.value}, ${deliveryKind.isNull},
      ${deliveryState.value}, ${deliveryState.isNull},
      ${createdAt.value}, ${createdAt.isNull}, ${updatedAt}
    )`.compile();
  await pool.query(query.text, query.values);
}

export async function seedUserRow(
  pool: SchemaQueryPool,
  row: {
    _id: string;
    market?: string | null;
    locale?: unknown;
    username?: unknown;
  },
): Promise<void> {
  const id = asHexId(row._id);
  const market = row.market ?? null;
  const locale = typeof row.locale === 'string' ? row.locale : null;
  const username = typeof row.username === 'string' ? row.username : null;
  const query =
    pgSql`INSERT INTO users (id, id_firebase, market, locale, username)
    VALUES (${id}, ${id}, ${market}, ${locale}, ${username})`.compile();
  await pool.query(query.text, query.values);
}

export type ReadBackOptions = {
  idAsObjectId?: boolean;
  textLinkAsObject?: boolean;
  includeUpdatedAt?: boolean;
  nullMessagingWindow?: boolean;
};

export async function readAllThreadRows(
  pool: SchemaQueryPool,
  opts: ReadBackOptions = {},
): Promise<Array<Record<string, unknown>>> {
  const { rows } = await pool.query<Record<string, unknown>>(
    'SELECT * FROM support_threads ORDER BY id COLLATE "C" ASC',
  );
  return rows.map((row) => {
    const out: Record<string, unknown> = {
      _id: opts.idAsObjectId
        ? new Types.ObjectId(String(row.id))
        : String(row.id),
    };
    const set = (key: string, val: unknown, isNull?: unknown) => {
      if (val !== null && val !== undefined) out[key] = val;
      else if (isNull === true) out[key] = null;
    };
    set('channel', row.channel);
    set('channel_user_id', row.channel_user_id);

    if (row.gogocash_user_id !== null) {
      if (row.gogocash_user_id_kind === 'string') {
        out.gogocash_user_id = opts.textLinkAsObject
          ? { text: String(row.gogocash_user_id) }
          : String(row.gogocash_user_id);
      } else {
        out.gogocash_user_id = opts.idAsObjectId
          ? new Types.ObjectId(String(row.gogocash_user_id))
          : String(row.gogocash_user_id);
      }
    } else if (row.gogocash_user_id_is_null === true) {
      out.gogocash_user_id = null;
    }

    set('linked_how', row.linked_how, row.linked_how_is_null);
    set('status', row.status);
    if (row.last_inbound_at !== null) {
      out.last_inbound_at = row.last_inbound_at;
    } else if (row.last_inbound_at_text !== null) {
      out.last_inbound_at = row.last_inbound_at_text;
    }
    set('messaging_window_ends_at', row.messaging_window_ends_at);
    if (
      opts.nullMessagingWindow &&
      out.messaging_window_ends_at === undefined
    ) {
      out.messaging_window_ends_at = null;
    }
    // Notice messaging_window_ends_at has no _is_null marker in 0023, so when
    // status/channel are seeded as defaults in store/openMemberThread, caller
    // might expect null if explicit: handled in contract assertions or defaults.
    set('last_message_at', row.last_message_at, row.last_message_at_is_null);
    set(
      'member_last_read_at',
      row.member_last_read_at,
      row.member_last_read_at_is_null,
    );
    if (row.member_last_read_id !== null) {
      out.member_last_read_id = opts.idAsObjectId
        ? new Types.ObjectId(String(row.member_last_read_id))
        : String(row.member_last_read_id);
    } else if (row.member_last_read_id_is_null === true) {
      out.member_last_read_id = null;
    }
    set(
      'staff_last_read_at',
      row.staff_last_read_at,
      row.staff_last_read_at_is_null,
    );
    set(
      'last_member_push_at',
      row.last_member_push_at,
      row.last_member_push_at_is_null,
    );
    if (row.last_auto_ack_at !== null) {
      out.last_auto_ack_at = row.last_auto_ack_at;
    } else if (row.last_auto_ack_at_text !== null) {
      out.last_auto_ack_at = row.last_auto_ack_at_text;
    } else if (row.last_auto_ack_at_is_null === true) {
      out.last_auto_ack_at = null;
    }
    set('closed_at', row.closed_at, row.closed_at_is_null);
    set(
      'closed_by_admin_id',
      row.closed_by_admin_id,
      row.closed_by_admin_id_is_null,
    );
    set('resolved_via', row.resolved_via, row.resolved_via_is_null);
    if (row.csat_is_null === true) {
      out.csat = null;
    } else if (row.csat_score !== null) {
      out.csat = {
        score: row.csat_score,
        ...(row.csat_reason !== null ? { reason: row.csat_reason } : {}),
        at: row.csat_at,
      };
    }
    set(
      'support_blocked_until',
      row.support_blocked_until,
      row.support_blocked_until_is_null,
    );
    if (row.support_block_is_null === true) {
      out.support_block = null;
    } else if (row.support_block_present === true) {
      out.support_block = {
        ...(row.support_block_reason !== null
          ? { reason: row.support_block_reason }
          : {}),
        ...(row.support_block_at !== null ? { at: row.support_block_at } : {}),
        ...(row.support_block_by_admin_id !== null
          ? { by_admin_id: row.support_block_by_admin_id }
          : {}),
        ...(row.support_block_by_label !== null
          ? { by_label: row.support_block_by_label }
          : {}),
      };
    }
    set(
      'staff_marked_unread',
      row.staff_marked_unread,
      row.staff_marked_unread_is_null,
    );
    set('staff_following', row.staff_following, row.staff_following_is_null);
    set(
      'staff_alerts_muted',
      row.staff_alerts_muted,
      row.staff_alerts_muted_is_null,
    );
    set('retain_until', row.retain_until);
    set(
      'assigned_admin_id',
      row.assigned_admin_id,
      row.assigned_admin_id_is_null,
    );
    set('createdAt', row.created_at);
    if (opts.includeUpdatedAt !== false) {
      set('updatedAt', row.updated_at);
    }
    return out;
  });
}

export async function readAllMessageRows(
  pool: SchemaQueryPool,
  opts: ReadBackOptions = {},
): Promise<Array<Record<string, unknown>>> {
  const { rows } = await pool.query<Record<string, unknown>>(
    'SELECT *, jsonb_typeof(system_vars) AS system_vars_type FROM support_messages ORDER BY id COLLATE "C" ASC',
  );
  return rows.map((row) => {
    const out: Record<string, unknown> = {
      _id: opts.idAsObjectId
        ? new Types.ObjectId(String(row.id))
        : String(row.id),
    };
    const set = (key: string, val: unknown, isNull?: unknown) => {
      if (val !== null && val !== undefined) out[key] = val;
      else if (isNull === true) out[key] = null;
    };
    if (row.thread_id !== null) {
      out.thread_id = opts.idAsObjectId
        ? new Types.ObjectId(String(row.thread_id))
        : String(row.thread_id);
    }
    set('channel', row.channel);
    set('provider_message_id', row.provider_message_id);
    set('provider_retry_key', row.provider_retry_key);
    set('direction', row.direction);
    set('body', row.body);
    set('sent_by_admin_id', row.sent_by_admin_id, row.sent_by_admin_id_is_null);
    set('kind', row.kind, row.kind_is_null);
    set('system_code', row.system_code, row.system_code_is_null);
    if (row.system_vars_type === 'null') {
      out.system_vars = null;
    } else if (
      row.system_vars_type !== null &&
      row.system_vars !== undefined &&
      row.system_vars !== null
    ) {
      out.system_vars = row.system_vars;
    }
    set('topic', row.topic, row.topic_is_null);

    if (row.context_is_null === true) {
      out.context = null;
    } else if (row.context_type !== null && row.context_ref_id !== null) {
      const ctx: Record<string, unknown> = {
        type: row.context_type,
        ref_id: opts.idAsObjectId
          ? new Types.ObjectId(String(row.context_ref_id))
          : String(row.context_ref_id),
      };
      if (row.snapshot_is_null === true) {
        ctx.snapshot = null;
      } else {
        const snap: Record<string, unknown> = {};
        const addSnap = (k: string, val: unknown, isNull: unknown) => {
          if (val !== null && val !== undefined) snap[k] = val;
          else if (isNull === true) snap[k] = null;
        };
        addSnap(
          'shop_name',
          row.snapshot_shop_name,
          row.snapshot_shop_name_is_null,
        );
        addSnap(
          'source_status',
          row.snapshot_source_status,
          row.snapshot_source_status_is_null,
        );
        addSnap(
          'amount_minor',
          row.snapshot_amount_minor !== null
            ? Number(row.snapshot_amount_minor)
            : null,
          row.snapshot_amount_minor_is_null,
        );
        addSnap(
          'currency',
          row.snapshot_currency,
          row.snapshot_currency_is_null,
        );
        addSnap(
          'occurred_at',
          row.snapshot_occurred_at,
          row.snapshot_occurred_at_is_null,
        );
        if (Object.keys(snap).length > 0) {
          ctx.snapshot = snap;
        }
      }
      out.context = ctx;
    }

    set('outcome', row.outcome, row.outcome_is_null);
    set(
      'attachment_ids',
      row.attachment_ids ? [...(row.attachment_ids as string[])] : null,
      row.attachment_ids_is_null,
    );
    set(
      'sender_display_name',
      row.sender_display_name,
      row.sender_display_name_is_null,
    );
    set('delivery_kind', row.delivery_kind, row.delivery_kind_is_null);
    set('delivery_state', row.delivery_state, row.delivery_state_is_null);
    set('createdAt', row.created_at, row.created_at_is_null);
    if (opts.includeUpdatedAt !== false) {
      set('updatedAt', row.updated_at);
    }
    return out;
  });
}

export async function readAllUserRows(
  pool: SchemaQueryPool,
): Promise<Array<Record<string, unknown>>> {
  const { rows } = await pool.query<{
    id: string;
    market: string | null;
    locale: string | null;
    username: string | null;
  }>(
    'SELECT id, market, locale, username FROM users ORDER BY id COLLATE "C" ASC',
  );
  return rows.map((row) => ({
    _id: row.id,
    ...(row.market !== null ? { market: row.market } : {}),
    ...(row.locale !== null ? { locale: row.locale } : {}),
    ...(row.username !== null ? { username: row.username } : {}),
  }));
}

export async function withPgInsertTriggerRefusal<T>(
  pool: SchemaQueryPool,
  table: 'support_threads' | 'support_messages',
  whenSql: string,
  events: 'INSERT' | 'INSERT OR UPDATE',
  run: () => Promise<T>,
): Promise<T> {
  const fnName = `refuse_${table}_${randomBytes(3).toString('hex')}`;
  const trigName = `trg_${fnName}`;
  const tableIdent = pgRaw(table);
  await pool.query(`
    CREATE OR REPLACE FUNCTION ${fnName}() RETURNS trigger AS $$
    BEGIN
      IF (${whenSql}) THEN
        RAISE EXCEPTION 'validation refusal (%)' , TG_TABLE_NAME USING ERRCODE = '23514';
      END IF;
      RETURN NEW;
    END;
    $$ LANGUAGE plpgsql;

    CREATE TRIGGER ${trigName}
      BEFORE ${events} ON ${tableIdent.sqlText}
      FOR EACH ROW
      EXECUTE FUNCTION ${fnName}();
  `);
  try {
    return await run();
  } finally {
    await pool.query(`
      DROP TRIGGER IF EXISTS ${trigName} ON ${tableIdent.sqlText};
      DROP FUNCTION IF EXISTS ${fnName}();
    `);
  }
}
