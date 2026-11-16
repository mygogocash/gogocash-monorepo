import { URL } from 'node:url';

import pg from 'pg';

import { resolveDataStoreConfig } from '../../config/data-store.config';
import {
  POSTGRES_URL_DRIVER_MESSAGES,
  readDriverPostgresUrl,
} from './read-driver-url';

/**
 * A `pg` pool from the checked settings, or null when the store is Mongo.
 * The raw URL never reaches `pg`: the driver lets a connection string
 * override `statement_timeout`, `ssl` and `host`. The fields below are the
 * driver's own reading of a string that already passed that check.
 */
export function createPostgresPool(
  env: NodeJS.ProcessEnv = process.env,
): pg.Pool | null {
  const config = resolveDataStoreConfig(env);
  if (config.postgres === null) return null;

  const target = readCheckedUrl(config.postgres.url);
  const options = {
    host: target.host,
    port: target.port,
    user: target.user,
    password: target.password,
    database: target.database,
    max: config.postgres.poolSize,
    statement_timeout: config.postgres.statementTimeoutMs,
    idle_in_transaction_session_timeout:
      config.postgres.idleInTransactionTimeoutMs,
    connectionTimeoutMillis: 15_000,
    ssl: { rejectUnauthorized: true as const },
    enableChannelBinding: true,
  };
  const pool = new pg.Pool(options);
  // An idle client can emit an error that carries the server address.
  pool.on('error', () => undefined);
  return pool;
}

function readCheckedUrl(raw: string) {
  const value = raw.trim();
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error('POSTGRES_URL must be a valid postgres URL');
  }
  return readDriverPostgresUrl(value, parsed, {
    allowRootCert: () => false,
    messages: POSTGRES_URL_DRIVER_MESSAGES,
  });
}
