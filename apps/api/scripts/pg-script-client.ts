/**
 * Shared direct-`pg` helpers for active CLI scripts in `apps/api/scripts/`
 * (`DATA_STORE=postgres` + `POSTGRES_URL`, zero `@prisma/client`).
 */
import { randomBytes } from 'node:crypto';

import { Pool, type PoolClient } from 'pg';

import { pgRaw } from '../src/data-access/postgres/pg-sql';

export type ScriptDataStore = 'mongo' | 'postgres';

export class ScriptUsageError extends Error {
  override name = 'ScriptUsageError';
}

export type PgTarget = {
  hosts: string[];
  database: string;
  target: string;
};

const WEAK_PG_SSLMODES = new Set(['disable', 'allow', 'prefer']);
const OBJECT_ID_HEX = /^[0-9a-f]{24}$/i;

/**
 * Resolves `DATA_STORE` from env (`mongo` by default when unset or empty).
 * Throws {@link ScriptUsageError} on any unsupported value.
 */
export function resolveScriptDataStore(
  env: Readonly<Record<string, string | undefined>> = process.env,
): ScriptDataStore {
  const raw = String(env.DATA_STORE ?? '')
    .trim()
    .toLowerCase();
  if (!raw || raw === 'mongo') return 'mongo';
  if (raw === 'postgres') return 'postgres';
  throw new ScriptUsageError('DATA_STORE must be "mongo" or "postgres".');
}

function canonicalPgHosts(list: readonly string[]): string[] | null {
  const out = new Set<string>();
  for (const entry of list) {
    const trimmed = entry.trim();
    const m = /^(\[[^\]]+\]|[^:[\]]+)(?::(\d{1,5}))?$/.exec(trimmed);
    if (!m) return null;
    if (m[2] !== undefined) {
      const port = Number(m[2]);
      if (!Number.isSafeInteger(port) || port < 1 || port > 65535) return null;
    }
    const host = m[1].toLowerCase().replace(/\.$/, '');
    if (!host) return null;
    out.add(`${host}:${m[2] ?? '5432'}`);
  }
  return out.size > 0 ? [...out].sort() : null;
}

/**
 * Parses and validates `POSTGRES_URL` without echoing credentials or hosts.
 * Refuses missing schemes, missing database names, and weakened TLS options.
 */
export function describePgTarget(uri: string | undefined): PgTarget {
  const trimmed = String(uri ?? '').trim();
  if (!trimmed) {
    throw new ScriptUsageError(
      'POSTGRES_URL is required when DATA_STORE=postgres.',
    );
  }
  if (!/^postgres(?:ql)?:\/\//i.test(trimmed)) {
    throw new ScriptUsageError(
      'POSTGRES_URL is not a valid postgres:// connection string.',
    );
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new ScriptUsageError(
      'POSTGRES_URL is not a valid postgres:// connection string.',
    );
  }
  for (const [name, value] of parsed.searchParams) {
    const lowerName = String(name).toLowerCase();
    const lowerVal = String(value).trim().toLowerCase();
    if (lowerName === 'sslmode' && WEAK_PG_SSLMODES.has(lowerVal)) {
      throw new ScriptUsageError(
        'POSTGRES_URL weakens or disables TLS (sslmode). Remove that option.',
      );
    }
    if (
      lowerName === 'sslrejectunauthorized' &&
      (lowerVal === 'false' || lowerVal === '0')
    ) {
      throw new ScriptUsageError(
        'POSTGRES_URL disables TLS certificate verification. Remove that option.',
      );
    }
  }
  let database = '';
  try {
    database = decodeURIComponent(parsed.pathname.replace(/^\/+/, '')).trim();
  } catch {
    database = '';
  }
  if (!database || database.includes('/')) {
    throw new ScriptUsageError(
      'POSTGRES_URL does not name a single database cleanly.',
    );
  }
  const hostPort = `${parsed.hostname}${parsed.port ? `:${parsed.port}` : ''}`;
  const hosts = parsed.hostname ? canonicalPgHosts([hostPort]) : null;
  if (!hosts) {
    throw new ScriptUsageError(
      'POSTGRES_URL is not a valid postgres:// connection string.',
    );
  }
  return {
    hosts,
    database,
    target: `${hosts.join(',')}/${database}`,
  };
}

function normalizePgConfirmTarget(
  confirmTarget: string | undefined,
): string | null {
  const trimmed = String(confirmTarget ?? '').trim();
  const slash = trimmed.indexOf('/');
  if (slash < 0) return null;
  const hostPart = trimmed.slice(0, slash);
  const database = trimmed.slice(slash + 1).trim();
  if (!database) return null;
  const hosts = canonicalPgHosts(hostPart.split(','));
  if (!hosts) return null;
  return `${hosts.join(',')}/${database}`;
}

/**
 * Validates `POSTGRES_URL` and confirms `--confirm-target=<host[:port]>/<db>`.
 */
export function requireConfirmedPgTarget(
  uri: string | undefined,
  confirmTarget: string | undefined,
): PgTarget {
  const target = describePgTarget(uri);
  const normalizedConfirm = normalizePgConfirmTarget(confirmTarget);
  if (normalizedConfirm !== target.target) {
    throw new ScriptUsageError(
      `Apply requires --confirm-target=${target.target}.`,
    );
  }
  return target;
}

/**
 * Strips raw `POSTGRES_URL` and any `postgres://...user:pass@` credential from text.
 */
export function redactPgUri(text: string, uri?: string): string {
  const scrubbed = uri ? text.split(uri).join('<redacted>') : text;
  return scrubbed.replace(
    /(postgres(?:ql)?:\/\/)[^\s"'@]+@/gi,
    '$1<redacted>@',
  );
}

/**
 * Creates a bounded direct-`pg` pool for operator CLI scripts and closes out idle cleanly.
 */
export function createScriptPgPool(
  uri: string,
  options: {
    applicationName: string;
    max?: number;
    statementTimeoutMs?: number;
  },
): Pool {
  describePgTarget(uri);
  return new Pool({
    connectionString: uri,
    application_name: options.applicationName,
    max: options.max ?? 4,
    connectionTimeoutMillis: 15_000,
    idleTimeoutMillis: 10_000,
    ...(options.statementTimeoutMs !== undefined
      ? { statement_timeout: options.statementTimeoutMs }
      : {}),
  });
}

/** Runs `work` inside a single `BEGIN`/`COMMIT` transaction, rolling back on error. */
export async function withPgTransaction<T>(
  pool: Pool,
  work: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/** Generates a 24-hex ObjectId string using CSPRNG (`node:crypto`). */
export function newPgHexId(): string {
  return randomBytes(12).toString('hex');
}

/** Validates and lowercases a 24-hex ObjectId string. */
export function normalizeHexId(value: string, label: string): string {
  if (!OBJECT_ID_HEX.test(value)) {
    throw new ScriptUsageError(`${label} must be a 24-character hex id.`);
  }
  return value.toLowerCase();
}

/** Projects a `timestamptz` column in UTC ISO-8601 format regardless of session `TimeZone`. */
export function pgUtcColumn(columnSql: string, alias: string) {
  return pgRaw(
    `to_char(${columnSql} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "${alias}"`,
  );
}
