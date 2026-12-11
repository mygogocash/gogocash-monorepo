import { randomBytes } from 'node:crypto';

import {
  pgRaw,
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
  type PgRawSql,
} from 'src/data-access/postgres/pg-sql';

import type { PlayIntegrityActionName } from './play-integrity-actions';
import {
  PlayIntegrityPort,
  type ConsumedPlayIntegrityChallenge,
  type PlayIntegrityChallengeInsert,
  type PlayIntegrityChallengeRow,
  type PlayIntegrityVerdictInsert,
  type PlayIntegrityVerdictRow,
  type PlayIntegrityVerdictSignalRow,
} from './play-integrity.port';
import type { PlayIntegrityChallengeStatus } from './schemas/play-integrity-challenge.schema';
import type {
  PlayIntegrityVerdictMode,
  PlayIntegrityVerdictOutcome,
} from './schemas/play-integrity-verdict.schema';

const OBJECT_ID_HEX = /^[0-9a-fA-F]{24}$/;

const SIGNAL_KEYS = [
  'app_recognition',
  'app_version_code',
  'cert_match',
  'device_labels',
  'device_activity_level',
  'sdk_version',
  'licensing',
  'play_protect',
  'apps_detected',
  'location_spoofing',
  'is_testing_response',
] as const;

const CHALLENGE_SELECT = pgRaw(
  `action, status,
   to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at_utc,
   to_char(expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS expires_at_utc,
   to_char(consumed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS consumed_at_utc`,
);

const VERDICT_SELECT = pgRaw(
  `action, idempotency_key, mode, outcome, blocked, reasons, risk_signals,
   remediation, client_error_code, decode_ms, signals,
   to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at_utc,
   to_char(expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS expires_at_utc`,
);

type ConsumedChallengeSqlRow = {
  idempotency_key: string | null;
  created_at_utc: string | null;
  expires_at_utc: string;
};

type ChallengeSqlRow = {
  action: PlayIntegrityActionName;
  status: PlayIntegrityChallengeStatus;
  created_at_utc: string | null;
  expires_at_utc: string;
  consumed_at_utc: string | null;
};

type VerdictSqlRow = {
  action: PlayIntegrityActionName;
  idempotency_key: string | null;
  mode: PlayIntegrityVerdictMode;
  outcome: PlayIntegrityVerdictOutcome;
  blocked: boolean;
  reasons: string[];
  risk_signals: string[];
  remediation: string | null;
  client_error_code: number | null;
  decode_ms: number | null;
  signals: unknown;
  created_at_utc: string | null;
  expires_at_utc: string;
};

/**
 * `PlayIntegrityPort` on PostgreSQL through direct `pg` (`pg-sql.ts`), backed
 * by `play_integrity_challenges` and `play_integrity_verdicts`
 * (`0051_platform_ops_and_misc_tables.sql`).
 */
export class PostgresPlayIntegrityAdapter extends PlayIntegrityPort {
  private readonly db: PgQueryExecutor;
  private readonly challenges: PgRawSql;
  private readonly verdicts: PgRawSql;

  constructor(connection: PgConnection, schema?: string) {
    super();
    this.db = toPgExecutor(connection);
    this.challenges = pgTable('play_integrity_challenges', schema);
    this.verdicts = pgTable('play_integrity_verdicts', schema);
  }

  async insertChallenge(row: PlayIntegrityChallengeInsert): Promise<void> {
    const id = randomBytes(12).toString('hex');
    const now = new Date().toISOString();
    await this.db.execute(pgSql`
      INSERT INTO ${this.challenges} (
        id, nonce_hash, user_id, action, idempotency_key,
        status, expires_at, created_at, updated_at
      ) VALUES (
        ${id},
        ${row.nonceHash},
        ${normalizeUserId(row.userId)},
        ${row.action},
        ${row.idempotencyKey ?? null},
        'issued',
        ${row.expiresAt.toISOString()}::timestamptz,
        ${now}::timestamptz,
        ${now}::timestamptz
      )
    `);
  }

  async consumeIssuedChallenge(input: {
    nonceHash: string;
    userId: string;
    action: PlayIntegrityChallengeInsert['action'];
    now: Date;
  }): Promise<ConsumedPlayIntegrityChallenge | null> {
    const nowIso = input.now.toISOString();
    const updatedAt = new Date().toISOString();
    const row = await this.db.queryOne<ConsumedChallengeSqlRow>(pgSql`
      UPDATE ${this.challenges}
      SET status = 'consumed',
          consumed_at = ${nowIso}::timestamptz,
          updated_at = ${updatedAt}::timestamptz
      WHERE nonce_hash = ${input.nonceHash}
        AND user_id = ${normalizeUserId(input.userId)}
        AND action = ${input.action}
        AND status = 'issued'
        AND expires_at > ${nowIso}::timestamptz
      RETURNING idempotency_key,
        to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at_utc,
        to_char(expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS expires_at_utc
    `);
    if (!row) return null;
    return {
      ...(row.idempotency_key !== null
        ? { idempotencyKey: row.idempotency_key }
        : {}),
      createdAt:
        row.created_at_utc !== null ? new Date(row.created_at_utc) : undefined,
      expiresAt: new Date(row.expires_at_utc),
    };
  }

  async insertVerdict(row: PlayIntegrityVerdictInsert): Promise<void> {
    const id = randomBytes(12).toString('hex');
    const now = new Date().toISOString();
    await this.db.execute(pgSql`
      INSERT INTO ${this.verdicts} (
        id, user_id, action, idempotency_key, mode, outcome, blocked,
        reasons, risk_signals, remediation, client_error_code, decode_ms,
        signals, expires_at, created_at, updated_at
      ) VALUES (
        ${id},
        ${normalizeUserId(row.userId)},
        ${row.action},
        ${row.idempotencyKey ?? null},
        ${row.mode},
        ${row.outcome},
        ${row.blocked},
        ${[...row.reasons]}::text[],
        ${[...row.riskSignals]}::text[],
        ${row.remediation ?? null},
        ${row.clientErrorCode ?? null},
        ${row.decodeMs ?? null},
        ${JSON.stringify(row.signals)}::jsonb,
        ${row.expiresAt.toISOString()}::timestamptz,
        ${now}::timestamptz,
        ${now}::timestamptz
      )
    `);
  }

  async findChallengesForMember(
    userId: string,
  ): Promise<PlayIntegrityChallengeRow[]> {
    const rows = await this.db.query<ChallengeSqlRow>(pgSql`
      SELECT ${CHALLENGE_SELECT}
      FROM ${this.challenges}
      WHERE user_id = ${normalizeUserId(userId)}
      ORDER BY id
    `);
    return rows.map((row) => ({
      action: row.action,
      status: row.status,
      createdAt:
        row.created_at_utc !== null ? new Date(row.created_at_utc) : undefined,
      expires_at: new Date(row.expires_at_utc),
      ...(row.consumed_at_utc !== null
        ? { consumed_at: new Date(row.consumed_at_utc) }
        : {}),
    }));
  }

  async findVerdictsForMember(
    userId: string,
  ): Promise<PlayIntegrityVerdictRow[]> {
    const rows = await this.db.query<VerdictSqlRow>(pgSql`
      SELECT ${VERDICT_SELECT}
      FROM ${this.verdicts}
      WHERE user_id = ${normalizeUserId(userId)}
      ORDER BY id
    `);
    return rows.map((row) => ({
      action: row.action,
      ...(row.idempotency_key !== null
        ? { idempotency_key: row.idempotency_key }
        : {}),
      mode: row.mode,
      outcome: row.outcome,
      blocked: row.blocked,
      reasons: [...row.reasons],
      risk_signals: [...row.risk_signals],
      ...(row.remediation !== null ? { remediation: row.remediation } : {}),
      ...(row.client_error_code !== null
        ? { client_error_code: row.client_error_code }
        : {}),
      ...(row.decode_ms !== null ? { decode_ms: row.decode_ms } : {}),
      signals: signalRow(row.signals),
      createdAt:
        row.created_at_utc !== null ? new Date(row.created_at_utc) : undefined,
      expires_at: new Date(row.expires_at_utc),
    }));
  }

  async deleteChallengesForMember(userId: string): Promise<number> {
    return this.db.execute(pgSql`
      DELETE FROM ${this.challenges}
      WHERE user_id = ${normalizeUserId(userId)}
    `);
  }

  async deleteVerdictsForMember(userId: string): Promise<number> {
    return this.db.execute(pgSql`
      DELETE FROM ${this.verdicts}
      WHERE user_id = ${normalizeUserId(userId)}
    `);
  }
}

function normalizeUserId(userId: string): string {
  return OBJECT_ID_HEX.test(userId) ? userId.toLowerCase() : userId;
}

function signalRow(value: unknown): PlayIntegrityVerdictSignalRow | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return undefined;
  }
  const source = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const key of SIGNAL_KEYS) {
    if (source[key] !== undefined) out[key] = source[key];
  }
  return out;
}
