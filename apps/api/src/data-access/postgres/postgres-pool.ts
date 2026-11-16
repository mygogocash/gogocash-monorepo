import { URL } from 'node:url';
import { inspect } from 'node:util';

import pg from 'pg';

import { resolveDataStoreConfig } from '../../config/data-store.config';
import { redactedDriverError } from './redacted-driver-error';
import {
  POSTGRES_URL_DRIVER_MESSAGES,
  readDriverPostgresUrl,
} from './read-driver-url';

const CONNECT_STEP = 'connecting to the database failed';
const QUERY_STEP = 'a statement on the database failed';
const CLIENT_STEP = 'a connection of the database failed';
const POOL_LABEL = '[postgres pool]';
const CLIENT_LABEL = '[postgres client]';

type AnyFunction = (...args: unknown[]) => unknown;

/** Takes what a prototype method needs: the object and a replacement. */
function replaceMethod(target: object, name: string, value: AnyFunction): void {
  Object.defineProperty(target, name, {
    value,
    writable: true,
    configurable: true,
    enumerable: false,
  });
}

/** Out of sight for a logger that walks enumerable fields. */
function hideFields(target: object, names: readonly string[]): void {
  for (const name of names) {
    if (Object.prototype.hasOwnProperty.call(target, name)) {
      Object.defineProperty(target, name, { enumerable: false });
    }
  }
}

/** Show a fixed label to util.inspect and JSON.stringify. */
function labelObject(target: object, label: string): void {
  replaceMethod(target, inspect.custom as unknown as string, () => label);
  replaceMethod(target, 'toJSON', () => label);
}

/**
 * A pg client whose query errors and error events are redacted. The pool
 * builds every client from this class, so a client from pool.connect and the
 * one pool.query uses are both covered. A query config that carries its own
 * callback, and a submittable query, are refused: pg would hand the raw
 * error to that callback or to the query's error event.
 */
class GuardedClient extends pg.Client {
  constructor(config?: string | pg.ClientConfig) {
    super(config);
    // A connection error with no listener would end the process. The error
    // still reaches the caller of connect or query.
    this.on('error', () => undefined);
    hideFields(this, [
      'connectionParameters',
      'user',
      'database',
      'port',
      'host',
      'password',
      'ssl',
      'connection',
      'secretKey',
    ]);
  }
}

const clientQuery = pg.Client.prototype.query as unknown as AnyFunction;
const clientEmit = pg.Client.prototype.emit as unknown as AnyFunction;

/**
 * pg reads a callback stored on the config, and it returns a submittable
 * as the query itself. A wrapper that only replaces a trailing function
 * never sees either error. Nothing in this API uses those shapes.
 */
function refusedQueryShape(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as { submit?: unknown; callback?: unknown };
  return (
    typeof record.submit === 'function' || typeof record.callback === 'function'
  );
}

replaceMethod(
  GuardedClient.prototype,
  'query',
  function (this: pg.Client, ...args: unknown[]): unknown {
    if (refusedQueryShape(args[0])) {
      throw new Error(
        QUERY_STEP +
          ': a query with its own callback or a submittable is refused',
      );
    }
    const last = args[args.length - 1];
    try {
      if (typeof last === 'function') {
        const callback = last as AnyFunction;
        args[args.length - 1] = (error: unknown, ...rest: unknown[]) =>
          callback(
            error ? redactedDriverError(QUERY_STEP, error) : error,
            ...rest,
          );
        return clientQuery.apply(this, args);
      }
      return Promise.resolve(clientQuery.apply(this, args)).then(
        (value) => value,
        (error: unknown) => {
          throw redactedDriverError(QUERY_STEP, error);
        },
      );
    } catch (error) {
      throw redactedDriverError(QUERY_STEP, error);
    }
  },
);

replaceMethod(
  GuardedClient.prototype,
  'emit',
  function (this: pg.Client, event: unknown, ...args: unknown[]): unknown {
    if (event === 'error') {
      return clientEmit.call(
        this,
        'error',
        redactedDriverError(CLIENT_STEP, args[0]),
        ...args.slice(1),
      );
    }
    return clientEmit.call(this, event, ...args);
  },
);
labelObject(GuardedClient.prototype, CLIENT_LABEL);

/**
 * Redact every error that leaves the pool: connect, and the pool's own error
 * events. Query errors are redacted on the client. pg-pool attaches the
 * client onto an idle error before it emits; that field is removed here.
 * Printing the pool shows a fixed label.
 */
function guardPool(pool: pg.Pool): pg.Pool {
  if (typeof pool.connect === 'function') {
    const connect = pool.connect.bind(pool) as AnyFunction;
    const safeConnect = (callback?: unknown): unknown => {
      if (typeof callback === 'function') {
        const done = callback as AnyFunction;
        let called = false;
        const once = (error: unknown, ...rest: unknown[]): unknown => {
          if (called) return undefined;
          called = true;
          return done(
            error ? redactedDriverError(CONNECT_STEP, error) : error,
            ...rest,
          );
        };
        try {
          connect(once);
        } catch (error) {
          once(error);
        }
        return undefined;
      }
      try {
        return (connect() as Promise<pg.PoolClient>).then(
          (client) => client,
          (error: unknown) => {
            throw redactedDriverError(CONNECT_STEP, error);
          },
        );
      } catch (error) {
        return Promise.reject(redactedDriverError(CONNECT_STEP, error));
      }
    };
    pool.connect = safeConnect as typeof pool.connect;
  }
  if (typeof pool.emit === 'function') {
    const emit = pool.emit.bind(pool) as AnyFunction;
    pool.emit = ((event: unknown, ...args: unknown[]) => {
      if (event !== 'error') return emit(event, ...args);
      const error = redactedDriverError(CLIENT_STEP, args[0]);
      if (typeof error === 'object' && error !== null && 'client' in error) {
        delete (error as { client?: unknown }).client;
      }
      return emit('error', error, ...args.slice(1));
    }) as typeof pool.emit;
  }
  hideFields(pool, ['options']);
  labelObject(pool, POOL_LABEL);
  pool.on('error', () => undefined);
  return pool;
}

/**
 * A pg pool from the checked settings, or null when the store is Mongo.
 * The raw URL never reaches pg: the driver lets a connection string
 * override statement_timeout, ssl and host. The fields below are the
 * driver's own reading of a string that already passed that check.
 *
 * Errors that leave the pool or a client keep their SQLSTATE, pg's fixed
 * severity word and the constraint name, and drop the user, database, host,
 * password and any row value. util.inspect and JSON.stringify show a fixed
 * label. A query config with its own callback, and a submittable, are refused.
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
    Client: GuardedClient,
  };
  const pool = new pg.Pool(options);
  return guardPool(pool);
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
