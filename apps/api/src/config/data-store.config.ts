import { URL } from 'node:url';

import {
  isProductionDeployment,
  readTrustedDeploymentEnvironment,
} from '../customer-billing/revenuecat-deployment-environment';
import {
  driverRereadsConnectionString,
  POSTGRES_URL_DRIVER_MESSAGES,
  readDriverPostgresUrl,
} from '../data-access/postgres/read-driver-url';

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
/**
 * libpq reads these from the process environment when the pool does not set
 * them, and they change the session or the wire protocol. The boot refusal
 * names the variable and never its value. An empty value counts as unset.
 */
const REFUSED_PG_SESSION_VARIABLES = [
  'PGOPTIONS',
  'PGREPLICATION',
  'PGBINARY',
  'PGCLIENT_ENCODING',
  'PGSSLNEGOTIATION',
] as const;

const KNOWN_NON_PRODUCTION_ENVIRONMENTS: ReadonlySet<string> = new Set([
  'preview',
  'staging',
  'dev',
  'development',
  'local',
  'test',
]);

/**
 * Fail-closed production gate check: returns true when `isProductionDeployment`
 * identifies production, or when `NODE_ENV=production` without a positively
 * identified non-production platform environment (`RAILWAY_ENVIRONMENT_NAME`,
 * or `CLOUDFLARE_DEPLOYMENT_ENVIRONMENT` when `CLOUDFLARE_APPLICATION_ID` is
 * present).
 */
function isProductionDataStoreDeployment(env: NodeJS.ProcessEnv): boolean {
  if (isProductionDeployment(env)) {
    return true;
  }
  const nodeEnv = env.NODE_ENV?.trim().toLowerCase();
  if (nodeEnv !== 'production') {
    return false;
  }
  const trustedEnvironment = readTrustedDeploymentEnvironment(env);
  return (
    !trustedEnvironment ||
    !KNOWN_NON_PRODUCTION_ENVIRONMENTS.has(trustedEnvironment)
  );
}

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

function refusePgSessionVariables(env: NodeJS.ProcessEnv): void {
  for (const name of REFUSED_PG_SESSION_VARIABLES) {
    if ((env[name] ?? '') !== '') {
      throw new Error(
        `${name} is set: unset it before starting with DATA_STORE=postgres`,
      );
    }
  }
}

function validatePostgresUrl(
  rawUrl: string | undefined,
  env: NodeJS.ProcessEnv,
): {
  url: string;
  sslMode: PostgresSslMode;
} {
  // Both gogocash-api and gogocash-worker reach this through
  // resolveDataStoreConfig. Mongo, and an unset DATA_STORE, return earlier.
  refusePgSessionVariables(env);
  if (typeof rawUrl !== 'string' || rawUrl.trim() === '') {
    throw new Error('POSTGRES_URL is required when DATA_STORE=postgres');
  }
  if (/[\r\n]/.test(rawUrl)) {
    throw new Error('POSTGRES_URL must be a valid postgres URL');
  }

  const trimmed = rawUrl.trim();
  // Before Node's parser: a space or a bad `%` makes `pg` re-encode the
  // string and miss `sslmode`, while `URL` can still report TLS.
  if (driverRereadsConnectionString(trimmed)) {
    throw new Error(POSTGRES_URL_DRIVER_MESSAGES.escape);
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    // Drop the URL parse error (never attach `cause`): Node's ERR_INVALID_URL
    // holds the raw URL (with credentials) on `.input`, which console.error prints.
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
  if (!parsed.username || !parsed.password || parsed.pathname.length <= 1) {
    throw new Error(
      'POSTGRES_URL must name a host, a user, a password and a database',
    );
  }
  if (env.NODE_TLS_REJECT_UNAUTHORIZED === '0') {
    throw new Error(
      'NODE_TLS_REJECT_UNAUTHORIZED=0 is set: Postgres will not connect without checking the certificate',
    );
  }
  // The driver's own reading. Extra query keys, a host the two parsers
  // disagree on, and a TLS setting that would skip the certificate check
  // are refused here. Nothing about the string is attached to the error.
  readDriverPostgresUrl(trimmed, parsed, {
    allowRootCert: () => false,
    messages: POSTGRES_URL_DRIVER_MESSAGES,
  });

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

  // In production (or under NODE_ENV=production unless Railway or Cloudflare
  // Containers positively identifies a known non-production environment),
  // DATA_STORE=postgres refuses to start until Stage 4 (#6440) sets
  // POSTGRES_PRODUCTION_ENABLED=1. Outside production, selecting Postgres is
  // allowed for pre-cutover testing. The transaction port then uses the
  // Postgres adapter on the shared pool.
  if (isProductionDataStoreDeployment(env) && !postgresProductionEnabled) {
    throw new Error(
      `Refusing to start in production with DATA_STORE=postgres unless ${POSTGRES_PRODUCTION_ENABLED_ENV}=1`,
    );
  }

  const { url, sslMode } = validatePostgresUrl(env.POSTGRES_URL, env);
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
