import { URL } from 'node:url';

import { isProductionDeployment } from '../customer-billing/revenuecat-deployment-environment';

export type DataStoreKind = 'mongo' | 'postgres';
export type PostgresSslMode = 'require' | 'verify-ca' | 'verify-full';

export interface PostgresConnectionConfig {
  url: string;
  sslMode: PostgresSslMode;
  enableChannelBinding: true;
  poolSize: number;
  statementTimeoutMs: number;
  idleInTransactionTimeoutMs: number;
}

export interface ResolvedDataStoreConfig {
  store: DataStoreKind;
  postgresProductionEnabled: boolean;
  postgres: PostgresConnectionConfig | null;
}

const POSTGRES_PRODUCTION_ENABLED_ENV = 'POSTGRES_PRODUCTION_ENABLED';
const DEFAULT_POOL_SIZE = 10;
const MIN_POOL_SIZE = 1;
const MAX_POOL_SIZE = 50;
const DEFAULT_STATEMENT_TIMEOUT_MS = 15_000;
const DEFAULT_IDLE_IN_TX_TIMEOUT_MS = 10_000;
const MIN_TIMEOUT_MS = 1;
const MAX_TIMEOUT_MS = 300_000;

const ALLOWED_SSLMODES: ReadonlySet<string> = new Set<PostgresSslMode>([
  'require',
  'verify-ca',
  'verify-full',
]);
const ALLOWED_CHANNEL_BINDINGS: ReadonlySet<string> = new Set([
  'prefer',
  'require',
]);

/** Fail-closed Stage 4 switch (#6408 / #6440): only literal `'1'` enables Postgres in production. */
export function isPostgresProductionEnabled(
  raw: string | undefined = process.env.POSTGRES_PRODUCTION_ENABLED,
): boolean {
  return raw === '1';
}

function parseDataStoreKind(raw: string | undefined): DataStoreKind {
  if (raw === undefined) return 'mongo';
  if (raw === 'mongo' || raw === 'postgres') return raw;
  throw new Error('DATA_STORE must be "mongo" or "postgres"');
}

function parseBoundedInt(
  raw: string | undefined,
  settingName: string,
  defaultValue: number,
  min: number,
  max: number,
): number {
  if (raw === undefined) return defaultValue;
  if (!/^[0-9]+$/.test(raw)) {
    throw new Error(
      `${settingName} must be an integer between ${min} and ${max}`,
    );
  }
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
    throw new Error(
      `${settingName} must be an integer between ${min} and ${max}`,
    );
  }
  return parsed;
}

function validatePostgresUrl(rawUrl: string | undefined): {
  url: string;
  sslMode: PostgresSslMode;
} {
  if (typeof rawUrl !== 'string' || rawUrl.trim() === '') {
    throw new Error('POSTGRES_URL is required when DATA_STORE=postgres');
  }
  if (/[\r\n]/.test(rawUrl)) {
    throw new Error('POSTGRES_URL must be a valid postgres URL');
  }

  const trimmed = rawUrl.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('POSTGRES_URL must be a valid postgres URL');
  }

  if (parsed.protocol !== 'postgres:' && parsed.protocol !== 'postgresql:') {
    throw new Error(
      'POSTGRES_URL must use the postgres or postgresql protocol',
    );
  }
  if (!parsed.hostname) {
    throw new Error('POSTGRES_URL must include a hostname');
  }

  const sslModes = parsed.searchParams.getAll('sslmode');
  if (sslModes.length !== 1 || !ALLOWED_SSLMODES.has(sslModes[0])) {
    throw new Error(
      'POSTGRES_URL must require TLS with a single sslmode (require, verify-ca, or verify-full)',
    );
  }

  const channelBindings = parsed.searchParams.getAll('channel_binding');
  if (channelBindings.length > 1) {
    throw new Error(
      'POSTGRES_URL must not specify duplicate channel_binding parameters',
    );
  }
  if (
    channelBindings.length === 1 &&
    !ALLOWED_CHANNEL_BINDINGS.has(channelBindings[0])
  ) {
    throw new Error(
      'POSTGRES_URL channel_binding must be prefer or require when specified',
    );
  }

  return { url: trimmed, sslMode: sslModes[0] as PostgresSslMode };
}

/**
 * Validates `DATA_STORE` (`mongo` default when unset, or `postgres`), enforces the
 * production Postgres boot gate, and validates Postgres settings without connecting.
 */
export function resolveDataStoreConfig(
  env: NodeJS.ProcessEnv = process.env,
): ResolvedDataStoreConfig {
  const store = parseDataStoreKind(env.DATA_STORE);
  const postgresProductionEnabled = isPostgresProductionEnabled(
    env[POSTGRES_PRODUCTION_ENABLED_ENV],
  );
  if (store === 'mongo') {
    return { store, postgresProductionEnabled, postgres: null };
  }

  // In production, DATA_STORE=postgres refuses to start until Stage 4 (#6440)
  // sets POSTGRES_PRODUCTION_ENABLED=1. Outside production, selecting Postgres
  // is allowed for pre-cutover testing (the Postgres adapter is not wired yet).
  if (isProductionDeployment(env) && !postgresProductionEnabled) {
    throw new Error(
      `Refusing to start in production with DATA_STORE=postgres unless ${POSTGRES_PRODUCTION_ENABLED_ENV}=1`,
    );
  }

  const { url, sslMode } = validatePostgresUrl(env.POSTGRES_URL);
  return {
    store,
    postgresProductionEnabled,
    postgres: {
      url,
      sslMode,
      // Negotiate SCRAM-SHA-256-PLUS channel binding wherever the server offers it.
      enableChannelBinding: true,
      poolSize: parseBoundedInt(
        env.POSTGRES_POOL_SIZE,
        'POSTGRES_POOL_SIZE',
        DEFAULT_POOL_SIZE,
        MIN_POOL_SIZE,
        MAX_POOL_SIZE,
      ),
      statementTimeoutMs: parseBoundedInt(
        env.POSTGRES_STATEMENT_TIMEOUT_MS,
        'POSTGRES_STATEMENT_TIMEOUT_MS',
        DEFAULT_STATEMENT_TIMEOUT_MS,
        MIN_TIMEOUT_MS,
        MAX_TIMEOUT_MS,
      ),
      idleInTransactionTimeoutMs: parseBoundedInt(
        env.POSTGRES_IDLE_IN_TRANSACTION_TIMEOUT_MS,
        'POSTGRES_IDLE_IN_TRANSACTION_TIMEOUT_MS',
        DEFAULT_IDLE_IN_TX_TIMEOUT_MS,
        MIN_TIMEOUT_MS,
        MAX_TIMEOUT_MS,
      ),
    },
  };
}

/** Single-line boot audit summary. Never logs POSTGRES_URL, user, password, or host. */
export function describeDataStoreConfig(
  config: ResolvedDataStoreConfig,
): string {
  const prodGate = config.postgresProductionEnabled ? 'on' : 'off';
  if (!config.postgres) {
    return `data-store store=${config.store} postgres_production=${prodGate}`;
  }
  const pg = config.postgres;
  return (
    `data-store store=${config.store} postgres_production=${prodGate} ` +
    `sslmode=${pg.sslMode} channel_binding=enabled pool_size=${pg.poolSize} ` +
    `statement_timeout_ms=${pg.statementTimeoutMs} ` +
    `idle_in_transaction_timeout_ms=${pg.idleInTransactionTimeoutMs}`
  );
}
