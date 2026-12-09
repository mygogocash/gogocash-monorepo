import { createHash, randomBytes } from 'node:crypto';
import type { Pool } from 'pg';
import { resolveDataStoreConfig } from '../src/config/data-store.config';
import { pgTable } from '../src/data-access/postgres/pg-sql';
import { createPostgresPool } from '../src/data-access/postgres/postgres-pool';

const SAFE_PG_IDENT_RE = /^[a-z_][a-z0-9_]*$/;

export type PostgresScriptTarget = {
  host: string;
  port: string;
  database: string;
  label: string;
};

/**
 * Resolves whether CLI scripts should run against PostgreSQL (`DATA_STORE=postgres`).
 * Fails closed when `DATA_STORE=postgres` is selected without a valid `POSTGRES_URL`
 * or required TLS configuration.
 */
export function isPostgresScriptStore(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const resolved = resolveDataStoreConfig(env);
  return resolved.store === 'postgres';
}

/**
 * Extracts host, port, and database from a PostgreSQL connection URL without
 * leaking credentials. Returns null if invalid or if the database is omitted.
 */
export function describePostgresTarget(
  rawUrl: string,
): PostgresScriptTarget | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'postgres:' && parsed.protocol !== 'postgresql:') {
      return null;
    }
    const host = parsed.hostname.trim().toLowerCase();
    const port = (parsed.port || '5432').trim();
    const database = parsed.pathname.replace(/^\/+/, '').trim();
    if (!host || !database) return null;
    return {
      host,
      port,
      database,
      label: `${host}:${port}/${database}`,
    };
  } catch {
    return null;
  }
}

/**
 * Computes a short target fingerprint (16 lowercase hex chars) from the host,
 * port, and database of a PostgreSQL connection string (credentials excluded).
 */
export function pgTargetFingerprint(rawUrl: string): string {
  const target = describePostgresTarget(rawUrl);
  const canonical = target ? target.label : redactPostgresSecrets(rawUrl);
  return createHash('sha256').update(canonical).digest('hex').slice(0, 16);
}

/** Redacts PostgreSQL URIs and password substrings from text before logging. */
export function redactPostgresSecrets(
  text: string,
  extraSecret?: string,
): string {
  let out = text.replace(
    /postgres(?:ql)?:\/\/[^\s'"`]+/gi,
    'postgres://[redacted]',
  );
  if (extraSecret && extraSecret.length > 0) {
    out = out.split(extraSecret).join('[redacted]');
  }
  return out;
}

/**
 * Opens a fail-closed PostgreSQL pool for CLI scripts when `DATA_STORE=postgres`.
 * Throws if `DATA_STORE !== 'postgres'`, `POSTGRES_URL` is missing/invalid, TLS
 * verification fails, or the URL omits an explicit database name.
 */
export function openScriptPgPool(env: NodeJS.ProcessEnv = process.env): {
  pool: Pool;
  url: string;
  target: PostgresScriptTarget;
  targetFingerprint: string;
} {
  const resolved = resolveDataStoreConfig(env);
  if (resolved.store !== 'postgres' || !resolved.postgres) {
    throw new Error(
      'DATA_STORE=postgres with a valid POSTGRES_URL is required.',
    );
  }
  const target = describePostgresTarget(resolved.postgres.url);
  if (!target) {
    throw new Error(
      'POSTGRES_URL could not be read safely or omitted an explicit database name; refusing.',
    );
  }
  const pool = createPostgresPool(env);
  if (!pool) {
    throw new Error(
      'POSTGRES_URL is required to open a PostgreSQL script pool.',
    );
  }
  return {
    pool,
    url: resolved.postgres.url,
    target,
    targetFingerprint: pgTargetFingerprint(resolved.postgres.url),
  };
}

/** Quotes an optional schema-qualified PostgreSQL table identifier safely. */
export function pgScriptTable(table: string, schema?: string): string {
  if (!SAFE_PG_IDENT_RE.test(table)) {
    throw new Error(`Invalid PostgreSQL table identifier: "${table}"`);
  }
  return pgTable(table, schema).sqlText;
}

/** Wraps a deferred row loader as a cursor compatible with `ReadOnlyCursor`. */
export function pgReadOnlyCursor(
  load: () => Promise<Record<string, unknown>[]>,
): {
  toArray(): Promise<Record<string, unknown>[]>;
  [Symbol.asyncIterator](): AsyncIterator<Record<string, unknown>>;
} {
  return {
    toArray: load,
    async *[Symbol.asyncIterator]() {
      const rows = await load();
      for (const row of rows) {
        yield row;
      }
    },
  };
}

/** Generates a 24-hex ObjectId-compatible string ID using CSPRNG. */
export function pgNewHexId(): string {
  return randomBytes(12).toString('hex');
}

/** Coerces a Postgres date/string value into a Date or returns null. */
export function pgAsDate(value: unknown): Date | null {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value;
  }
  if (typeof value === 'string' && value.trim().length > 0) {
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }
  return null;
}

/** Coerces a numeric/decimal column from Postgres into a finite JS number or null. */
export function pgAsNumber(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === 'string' && value.trim().length > 0) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}
