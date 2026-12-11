import { randomBytes } from 'node:crypto';

import { NotFoundException } from '@nestjs/common';
import type { Types } from 'mongoose';

import {
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
} from 'src/data-access/postgres/pg-sql';

import {
  PartnerPort,
  type PartnerChainClaimResult,
  type PartnerReceiptInsertResult,
} from './partner.port';
import type { PartnerCredentialEnv } from './schemas/partner-credential.schema';

const PARTNER_APPS_TABLE = pgTable('partner_apps');
const PARTNER_CREDENTIALS_TABLE = pgTable('partner_credentials');
const PARTNER_EVENT_RECEIPTS_TABLE = pgTable('partner_event_receipts');
const PARTNER_CB_EVENTS_TABLE = pgTable('partner_circuit_breaker_events');
const PARTNER_CHAIN_CLAIMS_TABLE = pgTable('partner_chain_claims');

const OBJECT_ID_HEX_REGEX = /^[0-9a-fA-F]{24}$/;
const UNIQUE_VIOLATION_SQLSTATE = '23505';

function newHexId(): string {
  return randomBytes(12).toString('hex');
}

function parseHexId(id: Types.ObjectId | string, label: string): string {
  const text = typeof id === 'string' ? id : id.toHexString();
  if (!OBJECT_ID_HEX_REGEX.test(text)) {
    throw new Error(`${label} must be a 24-character hex id.`);
  }
  return text.toLowerCase();
}

function isPgUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === UNIQUE_VIOLATION_SQLSTATE
  );
}

function toUtcDate(value: unknown, label: string): Date {
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) {
      throw new Error(`${label} must be a valid date.`);
    }
    return value;
  }
  if (typeof value === 'string') {
    const parsed = new Date(value);
    if (!Number.isNaN(parsed.getTime())) return parsed;
  }
  throw new Error(`${label} must be a valid date.`);
}

function toNullableUtcDate(value: unknown, label: string): Date | null {
  if (value === null || value === undefined) return null;
  return toUtcDate(value, label);
}

function toDecimalString(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new Error('decimal value must be finite');
    }
    return String(value);
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;
    return trimmed;
  }
  throw new Error('invalid decimal value');
}

function fromDecimalText(value: string | null): number | null {
  if (value === null) return null;
  return Number(value);
}

type PartnerAppPgRow = {
  id: string;
  partner_key: string;
  status: string;
  display_name: string;
  identity: Record<string, unknown>;
  auth_mode: string;
  actions: unknown[];
  chain_config: Record<string, unknown> | null;
  ingest_limits: Record<string, unknown>;
  deeplink_key: string;
  daily_point_cap_text: string | null;
  config_revision: number;
  created_at: Date | string | null;
  updated_at: Date | string | null;
};

const APP_SELECT_COLUMNS = pgSql`id, partner_key, status, display_name,
  identity, auth_mode, actions, chain_config, ingest_limits,
  deeplink_key, daily_point_cap::text AS daily_point_cap_text,
  config_revision, created_at, updated_at`;

function toAppRow(row: PartnerAppPgRow): Record<string, unknown> {
  return {
    _id: row.id,
    partner_key: row.partner_key,
    status: row.status,
    display_name: row.display_name,
    identity: { ...row.identity },
    auth_mode: row.auth_mode,
    actions: Array.isArray(row.actions) ? [...row.actions] : [],
    chain_config: row.chain_config ? { ...row.chain_config } : null,
    ingest_limits: { ...row.ingest_limits },
    deeplink_key: row.deeplink_key,
    daily_point_cap: fromDecimalText(row.daily_point_cap_text),
    config_revision: Number(row.config_revision),
    ...(row.created_at !== null
      ? { createdAt: toUtcDate(row.created_at, 'created_at') }
      : {}),
    ...(row.updated_at !== null
      ? { updatedAt: toUtcDate(row.updated_at, 'updated_at') }
      : {}),
  };
}

function normalizePartnerActions(raw: unknown): unknown[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((item) => {
    const action = (item ?? {}) as Record<string, unknown>;
    return {
      ...action,
      action_key: String(action.action_key ?? '').trim(),
      rank_bearing:
        typeof action.rank_bearing === 'boolean' ? action.rank_bearing : false,
      settlement_hold_hours:
        typeof action.settlement_hold_hours === 'number'
          ? action.settlement_hold_hours
          : 0,
      per_user_cap: action.per_user_cap ?? null,
      enabled: typeof action.enabled === 'boolean' ? action.enabled : true,
    };
  });
}

function normalizeIngestLimits(raw: unknown): Record<string, unknown> {
  const limits = (raw ?? {}) as Record<string, unknown>;
  return {
    max_batch: typeof limits.max_batch === 'number' ? limits.max_batch : 100,
    max_body_bytes:
      typeof limits.max_body_bytes === 'number'
        ? limits.max_body_bytes
        : 262_144,
    replay_window_hours:
      typeof limits.replay_window_hours === 'number'
        ? limits.replay_window_hours
        : 24,
  };
}

function normalizeChainConfig(raw: unknown): Record<string, unknown> | null {
  if (raw === null || raw === undefined) return null;
  const cfg = raw as Record<string, unknown>;
  return {
    chain_id: Number(cfg.chain_id),
    confirmations:
      typeof cfg.confirmations === 'number' ? cfg.confirmations : 1,
    token_allowlist: Array.isArray(cfg.token_allowlist)
      ? cfg.token_allowlist.map((token) => String(token))
      : [],
  };
}

type CredentialPgRow = {
  id: string;
  partner_key: string;
  credential_id: string;
  env: string;
  secret_hash?: string;
  secret_salt?: string;
  hmac_secret_encrypted?: string | null;
  status: string;
  last_used_at: Date | string | null;
  created_at: Date | string | null;
};

function toCredentialRow(
  row: CredentialPgRow,
  includeSecrets: boolean,
): Record<string, unknown> {
  return {
    _id: row.id,
    partner_key: row.partner_key,
    credential_id: row.credential_id,
    env: row.env,
    ...(includeSecrets
      ? {
          secret_hash: row.secret_hash,
          secret_salt: row.secret_salt,
          hmac_secret_encrypted: row.hmac_secret_encrypted ?? null,
        }
      : {}),
    status: row.status,
    last_used_at: toNullableUtcDate(row.last_used_at, 'last_used_at'),
    ...(row.created_at !== null
      ? { created_at: toUtcDate(row.created_at, 'created_at') }
      : {}),
  };
}

type ReceiptPgRow = {
  id: string;
  partner_key: string;
  credential_env: string;
  event_id: string;
  action_key: string;
  outcome: string;
  quarantine_reason: string | null;
  rejection_code: string | null;
  rejection_message: string | null;
  user_id: string | null;
  identity_provider: string | null;
  external_user_id: string | null;
  occurred_at: Date | string | null;
  amount_minor_text: string | null;
  tx_hash: string | null;
  log_index: number | null;
  chain_id: number | null;
  config_revision: number;
  created_at: Date | string | null;
  updated_at: Date | string | null;
};

const RECEIPT_SELECT_COLUMNS = pgSql`id, partner_key, credential_env, event_id,
  action_key, outcome, quarantine_reason, rejection_code, rejection_message,
  user_id, identity_provider, external_user_id, occurred_at,
  amount_minor::text AS amount_minor_text,
  tx_hash, log_index, chain_id, config_revision, created_at, updated_at`;

function toReceiptRow(row: ReceiptPgRow): Record<string, unknown> {
  return {
    _id: row.id,
    partner_key: row.partner_key,
    credential_env: row.credential_env,
    event_id: row.event_id,
    action_key: row.action_key,
    outcome: row.outcome,
    quarantine_reason: row.quarantine_reason,
    rejection_code: row.rejection_code,
    rejection_message: row.rejection_message,
    user_id: row.user_id,
    identity_provider: row.identity_provider,
    external_user_id: row.external_user_id,
    occurred_at: toNullableUtcDate(row.occurred_at, 'occurred_at'),
    amount_minor: fromDecimalText(row.amount_minor_text),
    tx_hash: row.tx_hash,
    log_index: row.log_index,
    chain_id: row.chain_id,
    config_revision: Number(row.config_revision),
    ...(row.created_at !== null
      ? { createdAt: toUtcDate(row.created_at, 'created_at') }
      : {}),
    ...(row.updated_at !== null
      ? { updatedAt: toUtcDate(row.updated_at, 'updated_at') }
      : {}),
  };
}

type BreakerPgRow = {
  id: string;
  partner_key: string;
  action_key: string | null;
  reason: string;
  day_utc: string | null;
  attempted_points_text: string;
  cap_points_text: string | null;
  detail: string | null;
  created_at: Date | string | null;
};

function toBreakerRow(row: BreakerPgRow): Record<string, unknown> {
  return {
    _id: row.id,
    partner_key: row.partner_key,
    action_key: row.action_key,
    reason: row.reason,
    day_utc: row.day_utc,
    attempted_points: Number(row.attempted_points_text),
    cap_points: fromDecimalText(row.cap_points_text),
    detail: row.detail,
    ...(row.created_at !== null
      ? { created_at: toUtcDate(row.created_at, 'created_at') }
      : {}),
  };
}

/**
 * Direct-`pg` `PartnerPort` adapter backed by `partner_apps`,
 * `partner_credentials`, `partner_event_receipts`,
 * `partner_circuit_breaker_events`, and `partner_chain_claims`
 * (`migrations/0049_auth_partner_and_pdpa_tables.sql`).
 */
export class PostgresPartnerAdapter extends PartnerPort {
  private readonly pg: PgQueryExecutor;

  constructor(connection: PgConnection) {
    super();
    this.pg = toPgExecutor(connection);
  }

  async listPartnerApps(): Promise<Record<string, unknown>[]> {
    const rows = await this.pg.query<PartnerAppPgRow>(
      pgSql`SELECT ${APP_SELECT_COLUMNS}
        FROM ${PARTNER_APPS_TABLE}
        ORDER BY partner_key COLLATE "C" ASC`,
    );
    return rows.map(toAppRow);
  }

  async findPartnerAppByKey(
    partnerKey: string,
  ): Promise<Record<string, unknown> | null> {
    const row = await this.pg.queryOne<PartnerAppPgRow>(
      pgSql`SELECT ${APP_SELECT_COLUMNS}
        FROM ${PARTNER_APPS_TABLE}
        WHERE partner_key = ${partnerKey}
        LIMIT 1`,
    );
    return row ? toAppRow(row) : null;
  }

  async mutateAndSavePartnerApp(
    partnerKey: string,
    mutate: (doc: Record<string, unknown>) => void,
  ): Promise<Record<string, unknown>> {
    const existing = await this.pg.queryOne<PartnerAppPgRow>(
      pgSql`SELECT ${APP_SELECT_COLUMNS}
        FROM ${PARTNER_APPS_TABLE}
        WHERE partner_key = ${partnerKey}
        LIMIT 1`,
    );
    if (!existing) {
      throw new NotFoundException(`Partner "${partnerKey}" not found.`);
    }

    const writable = toAppRow(existing);
    mutate(writable);

    const nextKey = String(writable.partner_key ?? existing.partner_key)
      .trim()
      .toLowerCase();
    const status = String(writable.status ?? existing.status);
    const displayName = String(
      writable.display_name ?? existing.display_name,
    ).trim();
    const identityJson = JSON.stringify(
      writable.identity ?? existing.identity ?? { primary: 'wallet_address' },
    );
    const authMode = String(
      writable.auth_mode ?? existing.auth_mode ?? 'hmac',
    ).trim();
    const actionsJson = JSON.stringify(
      normalizePartnerActions(writable.actions),
    );
    const chainConfig = normalizeChainConfig(writable.chain_config);
    const chainConfigJson = chainConfig ? JSON.stringify(chainConfig) : null;
    const limitsJson = JSON.stringify(
      normalizeIngestLimits(writable.ingest_limits),
    );
    const deeplinkKey = String(
      writable.deeplink_key ?? existing.deeplink_key,
    ).trim();
    const capText = toDecimalString(writable.daily_point_cap);
    const configRevision = Number(
      writable.config_revision ?? existing.config_revision ?? 0,
    );
    const updatedIso = new Date().toISOString();

    const saved = await this.pg.queryOne<PartnerAppPgRow>(
      pgSql`UPDATE ${PARTNER_APPS_TABLE}
        SET partner_key = ${nextKey},
            status = ${status},
            display_name = ${displayName},
            identity = ${identityJson}::jsonb,
            auth_mode = ${authMode},
            actions = ${actionsJson}::jsonb,
            chain_config = ${chainConfigJson}::jsonb,
            ingest_limits = ${limitsJson}::jsonb,
            deeplink_key = ${deeplinkKey},
            daily_point_cap = ${capText}::numeric,
            config_revision = ${configRevision},
            updated_at = ${updatedIso}
        WHERE id = ${existing.id}
        RETURNING ${APP_SELECT_COLUMNS}`,
    );
    if (!saved) {
      throw new NotFoundException(`Partner "${partnerKey}" not found.`);
    }
    return toAppRow(saved);
  }

  async createPartnerApp(
    doc: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const id = doc._id ? parseHexId(doc._id as string, '_id') : newHexId();
    const partnerKey = String(doc.partner_key ?? '')
      .trim()
      .toLowerCase();
    const status = String(doc.status ?? 'draft');
    const displayName = String(doc.display_name ?? '').trim();
    const identityJson = JSON.stringify(doc.identity ?? {});
    const authMode = String(doc.auth_mode ?? 'hmac').trim();
    const actionsJson = JSON.stringify(normalizePartnerActions(doc.actions));
    const chainConfig = normalizeChainConfig(doc.chain_config);
    const chainConfigJson = chainConfig ? JSON.stringify(chainConfig) : null;
    const limitsJson = JSON.stringify(normalizeIngestLimits(doc.ingest_limits));
    const deeplinkKey = String(doc.deeplink_key ?? '').trim();
    const capText = toDecimalString(doc.daily_point_cap);
    const configRevision = Number(doc.config_revision ?? 0);
    const nowIso = new Date().toISOString();
    const createdIso =
      doc.createdAt instanceof Date ? doc.createdAt.toISOString() : nowIso;
    const updatedIso =
      doc.updatedAt instanceof Date ? doc.updatedAt.toISOString() : nowIso;

    const inserted = await this.pg.queryOne<PartnerAppPgRow>(
      pgSql`INSERT INTO ${PARTNER_APPS_TABLE} (
          id, partner_key, status, display_name, identity, auth_mode,
          actions, chain_config, ingest_limits, deeplink_key,
          daily_point_cap, config_revision, created_at, updated_at
        )
        VALUES (
          ${id}, ${partnerKey}, ${status}, ${displayName},
          ${identityJson}::jsonb, ${authMode}, ${actionsJson}::jsonb,
          ${chainConfigJson}::jsonb, ${limitsJson}::jsonb, ${deeplinkKey},
          ${capText}::numeric, ${configRevision}, ${createdIso}, ${updatedIso}
        )
        RETURNING ${APP_SELECT_COLUMNS}`,
    );
    return toAppRow(inserted!);
  }

  async updatePartnerAppSeedOwnedFields(
    partnerKey: string,
    set: Record<string, unknown>,
  ): Promise<Record<string, unknown> | null> {
    const existing = await this.pg.queryOne<PartnerAppPgRow>(
      pgSql`SELECT ${APP_SELECT_COLUMNS}
        FROM ${PARTNER_APPS_TABLE}
        WHERE partner_key = ${partnerKey}
        LIMIT 1`,
    );
    if (!existing) return null;

    const nextDisplayName =
      'display_name' in set
        ? String(set.display_name ?? '').trim()
        : existing.display_name;
    const nextStatus =
      'status' in set ? String(set.status ?? '') : existing.status;
    const nextIdentity =
      'identity' in set
        ? JSON.stringify(set.identity)
        : JSON.stringify(existing.identity);
    const nextAuthMode =
      'auth_mode' in set
        ? String(set.auth_mode ?? '').trim()
        : existing.auth_mode;
    const nextActions =
      'actions' in set
        ? JSON.stringify(normalizePartnerActions(set.actions))
        : JSON.stringify(existing.actions);
    const nextChainConfig =
      'chain_config' in set
        ? (() => {
            const cfg = normalizeChainConfig(set.chain_config);
            return cfg ? JSON.stringify(cfg) : null;
          })()
        : existing.chain_config
          ? JSON.stringify(existing.chain_config)
          : null;
    const nextLimits =
      'ingest_limits' in set
        ? JSON.stringify(normalizeIngestLimits(set.ingest_limits))
        : JSON.stringify(existing.ingest_limits);
    const nextDeeplink =
      'deeplink_key' in set
        ? String(set.deeplink_key ?? '').trim()
        : existing.deeplink_key;
    const nextCapText =
      'daily_point_cap' in set
        ? toDecimalString(set.daily_point_cap)
        : existing.daily_point_cap_text;
    const nextConfigRevision =
      'config_revision' in set
        ? Number(set.config_revision)
        : Number(existing.config_revision);
    const updatedIso = new Date().toISOString();

    const updated = await this.pg.queryOne<PartnerAppPgRow>(
      pgSql`UPDATE ${PARTNER_APPS_TABLE}
        SET status = ${nextStatus},
            display_name = ${nextDisplayName},
            identity = ${nextIdentity}::jsonb,
            auth_mode = ${nextAuthMode},
            actions = ${nextActions}::jsonb,
            chain_config = ${nextChainConfig}::jsonb,
            ingest_limits = ${nextLimits}::jsonb,
            deeplink_key = ${nextDeeplink},
            daily_point_cap = ${nextCapText}::numeric,
            config_revision = ${nextConfigRevision},
            updated_at = ${updatedIso}
        WHERE partner_key = ${partnerKey}
        RETURNING ${APP_SELECT_COLUMNS}`,
    );
    return updated ? toAppRow(updated) : null;
  }

  async listPartnerCredentials(filter: {
    partner_key: string;
    env?: PartnerCredentialEnv;
  }): Promise<Record<string, unknown>[]> {
    const envClause = filter.env ? pgSql`AND env = ${filter.env}` : pgSql``;
    const rows = await this.pg.query<CredentialPgRow>(
      pgSql`SELECT id, partner_key, credential_id, env, status,
               last_used_at, created_at
        FROM ${PARTNER_CREDENTIALS_TABLE}
        WHERE partner_key = ${filter.partner_key}
          ${envClause}
        ORDER BY created_at DESC NULLS LAST, id COLLATE "C" DESC`,
    );
    return rows.map((row) => toCredentialRow(row, false));
  }

  async countActivePartnerCredentials(
    partnerKey: string,
    env: PartnerCredentialEnv,
  ): Promise<number> {
    const row = await this.pg.queryOne<{ count: number }>(
      pgSql`SELECT COUNT(*)::int AS count
        FROM ${PARTNER_CREDENTIALS_TABLE}
        WHERE partner_key = ${partnerKey}
          AND env = ${env}
          AND status = 'active'`,
    );
    return Number(row?.count ?? 0);
  }

  async createPartnerCredential(
    doc: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const id = doc._id ? parseHexId(doc._id as string, '_id') : newHexId();
    const partnerKey = String(doc.partner_key ?? '')
      .trim()
      .toLowerCase();
    const credentialId = String(doc.credential_id ?? '').trim();
    const env = String(doc.env ?? '');
    const secretHash = String(doc.secret_hash ?? '');
    const secretSalt = String(doc.secret_salt ?? '');
    const hmacEncrypted =
      typeof doc.hmac_secret_encrypted === 'string'
        ? doc.hmac_secret_encrypted
        : null;
    const status = String(doc.status ?? 'active');
    const lastUsedIso =
      doc.last_used_at instanceof Date ? doc.last_used_at.toISOString() : null;
    const createdIso =
      doc.created_at instanceof Date
        ? doc.created_at.toISOString()
        : new Date().toISOString();

    const row = await this.pg.queryOne<CredentialPgRow>(
      pgSql`INSERT INTO ${PARTNER_CREDENTIALS_TABLE} (
          id, partner_key, credential_id, env, secret_hash, secret_salt,
          hmac_secret_encrypted, status, last_used_at, created_at
        )
        VALUES (
          ${id}, ${partnerKey}, ${credentialId}, ${env},
          ${secretHash}, ${secretSalt}, ${hmacEncrypted},
          ${status}, ${lastUsedIso}, ${createdIso}
        )
        RETURNING id, partner_key, credential_id, env, secret_hash,
                  secret_salt, hmac_secret_encrypted, status, last_used_at,
                  created_at`,
    );
    return toCredentialRow(row!, true);
  }

  async findPartnerCredentialForVerify(
    credentialId: string,
  ): Promise<Record<string, unknown> | null> {
    const row = await this.pg.queryOne<CredentialPgRow>(
      pgSql`SELECT id, partner_key, credential_id, env, secret_hash,
               secret_salt, hmac_secret_encrypted, status, last_used_at,
               created_at
        FROM ${PARTNER_CREDENTIALS_TABLE}
        WHERE credential_id = ${credentialId}
        LIMIT 1`,
    );
    return row ? toCredentialRow(row, true) : null;
  }

  async touchPartnerCredentialLastUsed(
    credentialId: string,
    at: Date,
  ): Promise<void> {
    await this.pg.execute(
      pgSql`UPDATE ${PARTNER_CREDENTIALS_TABLE}
        SET last_used_at = ${at.toISOString()}
        WHERE credential_id = ${credentialId}`,
    );
  }

  async revokePartnerCredential(
    partnerKey: string,
    credentialId: string,
  ): Promise<Record<string, unknown>> {
    const updated = await this.pg.queryOne<CredentialPgRow>(
      pgSql`UPDATE ${PARTNER_CREDENTIALS_TABLE}
        SET status = 'revoked'
        WHERE partner_key = ${partnerKey}
          AND credential_id = ${credentialId}
        RETURNING id, partner_key, credential_id, env, status,
                  last_used_at, created_at`,
    );
    if (!updated) {
      throw new NotFoundException(
        `Credential "${credentialId}" not found for partner "${partnerKey}".`,
      );
    }
    return toCredentialRow(updated, false);
  }

  async findPartnerReceiptByEvent(
    partnerKey: string,
    eventId: string,
  ): Promise<Record<string, unknown> | null> {
    const row = await this.pg.queryOne<ReceiptPgRow>(
      pgSql`SELECT ${RECEIPT_SELECT_COLUMNS}
        FROM ${PARTNER_EVENT_RECEIPTS_TABLE}
        WHERE partner_key = ${partnerKey}
          AND event_id = ${eventId}
        LIMIT 1`,
    );
    return row ? toReceiptRow(row) : null;
  }

  async countAcceptedLivePartnerReceiptsSince(
    partnerKey: string,
    startOfUtcDay: Date,
  ): Promise<number> {
    const normalizedKey = partnerKey.trim().toLowerCase();
    const row = await this.pg.queryOne<{ count: number }>(
      pgSql`SELECT COUNT(*)::int AS count
        FROM ${PARTNER_EVENT_RECEIPTS_TABLE}
        WHERE partner_key = ${normalizedKey}
          AND credential_env = 'live'
          AND outcome = 'accepted'
          AND created_at >= ${startOfUtcDay.toISOString()}`,
    );
    return Number(row?.count ?? 0);
  }

  async insertPartnerEventReceipt(
    doc: Record<string, unknown>,
  ): Promise<PartnerReceiptInsertResult> {
    const id = doc._id ? parseHexId(doc._id as string, '_id') : newHexId();
    const partnerKey = String(doc.partner_key ?? '')
      .trim()
      .toLowerCase();
    const credentialEnv = String(doc.credential_env ?? '');
    const eventId = String(doc.event_id ?? '').trim();
    const actionKey = String(doc.action_key ?? '').trim();
    const outcome = String(doc.outcome ?? '');
    const quarantineReason =
      typeof doc.quarantine_reason === 'string' ? doc.quarantine_reason : null;
    const rejectionCode =
      typeof doc.rejection_code === 'string' ? doc.rejection_code : null;
    const rejectionMessage =
      typeof doc.rejection_message === 'string' ? doc.rejection_message : null;
    const userId = doc.user_id
      ? parseHexId(doc.user_id as Types.ObjectId | string, 'user_id')
      : null;
    const identityProvider =
      typeof doc.identity_provider === 'string' ? doc.identity_provider : null;
    const externalUserId =
      typeof doc.external_user_id === 'string' ? doc.external_user_id : null;
    const occurredIso =
      doc.occurred_at instanceof Date ? doc.occurred_at.toISOString() : null;
    const amountMinorText = toDecimalString(doc.amount_minor);
    const txHash = typeof doc.tx_hash === 'string' ? doc.tx_hash : null;
    const logIndex = typeof doc.log_index === 'number' ? doc.log_index : null;
    const chainId = typeof doc.chain_id === 'number' ? doc.chain_id : null;
    const configRevision = Number(doc.config_revision ?? 0);
    const nowIso = new Date().toISOString();
    const createdIso =
      doc.createdAt instanceof Date ? doc.createdAt.toISOString() : nowIso;
    const updatedIso =
      doc.updatedAt instanceof Date ? doc.updatedAt.toISOString() : nowIso;

    try {
      await this.pg.execute(
        pgSql`INSERT INTO ${PARTNER_EVENT_RECEIPTS_TABLE} (
            id, partner_key, credential_env, event_id, action_key, outcome,
            quarantine_reason, rejection_code, rejection_message,
            user_id, identity_provider, external_user_id, occurred_at,
            amount_minor, tx_hash, log_index, chain_id, config_revision,
            created_at, updated_at
          )
          VALUES (
            ${id}, ${partnerKey}, ${credentialEnv}, ${eventId}, ${actionKey},
            ${outcome}, ${quarantineReason}, ${rejectionCode},
            ${rejectionMessage}, ${userId}, ${identityProvider},
            ${externalUserId}, ${occurredIso}, ${amountMinorText}::numeric,
            ${txHash}, ${logIndex}, ${chainId}, ${configRevision},
            ${createdIso}, ${updatedIso}
          )`,
      );
      return 'inserted';
    } catch (error) {
      if (isPgUniqueViolation(error)) return 'duplicate';
      throw error;
    }
  }

  async findIdentityQuarantineReceipts(
    provider: string,
    externalUserId: string,
  ): Promise<Record<string, unknown>[]> {
    const rows = await this.pg.query<ReceiptPgRow>(
      pgSql`SELECT ${RECEIPT_SELECT_COLUMNS}
        FROM ${PARTNER_EVENT_RECEIPTS_TABLE}
        WHERE identity_provider = ${provider}
          AND external_user_id = ${externalUserId}
          AND outcome = 'quarantined'
          AND quarantine_reason = 'PARTNER_IDENTITY_UNLINKED'
          AND user_id IS NULL
        ORDER BY id COLLATE "C" ASC`,
    );
    return rows.map(toReceiptRow);
  }

  async promoteIdentityQuarantineReceipt(
    receiptId: Types.ObjectId,
    userId: Types.ObjectId,
  ): Promise<Record<string, unknown> | null> {
    const id = parseHexId(receiptId, 'receiptId');
    const memberId = parseHexId(userId, 'userId');
    const updatedIso = new Date().toISOString();

    const row = await this.pg.queryOne<ReceiptPgRow>(
      pgSql`UPDATE ${PARTNER_EVENT_RECEIPTS_TABLE}
        SET user_id = ${memberId},
            outcome = 'accepted',
            quarantine_reason = NULL,
            updated_at = ${updatedIso}
        WHERE id = ${id}
          AND outcome = 'quarantined'
          AND quarantine_reason = 'PARTNER_IDENTITY_UNLINKED'
          AND user_id IS NULL
        RETURNING ${RECEIPT_SELECT_COLUMNS}`,
    );
    return row ? toReceiptRow(row) : null;
  }

  async stampIdentityQuarantineUserId(
    receiptId: Types.ObjectId,
    userId: Types.ObjectId,
  ): Promise<void> {
    const id = parseHexId(receiptId, 'receiptId');
    const memberId = parseHexId(userId, 'userId');
    const updatedIso = new Date().toISOString();

    await this.pg.execute(
      pgSql`UPDATE ${PARTNER_EVENT_RECEIPTS_TABLE}
        SET user_id = ${memberId},
            updated_at = ${updatedIso}
        WHERE id = ${id}
          AND outcome = 'quarantined'
          AND quarantine_reason = 'PARTNER_IDENTITY_UNLINKED'
          AND user_id IS NULL`,
    );
  }

  async claimChainLog(
    doc: Record<string, unknown>,
  ): Promise<PartnerChainClaimResult> {
    const id = doc._id ? parseHexId(doc._id as string, '_id') : newHexId();
    const partnerKey = String(doc.partner_key ?? '')
      .trim()
      .toLowerCase();
    const chainId = Number(doc.chain_id);
    const txHash = String(doc.tx_hash ?? '')
      .trim()
      .toLowerCase();
    const logIndex = Number(doc.log_index);
    const eventId = String(doc.event_id ?? '').trim();
    const tokenAddress = String(doc.token_address ?? '')
      .trim()
      .toLowerCase();
    const recipient = String(doc.recipient ?? '')
      .trim()
      .toLowerCase();
    const amountMinor = String(doc.amount_minor ?? '');
    const confirmations = Number(doc.confirmations);
    if (
      !partnerKey ||
      !txHash ||
      !eventId ||
      !tokenAddress ||
      !recipient ||
      !amountMinor
    ) {
      throw new Error(
        'PartnerChainClaim validation failed: required field is empty.',
      );
    }
    const nowIso = new Date().toISOString();

    try {
      await this.pg.execute(
        pgSql`INSERT INTO ${PARTNER_CHAIN_CLAIMS_TABLE} (
            id, partner_key, chain_id, tx_hash, log_index, event_id,
            token_address, recipient, amount_minor, confirmations,
            created_at, updated_at
          )
          VALUES (
            ${id}, ${partnerKey}, ${chainId}, ${txHash}, ${logIndex},
            ${eventId}, ${tokenAddress}, ${recipient}, ${amountMinor},
            ${confirmations}, ${nowIso}, ${nowIso}
          )`,
      );
      return 'claimed';
    } catch (error) {
      if (isPgUniqueViolation(error)) return 'duplicate';
      throw error;
    }
  }

  async createPartnerCircuitBreakerEvent(
    doc: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const id = doc._id ? parseHexId(doc._id as string, '_id') : newHexId();
    const partnerKey = String(doc.partner_key ?? '')
      .trim()
      .toLowerCase();
    const actionKey =
      typeof doc.action_key === 'string' ? doc.action_key.trim() : null;
    const reason = String(doc.reason ?? '');
    const dayUtc = typeof doc.day_utc === 'string' ? doc.day_utc.trim() : null;
    const attemptedText = toDecimalString(doc.attempted_points ?? 0) ?? '0';
    const capText = toDecimalString(doc.cap_points);
    const detail = typeof doc.detail === 'string' ? doc.detail : null;
    const createdIso =
      doc.created_at instanceof Date
        ? doc.created_at.toISOString()
        : new Date().toISOString();

    const row = await this.pg.queryOne<BreakerPgRow>(
      pgSql`INSERT INTO ${PARTNER_CB_EVENTS_TABLE} (
          id, partner_key, action_key, reason, day_utc,
          attempted_points, cap_points, detail, created_at
        )
        VALUES (
          ${id}, ${partnerKey}, ${actionKey}, ${reason}, ${dayUtc},
          ${attemptedText}::numeric, ${capText}::numeric, ${detail},
          ${createdIso}
        )
        RETURNING id, partner_key, action_key, reason, day_utc,
                  attempted_points::text AS attempted_points_text,
                  cap_points::text AS cap_points_text,
                  detail, created_at`,
    );
    return toBreakerRow(row!);
  }
}
