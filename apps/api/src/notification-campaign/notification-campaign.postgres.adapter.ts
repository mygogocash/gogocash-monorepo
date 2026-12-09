import {
  CAMPAIGN_CATEGORIES,
  NOTIFICATION_CAMPAIGN_CHANNELS,
  NOTIFICATION_CAMPAIGN_STATUSES,
  type NotificationCampaignAudience,
  type NotificationCampaignScheduleReviewReason,
} from '@gogocash/contracts';
import { ObjectId } from 'mongodb';
import { Types } from 'mongoose';

import {
  pgJoin,
  pgRaw,
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
  type PgRawSql,
  type PgSqlFragment,
} from 'src/data-access/postgres/pg-sql';

import type { MemberCampaignProjection } from './campaign-inbox-rules';
import { normalizeAudienceValues } from './notification-campaign-audience';
import type { NotificationCampaignAudienceAuditReport } from './notification-campaign-audience-audit';
import {
  type CampaignApproval,
  type CampaignApprovalPin,
  type CampaignEdit,
  type CampaignExplicitSendStart,
  type CampaignRetraction,
  type CampaignSendBack,
  type CampaignSendStart,
  type CampaignSendStateRow,
  type CampaignSendWrite,
  type NewNotificationCampaign,
  NotificationCampaignPort,
  type NotificationCampaignCopyRow,
  type NotificationCampaignRow,
} from './notification-campaign.port';

const TABLE = 'notification_campaigns';
const USERS_TABLE = 'users';
const INDEX_MARKET_RECENT = 'notification_campaigns_market_recent';
const INDEX_SCHEDULE_DUE = 'notification_campaigns_schedule_due';
const UTC_FORMAT = 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"';

const STATUS_SET = new Set<string>(NOTIFICATION_CAMPAIGN_STATUSES);
const CHANNEL_SET = new Set<string>(NOTIFICATION_CAMPAIGN_CHANNELS);
const CATEGORY_SET = new Set<string>(CAMPAIGN_CATEGORIES);

function selectColumnsSql(alias?: string): PgRawSql {
  const p = alias ? `${alias}.` : '';
  return pgRaw(
    `${p}id, ${p}name, ${p}market, ${p}status, ${p}copy, ${p}audience, ${p}channels, ${p}path,
     to_char(${p}scheduled_at AT TIME ZONE 'UTC', '${UTC_FORMAT}') AS scheduled_at,
     ${p}scheduled_at_is_null,
     ${p}scheduled_recipient_count::text AS scheduled_recipient_count,
     ${p}schedule_actual_recipient_count::text AS schedule_actual_recipient_count,
     ${p}schedule_review_reason, ${p}schedule_lease_token,
     to_char(${p}schedule_lease_expires_at AT TIME ZONE 'UTC', '${UTC_FORMAT}') AS schedule_lease_expires_at,
     ${p}schedule_lease_expires_at_is_null,
     ${p}schedule_attempts::text AS schedule_attempts,
     ${p}send_token,
     to_char(${p}send_started_at AT TIME ZONE 'UTC', '${UTC_FORMAT}') AS send_started_at,
     ${p}send_started_at_is_null,
     to_char(${p}sent_at AT TIME ZONE 'UTC', '${UTC_FORMAT}') AS sent_at,
     ${p}sent_at_is_null,
     to_char(${p}cancelled_at AT TIME ZONE 'UTC', '${UTC_FORMAT}') AS cancelled_at,
     ${p}cancelled_at_is_null,
     ${p}recipient_count::text AS recipient_count,
     ${p}dispatched_count::text AS dispatched_count,
     ${p}sent_by, ${p}category,
     to_char(${p}expires_at AT TIME ZONE 'UTC', '${UTC_FORMAT}') AS expires_at,
     to_char(${p}retracted_at AT TIME ZONE 'UTC', '${UTC_FORMAT}') AS retracted_at,
     ${p}retracted_at_is_null,
     ${p}retracted_by, ${p}retract_reason, ${p}created_by, ${p}updated_by,
     ${p}approved_by,
     to_char(${p}approved_at AT TIME ZONE 'UTC', '${UTC_FORMAT}') AS approved_at,
     ${p}approved_content_hash,
     ${p}send_back_note, ${p}send_back_by,
     to_char(${p}send_back_at AT TIME ZONE 'UTC', '${UTC_FORMAT}') AS send_back_at,
     ${p}approval_required, ${p}audience_audit,
     to_char(${p}created_at AT TIME ZONE 'UTC', '${UTC_FORMAT}') AS created_at,
     to_char(${p}updated_at AT TIME ZONE 'UTC', '${UTC_FORMAT}') AS updated_at,
     ${p}version`,
  );
}

const ALL_COLUMNS = selectColumnsSql();
const ALIASED_COLUMNS = selectColumnsSql('c');

const MEMBER_VIEW_COLUMNS = pgRaw(
  `id, status, channels, category, copy, path,
   to_char(expires_at AT TIME ZONE 'UTC', '${UTC_FORMAT}') AS expires_at,
   to_char(retracted_at AT TIME ZONE 'UTC', '${UTC_FORMAT}') AS retracted_at,
   retracted_at_is_null`,
);

const SEND_STATE_COLUMNS = pgRaw(
  `id, status, send_token, market, copy, audience, channels, path, category,
   to_char(expires_at AT TIME ZONE 'UTC', '${UTC_FORMAT}') AS expires_at`,
);

type CampaignSqlRow = {
  id: string;
  name: string | null;
  market: string | null;
  status: string | null;
  copy: unknown;
  audience: unknown;
  channels: string[] | null;
  path: string | null;
  scheduled_at: string | null;
  scheduled_at_is_null: boolean | null;
  scheduled_recipient_count: string | null;
  schedule_actual_recipient_count: string | null;
  schedule_review_reason: string | null;
  schedule_lease_token: string | null;
  schedule_lease_expires_at: string | null;
  schedule_lease_expires_at_is_null: boolean | null;
  schedule_attempts: string | null;
  send_token: string | null;
  send_started_at: string | null;
  send_started_at_is_null: boolean | null;
  sent_at: string | null;
  sent_at_is_null: boolean | null;
  cancelled_at: string | null;
  cancelled_at_is_null: boolean | null;
  recipient_count: string | null;
  dispatched_count: string | null;
  sent_by: string | null;
  category: string | null;
  expires_at: string | null;
  retracted_at: string | null;
  retracted_at_is_null: boolean | null;
  retracted_by: string | null;
  retract_reason: string | null;
  created_by: string | null;
  updated_by: string | null;
  approved_by: string | null;
  approved_at: string | null;
  approved_content_hash: string | null;
  send_back_note: string | null;
  send_back_by: string | null;
  send_back_at: string | null;
  approval_required: boolean | null;
  audience_audit: unknown;
  created_at: string | null;
  updated_at: string | null;
  version: number | null;
};

type CopySqlRow = {
  id: string;
  category: string | null;
  copy: unknown;
};

type MemberViewSqlRow = {
  id: string;
  status: string | null;
  channels: string[] | null;
  category: string | null;
  copy: unknown;
  path: string | null;
  expires_at: string | null;
  retracted_at: string | null;
  retracted_at_is_null: boolean | null;
};

type SendStateSqlRow = {
  id: string;
  status: string | null;
  send_token: string | null;
  market: string | null;
  copy: unknown;
  audience: unknown;
  channels: string[] | null;
  path: string | null;
  category: string | null;
  expires_at: string | null;
};

function parseCounter(value: string | null): number | string | undefined {
  if (value === null) return undefined;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : value;
}

function setMarkedTime(
  out: Record<string, unknown>,
  key: string,
  value: string | null,
  isNull: boolean | null,
): void {
  if (value !== null) {
    out[key] = new Date(value);
  } else if (isNull === true) {
    out[key] = null;
  }
}

function setIfPresent(
  out: Record<string, unknown>,
  key: string,
  value: unknown,
): void {
  if (value !== null && value !== undefined) {
    out[key] = value;
  }
}

function reviveAudienceAudit(raw: unknown): unknown {
  if (raw === null || raw === undefined || typeof raw !== 'object') return raw;
  const record = raw as Record<string, unknown>;
  if (typeof record.audited_at === 'string') {
    const parsed = new Date(record.audited_at);
    if (!Number.isNaN(parsed.getTime())) {
      return { ...record, audited_at: parsed };
    }
  }
  return raw;
}

function toCampaignRow(row: CampaignSqlRow): NotificationCampaignRow {
  const out: Record<string, unknown> = {
    _id: new Types.ObjectId(row.id),
  };
  setIfPresent(out, 'name', row.name);
  setIfPresent(out, 'market', row.market);
  setIfPresent(out, 'status', row.status);
  setIfPresent(out, 'copy', row.copy);
  setIfPresent(out, 'audience', row.audience);
  setIfPresent(out, 'channels', row.channels);
  setIfPresent(out, 'path', row.path);

  setMarkedTime(
    out,
    'scheduled_at',
    row.scheduled_at,
    row.scheduled_at_is_null,
  );
  setIfPresent(
    out,
    'scheduled_recipient_count',
    parseCounter(row.scheduled_recipient_count),
  );
  setIfPresent(
    out,
    'schedule_actual_recipient_count',
    parseCounter(row.schedule_actual_recipient_count),
  );
  setIfPresent(out, 'schedule_review_reason', row.schedule_review_reason);
  setIfPresent(out, 'schedule_lease_token', row.schedule_lease_token);
  setMarkedTime(
    out,
    'schedule_lease_expires_at',
    row.schedule_lease_expires_at,
    row.schedule_lease_expires_at_is_null,
  );
  setIfPresent(out, 'schedule_attempts', parseCounter(row.schedule_attempts));
  setIfPresent(out, 'send_token', row.send_token);
  setMarkedTime(
    out,
    'send_started_at',
    row.send_started_at,
    row.send_started_at_is_null,
  );
  setMarkedTime(out, 'sent_at', row.sent_at, row.sent_at_is_null);
  setMarkedTime(
    out,
    'cancelled_at',
    row.cancelled_at,
    row.cancelled_at_is_null,
  );
  setIfPresent(out, 'recipient_count', parseCounter(row.recipient_count));
  setIfPresent(out, 'dispatched_count', parseCounter(row.dispatched_count));
  setIfPresent(out, 'sent_by', row.sent_by);
  setIfPresent(out, 'category', row.category);
  if (row.expires_at !== null) out.expires_at = new Date(row.expires_at);
  setMarkedTime(
    out,
    'retracted_at',
    row.retracted_at,
    row.retracted_at_is_null,
  );
  setIfPresent(out, 'retracted_by', row.retracted_by);
  setIfPresent(out, 'retract_reason', row.retract_reason);
  setIfPresent(out, 'created_by', row.created_by);
  setIfPresent(out, 'updated_by', row.updated_by);
  setIfPresent(out, 'approved_by', row.approved_by);
  if (row.approved_at !== null) out.approved_at = new Date(row.approved_at);
  setIfPresent(out, 'approved_content_hash', row.approved_content_hash);

  if (
    row.send_back_note !== null ||
    row.send_back_by !== null ||
    row.send_back_at !== null
  ) {
    const sendBack: Record<string, unknown> = {};
    if (row.send_back_note !== null) sendBack.note = row.send_back_note;
    if (row.send_back_by !== null) sendBack.by = row.send_back_by;
    if (row.send_back_at !== null) sendBack.at = new Date(row.send_back_at);
    out.send_back = sendBack;
  }

  setIfPresent(out, 'approval_required', row.approval_required);
  if (row.audience_audit !== null) {
    out.audience_audit = reviveAudienceAudit(row.audience_audit);
  }
  if (row.created_at !== null) out.createdAt = new Date(row.created_at);
  if (row.updated_at !== null) out.updatedAt = new Date(row.updated_at);
  if (row.version !== null) out.__v = row.version;

  return out as NotificationCampaignRow;
}

/**
 * Mirrors Mongoose's default `toObject({ minimize: true })` for mixed objects
 * (`copy`, `audience`): empty nested objects are stripped rather than stored.
 */
function minimizeValue(value: unknown): unknown {
  if (value === undefined) return undefined;
  if (value === null || typeof value !== 'object') return value;
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(minimizeValue);
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    const next = minimizeValue(v);
    if (next !== undefined) out[k] = next;
  }
  return Object.keys(out).length === 0 ? undefined : out;
}

function validationError(message: string): Error {
  const err = new Error(message);
  err.name = 'ValidationError';
  return err;
}

function validateCreateFields(fields: NewNotificationCampaign): {
  name: string;
  market: string;
  status: string;
  copyJson: string | null;
  audienceJson: string | null;
  channels: string[];
  path: string | null;
  scheduledAt: string | null;
  scheduledAtIsNull: boolean | null;
  approvalRequired: boolean;
  category: string | null;
  expiresAt: string | null;
  createdBy: string | null;
  updatedBy: string | null;
  scheduledRecipientCount: string | null;
} {
  if (typeof fields.name !== 'string' || fields.name.trim().length === 0) {
    throw validationError('Path `name` is required.');
  }
  if (typeof fields.market !== 'string' || fields.market.trim().length === 0) {
    throw validationError('Path `market` is required.');
  }
  const status = fields.status ?? 'draft';
  if (typeof status !== 'string' || !STATUS_SET.has(status)) {
    throw validationError(
      `\`${String(status)}\` is not a valid enum value for path \`status\`.`,
    );
  }
  const channels = fields.channels === undefined ? [] : fields.channels;
  if (
    !Array.isArray(channels) ||
    channels.some((c) => typeof c !== 'string' || !CHANNEL_SET.has(c))
  ) {
    throw validationError('Invalid channel in `channels`.');
  }
  if (
    fields.category !== undefined &&
    (typeof fields.category !== 'string' || !CATEGORY_SET.has(fields.category))
  ) {
    throw validationError('Invalid `category`.');
  }
  if (
    fields.scheduled_recipient_count !== undefined &&
    (typeof fields.scheduled_recipient_count !== 'number' ||
      !Number.isFinite(fields.scheduled_recipient_count) ||
      fields.scheduled_recipient_count < 0)
  ) {
    throw validationError('Invalid `scheduled_recipient_count`.');
  }
  const minimizedCopy = minimizeValue(fields.copy);
  const minimizedAudience = minimizeValue(fields.audience);
  const scheduledAt =
    fields.scheduled_at instanceof Date
      ? fields.scheduled_at.toISOString()
      : null;

  return {
    name: fields.name.trim(),
    market: fields.market.trim().toUpperCase(),
    status,
    copyJson:
      minimizedCopy === undefined ? null : JSON.stringify(minimizedCopy),
    audienceJson:
      minimizedAudience === undefined
        ? null
        : JSON.stringify(minimizedAudience),
    channels: [...channels],
    path: fields.path !== undefined ? String(fields.path).trim() : null,
    scheduledAt,
    scheduledAtIsNull: scheduledAt === null ? true : null,
    approvalRequired: Boolean(fields.approval_required),
    category: fields.category ?? null,
    expiresAt:
      fields.expires_at instanceof Date
        ? fields.expires_at.toISOString()
        : null,
    createdBy: fields.created_by ?? null,
    updatedBy: fields.updated_by ?? null,
    scheduledRecipientCount:
      fields.scheduled_recipient_count !== undefined
        ? String(fields.scheduled_recipient_count)
        : null,
  };
}

/**
 * `NotificationCampaignPort` on PostgreSQL via direct `pg` (`pg-sql.ts`),
 * against `0037_notification_campaigns.sql`. Honors the six `*_is_null`
 * markers to keep absent fields distinct from stored `null`, uses `exact_decimal`
 * (`::numeric` / `::text`) for `scheduled_recipient_count`, and leases due
 * schedules atomically with `FOR UPDATE SKIP LOCKED`.
 */
export class PostgresNotificationCampaignAdapter extends NotificationCampaignPort {
  private readonly db: PgQueryExecutor;
  private readonly table: PgRawSql;
  private readonly usersTable: PgRawSql;
  private readonly schemaName: string | undefined;

  constructor(connection: PgConnection, schema?: string) {
    super();
    this.db = toPgExecutor(connection);
    this.table = pgTable(TABLE, schema);
    this.usersTable = pgTable(USERS_TABLE, schema);
    this.schemaName = schema;
  }

  async ensureIndexes(): Promise<void> {
    await this.db.query(pgSql`SELECT id FROM ${this.table} LIMIT 1`);
    const existing =
      this.schemaName === undefined
        ? await this.db.query<{ indexname: string }>(pgSql`
            SELECT indexname FROM pg_indexes
            WHERE schemaname = current_schema() AND tablename = ${TABLE}
          `)
        : await this.db.query<{ indexname: string }>(pgSql`
            SELECT indexname FROM pg_indexes
            WHERE schemaname = ${this.schemaName} AND tablename = ${TABLE}
          `);
    const names = new Set(existing.map((r) => r.indexname));
    if (!names.has(INDEX_MARKET_RECENT)) {
      await this.db.execute(pgSql`
        CREATE INDEX IF NOT EXISTS ${pgRaw(INDEX_MARKET_RECENT)}
        ON ${this.table} (market, created_at DESC NULLS LAST)
      `);
    }
    if (!names.has(INDEX_SCHEDULE_DUE)) {
      await this.db.execute(pgSql`
        CREATE INDEX IF NOT EXISTS ${pgRaw(INDEX_SCHEDULE_DUE)}
        ON ${this.table} (status, scheduled_at, schedule_lease_expires_at)
      `);
    }
  }

  async listNewestInMarket(
    market: string,
    limit: number,
  ): Promise<NotificationCampaignRow[]> {
    const limitClause =
      Number.isFinite(limit) && limit > 0 ? pgSql`LIMIT ${limit}` : pgSql``;
    const rows = await this.db.query<CampaignSqlRow>(pgSql`
      SELECT ${ALL_COLUMNS}
      FROM ${this.table}
      WHERE market = ${market}
      ORDER BY created_at DESC NULLS LAST, id DESC
      ${limitClause}
    `);
    return rows.map(toCampaignRow);
  }

  async createCampaign(
    fields: NewNotificationCampaign,
  ): Promise<NotificationCampaignRow> {
    const input = validateCreateFields(fields);
    const id = new Types.ObjectId().toHexString();
    const now = new Date().toISOString();
    const row = await this.db.queryOne<CampaignSqlRow>(pgSql`
      INSERT INTO ${this.table} (
        id, name, market, status, copy, audience, channels, path,
        scheduled_at, scheduled_at_is_null,
        scheduled_recipient_count, schedule_attempts,
        send_started_at, send_started_at_is_null,
        sent_at, sent_at_is_null,
        cancelled_at, cancelled_at_is_null,
        recipient_count, dispatched_count,
        category, expires_at, created_by, updated_by,
        approval_required, created_at, updated_at, version
      ) VALUES (
        ${id},
        ${input.name},
        ${input.market},
        ${input.status},
        ${input.copyJson}::jsonb,
        ${input.audienceJson}::jsonb,
        ${input.channels}::text[],
        ${input.path},
        ${input.scheduledAt}::timestamptz,
        ${input.scheduledAtIsNull},
        ${input.scheduledRecipientCount}::numeric,
        0,
        NULL,
        true,
        NULL,
        true,
        NULL,
        true,
        0,
        0,
        ${input.category},
        ${input.expiresAt}::timestamptz,
        ${input.createdBy},
        ${input.updatedBy},
        ${input.approvalRequired},
        ${now}::timestamptz,
        ${now}::timestamptz,
        0
      )
      RETURNING ${ALL_COLUMNS}
    `);
    if (!row) throw new Error('notification campaign insert returned no row');
    return toCampaignRow(row);
  }

  async findInMarket(
    id: Types.ObjectId,
    market: string,
  ): Promise<NotificationCampaignRow | null> {
    const row = await this.db.queryOne<CampaignSqlRow>(pgSql`
      SELECT ${ALL_COLUMNS}
      FROM ${this.table}
      WHERE id = ${id.toHexString()} AND market = ${market}
    `);
    return row ? toCampaignRow(row) : null;
  }

  async listCopyByIds(
    ids: readonly Types.ObjectId[],
  ): Promise<NotificationCampaignCopyRow[]> {
    if (ids.length === 0) return [];
    const hexIds = ids.map((id) => id.toHexString());
    const rows = await this.db.query<CopySqlRow>(pgSql`
      SELECT id, category, copy
      FROM ${this.table}
      WHERE id = ANY(${hexIds}::text[])
    `);
    return rows.map((row) => {
      const out: NotificationCampaignCopyRow = {
        _id: new Types.ObjectId(row.id),
      };
      if (row.category !== null) out.category = row.category;
      if (row.copy !== null) {
        out.copy = row.copy as NotificationCampaignCopyRow['copy'];
      }
      return out;
    });
  }

  async listMemberViewByIds(
    ids: readonly Types.ObjectId[],
  ): Promise<MemberCampaignProjection[]> {
    if (ids.length === 0) return [];
    const hexIds = ids.map((id) => id.toHexString());
    const rows = await this.db.query<MemberViewSqlRow>(pgSql`
      SELECT ${MEMBER_VIEW_COLUMNS}
      FROM ${this.table}
      WHERE id = ANY(${hexIds}::text[])
    `);
    return rows.map((row) => {
      const out: Record<string, unknown> = {
        _id: new Types.ObjectId(row.id),
      };
      setIfPresent(out, 'status', row.status);
      setIfPresent(out, 'channels', row.channels);
      setIfPresent(out, 'category', row.category);
      setIfPresent(out, 'copy', row.copy);
      setIfPresent(out, 'path', row.path);
      if (row.expires_at !== null) out.expires_at = new Date(row.expires_at);
      setMarkedTime(
        out,
        'retracted_at',
        row.retracted_at,
        row.retracted_at_is_null,
      );
      return out as MemberCampaignProjection;
    });
  }

  async readSendState(
    id: Types.ObjectId,
  ): Promise<CampaignSendStateRow | null> {
    if (!id) return null;
    const row = await this.db.queryOne<SendStateSqlRow>(pgSql`
      SELECT ${SEND_STATE_COLUMNS}
      FROM ${this.table}
      WHERE id = ${id.toHexString()}
    `);
    if (!row) return null;
    const out: Record<string, unknown> = {
      _id: new Types.ObjectId(row.id),
    };
    setIfPresent(out, 'status', row.status);
    setIfPresent(out, 'send_token', row.send_token);
    setIfPresent(out, 'market', row.market);
    setIfPresent(out, 'copy', row.copy);
    setIfPresent(out, 'audience', row.audience);
    setIfPresent(out, 'channels', row.channels);
    setIfPresent(out, 'path', row.path);
    setIfPresent(out, 'category', row.category);
    if (row.expires_at !== null) out.expires_at = new Date(row.expires_at);
    return out as CampaignSendStateRow;
  }

  async addDispatched(id: Types.ObjectId, count: number): Promise<void> {
    const now = new Date().toISOString();
    await this.db.execute(pgSql`
      UPDATE ${this.table}
      SET dispatched_count = COALESCE(dispatched_count, 0) + ${count},
          updated_at = ${now}::timestamptz
      WHERE id = ${id.toHexString()}
    `);
  }

  async finishSending(
    id: Types.ObjectId,
    sendToken: string,
    at: Date,
  ): Promise<CampaignSendWrite> {
    const now = new Date().toISOString();
    const count = await this.db.execute(pgSql`
      UPDATE ${this.table}
      SET status = 'sent',
          sent_at = ${at.toISOString()}::timestamptz,
          sent_at_is_null = NULL,
          updated_at = ${now}::timestamptz
      WHERE id = ${id.toHexString()}
        AND status = 'sending'
        AND send_token = ${sendToken}
    `);
    return count === 1 ? 'applied' : 'lost';
  }

  async saveEdits(
    id: Types.ObjectId,
    market: string,
    fromStatuses: readonly string[],
    edit: CampaignEdit,
  ): Promise<NotificationCampaignRow | null> {
    const now = new Date().toISOString();
    const statuses = [...fromStatuses];
    const scheduledAt = edit.scheduled_at
      ? edit.scheduled_at.toISOString()
      : null;
    const scheduledAtIsNull = edit.scheduled_at === null ? true : null;
    const scheduledCount =
      edit.scheduled_recipient_count === undefined
        ? null
        : String(edit.scheduled_recipient_count);
    const category = edit.category ? edit.category : null;
    const expiresAt = edit.expires_at ? edit.expires_at.toISOString() : null;

    const sets: PgSqlFragment[] = [
      pgSql`name = ${edit.name}`,
      pgSql`copy = ${JSON.stringify(edit.copy)}::jsonb`,
      pgSql`audience = ${JSON.stringify(edit.audience)}::jsonb`,
      pgSql`channels = ${edit.channels}::text[]`,
      pgSql`path = ${edit.path}`,
      pgSql`status = ${edit.status}`,
      pgSql`scheduled_at = ${scheduledAt}::timestamptz`,
      pgSql`scheduled_at_is_null = ${scheduledAtIsNull}`,
      pgSql`scheduled_recipient_count = ${scheduledCount}::numeric`,
      pgSql`category = ${category}`,
      pgSql`expires_at = ${expiresAt}::timestamptz`,
      pgSql`approval_required = true`,
      pgSql`schedule_attempts = 0`,
      pgSql`approved_by = NULL`,
      pgSql`approved_at = NULL`,
      pgSql`approved_content_hash = NULL`,
      pgSql`send_back_note = NULL`,
      pgSql`send_back_by = NULL`,
      pgSql`send_back_at = NULL`,
      pgSql`schedule_actual_recipient_count = NULL`,
      pgSql`schedule_review_reason = NULL`,
      pgSql`schedule_lease_token = NULL`,
      pgSql`schedule_lease_expires_at = NULL`,
      pgSql`schedule_lease_expires_at_is_null = NULL`,
      pgSql`updated_at = ${now}::timestamptz`,
    ];
    if (edit.updated_by) {
      sets.push(pgSql`updated_by = ${edit.updated_by}`);
    }

    const row = await this.db.queryOne<CampaignSqlRow>(pgSql`
      UPDATE ${this.table}
      SET ${pgJoin(sets, ', ')}
      WHERE id = ${id.toHexString()}
        AND market = ${market}
        AND status = ANY(${statuses}::text[])
      RETURNING ${ALL_COLUMNS}
    `);
    return row ? toCampaignRow(row) : null;
  }

  async cancelUnsent(
    id: Types.ObjectId,
    market: string,
    fromStatuses: readonly string[],
    at: Date,
  ): Promise<NotificationCampaignRow | null> {
    const now = new Date().toISOString();
    const statuses = [...fromStatuses];
    const row = await this.db.queryOne<CampaignSqlRow>(pgSql`
      UPDATE ${this.table}
      SET status = 'cancelled',
          cancelled_at = ${at.toISOString()}::timestamptz,
          cancelled_at_is_null = NULL,
          approval_required = true,
          updated_at = ${now}::timestamptz
      WHERE id = ${id.toHexString()}
        AND market = ${market}
        AND status = ANY(${statuses}::text[])
      RETURNING ${ALL_COLUMNS}
    `);
    return row ? toCampaignRow(row) : null;
  }

  async cancelInFlight(
    id: Types.ObjectId,
    market: string,
    fromStatuses: readonly string[],
    at: Date,
  ): Promise<NotificationCampaignRow | null> {
    const now = new Date().toISOString();
    const statuses = [...fromStatuses];
    const row = await this.db.queryOne<CampaignSqlRow>(pgSql`
      UPDATE ${this.table}
      SET status = 'cancelled',
          cancelled_at = ${at.toISOString()}::timestamptz,
          cancelled_at_is_null = NULL,
          updated_at = ${now}::timestamptz
      WHERE id = ${id.toHexString()}
        AND market = ${market}
        AND status = ANY(${statuses}::text[])
      RETURNING ${ALL_COLUMNS}
    `);
    return row ? toCampaignRow(row) : null;
  }

  async approve(
    id: Types.ObjectId,
    market: string,
    fromStatuses: readonly string[],
    expectedUpdatedAt: Date | undefined,
    approval: CampaignApproval,
  ): Promise<NotificationCampaignRow | null> {
    const now = new Date().toISOString();
    const statuses = [...fromStatuses];
    const versionClause = expectedUpdatedAt
      ? pgSql`AND updated_at = ${expectedUpdatedAt.toISOString()}::timestamptz`
      : pgSql``;
    const row = await this.db.queryOne<CampaignSqlRow>(pgSql`
      UPDATE ${this.table}
      SET approved_by = ${approval.by},
          approved_at = ${approval.at.toISOString()}::timestamptz,
          approved_content_hash = ${approval.contentHash},
          send_back_note = NULL,
          send_back_by = NULL,
          send_back_at = NULL,
          updated_at = ${now}::timestamptz
      WHERE id = ${id.toHexString()}
        AND market = ${market}
        AND status = ANY(${statuses}::text[])
        ${versionClause}
      RETURNING ${ALL_COLUMNS}
    `);
    return row ? toCampaignRow(row) : null;
  }

  async sendBack(
    id: Types.ObjectId,
    market: string,
    fromStatuses: readonly string[],
    expectedUpdatedAt: Date | undefined,
    sendBack: CampaignSendBack,
  ): Promise<NotificationCampaignRow | null> {
    const now = new Date().toISOString();
    const statuses = [...fromStatuses];
    const versionClause = expectedUpdatedAt
      ? pgSql`AND updated_at = ${expectedUpdatedAt.toISOString()}::timestamptz`
      : pgSql``;
    const row = await this.db.queryOne<CampaignSqlRow>(pgSql`
      UPDATE ${this.table}
      SET status = 'draft',
          scheduled_at = NULL,
          scheduled_at_is_null = true,
          schedule_attempts = 0,
          send_back_note = ${sendBack.note},
          send_back_by = ${sendBack.by},
          send_back_at = ${sendBack.at.toISOString()}::timestamptz,
          approved_by = NULL,
          approved_at = NULL,
          approved_content_hash = NULL,
          scheduled_recipient_count = NULL,
          schedule_actual_recipient_count = NULL,
          schedule_review_reason = NULL,
          schedule_lease_token = NULL,
          schedule_lease_expires_at = NULL,
          schedule_lease_expires_at_is_null = NULL,
          updated_at = ${now}::timestamptz
      WHERE id = ${id.toHexString()}
        AND market = ${market}
        AND status = ANY(${statuses}::text[])
        ${versionClause}
      RETURNING ${ALL_COLUMNS}
    `);
    return row ? toCampaignRow(row) : null;
  }

  async retract(
    id: Types.ObjectId,
    market: string,
    retraction: CampaignRetraction,
  ): Promise<NotificationCampaignRow | null> {
    const now = new Date().toISOString();
    const row = await this.db.queryOne<CampaignSqlRow>(pgSql`
      UPDATE ${this.table}
      SET retracted_at = ${retraction.at.toISOString()}::timestamptz,
          retracted_at_is_null = NULL,
          retracted_by = ${retraction.by},
          retract_reason = ${retraction.reason},
          updated_at = ${now}::timestamptz
      WHERE id = ${id.toHexString()}
        AND market = ${market}
        AND status = 'sent'
        AND retracted_at IS NULL
      RETURNING ${ALL_COLUMNS}
    `);
    return row ? toCampaignRow(row) : null;
  }

  async claimForSend(
    id: Types.ObjectId,
    market: string,
    fromStatuses: readonly string[],
    expectedUpdatedAt: Date | undefined,
    pin: CampaignApprovalPin,
    start: CampaignExplicitSendStart,
  ): Promise<NotificationCampaignRow | null> {
    const now = new Date().toISOString();
    const statuses = [...fromStatuses];
    const versionClause = expectedUpdatedAt
      ? pgSql`AND updated_at = ${expectedUpdatedAt.toISOString()}::timestamptz`
      : pgSql``;
    const sentAt = start.sentAt ? start.sentAt.toISOString() : null;
    const sentAtIsNull = start.sentAt === null ? true : null;

    const sets: PgSqlFragment[] = [
      pgSql`status = ${start.status}`,
      pgSql`send_token = ${start.sendToken}`,
      pgSql`send_started_at = ${start.startedAt.toISOString()}::timestamptz`,
      pgSql`send_started_at_is_null = NULL`,
      pgSql`recipient_count = ${start.recipientCount}`,
      pgSql`dispatched_count = 0`,
      pgSql`sent_at = ${sentAt}::timestamptz`,
      pgSql`sent_at_is_null = ${sentAtIsNull}`,
      pgSql`cancelled_at = NULL`,
      pgSql`cancelled_at_is_null = true`,
      pgSql`approval_required = true`,
      pgSql`updated_at = ${now}::timestamptz`,
    ];
    if (start.sentBy) {
      sets.push(pgSql`sent_by = ${start.sentBy}`);
    }
    if (start.audit) {
      sets.push(pgSql`audience_audit = ${JSON.stringify(start.audit)}::jsonb`);
    }

    const row = await this.db.queryOne<CampaignSqlRow>(pgSql`
      UPDATE ${this.table}
      SET ${pgJoin(sets, ', ')}
      WHERE id = ${id.toHexString()}
        AND market = ${market}
        AND status = ANY(${statuses}::text[])
        ${versionClause}
        AND approved_by = ${pin.approvedBy}
        AND approved_content_hash = ${pin.approvedContentHash}
      RETURNING ${ALL_COLUMNS}
    `);
    return row ? toCampaignRow(row) : null;
  }

  async leaseDueSchedule(
    now: Date,
    leaseToken: string,
    leaseExpiresAt: Date,
  ): Promise<NotificationCampaignRow | null> {
    const writeNow = new Date().toISOString();
    const nowIso = now.toISOString();
    const row = await this.db.queryOne<CampaignSqlRow>(pgSql`
      WITH due AS (
        SELECT id
        FROM ${this.table}
        WHERE status = 'scheduled'
          AND scheduled_at <= ${nowIso}::timestamptz
          AND (
            schedule_lease_expires_at <= ${nowIso}::timestamptz
            OR (schedule_lease_expires_at IS NULL AND schedule_lease_expires_at_is_null IS NULL)
          )
        ORDER BY scheduled_at ASC, id ASC
        LIMIT 1
        FOR UPDATE SKIP LOCKED
      )
      UPDATE ${this.table} AS c
      SET schedule_lease_token = ${leaseToken},
          schedule_lease_expires_at = ${leaseExpiresAt.toISOString()}::timestamptz,
          schedule_lease_expires_at_is_null = NULL,
          schedule_attempts = COALESCE(c.schedule_attempts, 0) + 1,
          updated_at = ${writeNow}::timestamptz
      FROM due
      WHERE c.id = due.id
      RETURNING ${ALIASED_COLUMNS}
    `);
    return row ? toCampaignRow(row) : null;
  }

  async claimScheduledSend(
    id: Types.ObjectId,
    leaseToken: string,
    pin: CampaignApprovalPin,
    start: CampaignSendStart,
  ): Promise<NotificationCampaignRow | null> {
    const now = new Date().toISOString();
    const sentAt = start.sentAt ? start.sentAt.toISOString() : null;
    const sentAtIsNull = start.sentAt === null ? true : null;

    const sets: PgSqlFragment[] = [
      pgSql`status = ${start.status}`,
      pgSql`send_token = ${start.sendToken}`,
      pgSql`send_started_at = ${start.startedAt.toISOString()}::timestamptz`,
      pgSql`send_started_at_is_null = NULL`,
      pgSql`recipient_count = ${start.recipientCount}`,
      pgSql`dispatched_count = 0`,
      pgSql`sent_at = ${sentAt}::timestamptz`,
      pgSql`sent_at_is_null = ${sentAtIsNull}`,
      pgSql`approval_required = true`,
      pgSql`schedule_lease_token = NULL`,
      pgSql`schedule_lease_expires_at = NULL`,
      pgSql`schedule_lease_expires_at_is_null = NULL`,
      pgSql`updated_at = ${now}::timestamptz`,
    ];
    if (start.audit) {
      sets.push(pgSql`audience_audit = ${JSON.stringify(start.audit)}::jsonb`);
    }

    const row = await this.db.queryOne<CampaignSqlRow>(pgSql`
      UPDATE ${this.table}
      SET ${pgJoin(sets, ', ')}
      WHERE id = ${id.toHexString()}
        AND status = 'scheduled'
        AND schedule_lease_token = ${leaseToken}
        AND approved_by = ${pin.approvedBy}
        AND approved_content_hash = ${pin.approvedContentHash}
      RETURNING ${ALL_COLUMNS}
    `);
    return row ? toCampaignRow(row) : null;
  }

  async markSendNeedsReview(
    id: Types.ObjectId,
    sendToken: string,
    reason: NotificationCampaignScheduleReviewReason,
    actualRecipientCount: number,
  ): Promise<CampaignSendWrite> {
    const now = new Date().toISOString();
    const count = await this.db.execute(pgSql`
      UPDATE ${this.table}
      SET status = 'review_required',
          schedule_review_reason = ${reason},
          schedule_actual_recipient_count = ${actualRecipientCount},
          updated_at = ${now}::timestamptz
      WHERE id = ${id.toHexString()}
        AND status = 'sending'
        AND send_token = ${sendToken}
    `);
    return count === 1 ? 'applied' : 'lost';
  }

  async markScheduleNeedsReview(
    id: Types.ObjectId,
    leaseToken: string,
    reason: NotificationCampaignScheduleReviewReason,
    actualRecipientCount?: number,
  ): Promise<CampaignSendWrite> {
    const now = new Date().toISOString();
    const sets: PgSqlFragment[] = [
      pgSql`status = 'review_required'`,
      pgSql`schedule_review_reason = ${reason}`,
      pgSql`schedule_lease_token = NULL`,
      pgSql`schedule_lease_expires_at = NULL`,
      pgSql`schedule_lease_expires_at_is_null = NULL`,
      pgSql`updated_at = ${now}::timestamptz`,
    ];
    if (actualRecipientCount !== undefined) {
      sets.push(
        pgSql`schedule_actual_recipient_count = ${actualRecipientCount}`,
      );
    }
    const count = await this.db.execute(pgSql`
      UPDATE ${this.table}
      SET ${pgJoin(sets, ', ')}
      WHERE id = ${id.toHexString()}
        AND status = 'scheduled'
        AND schedule_lease_token = ${leaseToken}
    `);
    return count === 1 ? 'applied' : 'lost';
  }

  async auditAudience(
    campaignId: string,
  ): Promise<NotificationCampaignAudienceAuditReport | null> {
    if (!ObjectId.isValid(campaignId)) {
      throw new Error('campaign-id must be a Mongo ObjectId.');
    }
    const campaign = await this.db.queryOne<{
      market: string | null;
      audience: unknown;
    }>(pgSql`
      SELECT market, audience
      FROM ${this.table}
      WHERE id = ${new ObjectId(campaignId).toHexString()}
      LIMIT 1
    `);
    if (!campaign) throw new Error('Campaign not found.');

    const market = String(campaign.market ?? '');
    const audience = campaign.audience as
      NotificationCampaignAudience | undefined;
    const countries = normalizeAudienceValues(audience?.countries);
    const tiers = normalizeAudienceValues(audience?.membership_tiers, {
      uppercase: false,
    });
    const conditions: PgSqlFragment[] = [
      pgSql`u.market = ${market}`,
      pgSql`u.disabled IS DISTINCT FROM true`,
      pgSql`u.anonymized_at IS NULL`,
    ];
    if (countries.length > 0) {
      conditions.push(pgSql`u.country = ANY(${countries}::text[])`);
    }
    if (tiers.length > 0) {
      conditions.push(pgSql`u.membership_tier = ANY(${tiers}::text[])`);
    }
    const whereClause = pgJoin(conditions, ' AND ');

    const countRow = await this.db.queryOne<{ count: number }>(pgSql`
      SELECT COUNT(*)::int AS count
      FROM ${this.usersTable} AS u
      WHERE ${whereClause}
    `);
    const audienceCount = Number(countRow?.count ?? 0);

    type AuditGroup = { value: string; count: number };
    type AuditFacetRow = {
      cross_check_count: number;
      by_market: AuditGroup[] | null;
      by_country: AuditGroup[] | null;
      by_membership_tier: AuditGroup[] | null;
    };
    const facetRow = await this.db.queryOne<AuditFacetRow>(pgSql`
      WITH matched AS (
        SELECT u.market, u.country, u.membership_tier
        FROM ${this.usersTable} AS u
        WHERE ${whereClause}
      )
      SELECT
        (SELECT COUNT(*)::int FROM matched) AS cross_check_count,
        COALESCE((
          SELECT jsonb_agg(jsonb_build_object('value', v, 'count', c) ORDER BY v COLLATE "C" ASC)
          FROM (
            SELECT CASE WHEN market IS NOT NULL AND market <> '' THEN market ELSE '(unset)' END AS v,
                   COUNT(*)::int AS c
            FROM matched
            GROUP BY 1
          ) m
        ), '[]'::jsonb) AS by_market,
        COALESCE((
          SELECT jsonb_agg(jsonb_build_object('value', v, 'count', c) ORDER BY v COLLATE "C" ASC)
          FROM (
            SELECT CASE WHEN country IS NOT NULL AND country <> '' THEN country ELSE '(unset)' END AS v,
                   COUNT(*)::int AS c
            FROM matched
            GROUP BY 1
          ) co
        ), '[]'::jsonb) AS by_country,
        COALESCE((
          SELECT jsonb_agg(jsonb_build_object('value', v, 'count', c) ORDER BY v COLLATE "C" ASC)
          FROM (
            SELECT CASE WHEN membership_tier IS NOT NULL AND membership_tier <> '' THEN membership_tier ELSE '(unset)' END AS v,
                   COUNT(*)::int AS c
            FROM matched
            GROUP BY 1
          ) t
        ), '[]'::jsonb) AS by_membership_tier
    `);
    const crossCheckCount = Number(facetRow?.cross_check_count ?? 0);

    return {
      audience_count: audienceCount,
      cross_check_count: crossCheckCount,
      counts_match: audienceCount === crossCheckCount,
      by_market: (facetRow?.by_market ?? []).map((row) => ({
        value: row.value,
        count: Number(row.count),
      })),
      by_country: (facetRow?.by_country ?? []).map((row) => ({
        value: row.value,
        count: Number(row.count),
      })),
      by_membership_tier: (facetRow?.by_membership_tier ?? []).map((row) => ({
        value: row.value,
        count: Number(row.count),
      })),
    };
  }
}
