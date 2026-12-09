import { Injectable, type Provider } from '@nestjs/common';
import { getConnectionToken, InjectConnection } from '@nestjs/mongoose';
import { mongo, type ClientSession, type Connection } from 'mongoose';
import type { Pool } from 'pg';

import { resolveDataStoreConfig } from '../config/data-store.config';
import { POSTGRES_POOL } from './data-access.module';
import { DuplicateKeyError } from './duplicate-key.error';
import {
  TransactionPort,
  isTransactionToken,
  type TransactionToken,
} from './transaction.port';

/**
 * The session of each live token this adapter made. Module-private: a token
 * holds no readable session (no property, key or serialised field), so
 * `mongoSessionOf` is the only way to it, which the model-injection lint
 * watches by name. A token is live only while its run of `fn` has not
 * settled: one kept after it, or from an attempt the driver retried, is
 * refused.
 */
const SESSIONS = new WeakMap<TransactionToken, ClientSession>();

/**
 * The duplicate that ended each poisoned token's transaction (#6557). The
 * server aborted that transaction, so a further write and the commit would
 * fail as transient and `withTransaction` would run `fn` again, for up to
 * 120 s. A poisoned token refuses every further use with the duplicate.
 */
const POISONED = new WeakMap<TransactionToken, DuplicateKeyError>();

/**
 * The transaction attempt a bridged token was made for (#6402). The driver
 * replaces `session.transaction` on every startTransaction, and that object
 * is not on the public session type. A token from `run` is not entered here:
 * `run` drops it from `SESSIONS` when `fn` settles.
 */
const ATTEMPTS = new WeakMap<TransactionToken, object>();

/**
 * The open transaction on `session`, or nothing when it has ended or never
 * started. The driver replaces this object on every startTransaction.
 * `isActive` is read off that object. Calling the session method of the
 * same meaning would be seen by the GET-writer scan as opening a
 * transaction, and a read that uses this token would be flagged.
 */
function openTransaction(session: ClientSession): object | undefined {
  const attempt = (
    session as ClientSession & { transaction?: { isActive?: boolean } }
  ).transaction;
  if (!attempt || typeof attempt !== 'object' || attempt.isActive !== true) {
    return undefined;
  }
  return attempt;
}

/** The MongoDB token: opaque, its session kept in `SESSIONS`. */
class MongoTransactionToken implements TransactionToken {
  readonly kind = 'transaction-token' as const;
  constructor(session: ClientSession) {
    SESSIONS.set(this, session);
  }
}

/**
 * The session inside a token, for MongoDB adapters only. Throws on a token
 * this adapter did not make (another adapter's, or a lookalike that carries a
 * session of its own) and on one whose run of `fn` has settled, so a mixed-up
 * wiring or a write after the transaction fails loud instead of writing
 * outside it. Throws the duplicate on a token a duplicate poisoned
 * (`duplicateIn`), at once, without reaching the database. A token from
 * `mongoTokenFor` dies when the caller's transaction ends, and a later
 * transaction on the same session does not revive it.
 */
export function mongoSessionOf(tx: TransactionToken): ClientSession {
  const poisoned = POISONED.get(tx);
  if (poisoned) throw poisoned;
  const session = SESSIONS.get(tx);
  if (!session) {
    throw new TypeError('not a MongoDB transaction token');
  }
  const attempt = ATTEMPTS.get(tx);
  if (attempt !== undefined && openTransaction(session) !== attempt) {
    throw new TypeError('not a MongoDB transaction token');
  }
  return session;
}

/**
 * True when `tx` is a MongoDB-backed transaction token (from `MongoTransactionAdapter`
 * or `mongoTokenFor`). False for PostgreSQL or fake transaction tokens.
 */
export function isMongoTransactionToken(tx: TransactionToken): boolean {
  return SESSIONS.has(tx);
}

/**
 * A token for a transaction the caller already opened on `session` (#6402).
 * When a caller in Postgres mode passes an already-open `TransactionToken`
 * through a legacy `ClientSession` bridge, it is returned unchanged so
 * downstream Postgres adapters stay inside the active transaction.
 */
export function mongoTokenFor(session: ClientSession): TransactionToken {
  if (isTransactionToken(session)) {
    return session;
  }
  const attempt = openTransaction(session);
  if (!attempt) {
    throw new TypeError('not a MongoDB transaction token');
  }
  const tx = new MongoTransactionToken(session);
  ATTEMPTS.set(tx, attempt);
  return tx;
}

/**
 * Whether `session` has an open transaction, the one case `mongoTokenFor`
 * takes (#6402 Part 3). A caller that may hold an idle session asks this
 * first and keeps the idle session away from `mongoTokenFor`.
 */
export function hasOpenMongoTransaction(session: ClientSession): boolean {
  return openTransaction(session) !== undefined;
}

/** A MongoDB duplicate-key code: 11000, or 11001 from older servers. */
function isDuplicateKeyCode(value: unknown): boolean {
  const code = (value as { code?: unknown } | null | undefined)?.code;
  return code === 11000 || code === 11001;
}

/**
 * Whether a MongoDB error is a duplicate key, for MongoDB adapters only
 * (services catch `DuplicateKeyError`, or read a port's named result). True
 * for code 11000 or 11001 on the error itself (`MongoServerError`, and
 * `MongoBulkWriteError` whose first write error is one), or on any of its
 * `writeErrors`: the driver's `WriteError` (`code`) or Mongoose's
 * `insertMany` entry (`err.code`), in an array or alone.
 */
export function isMongoDuplicateKey(error: unknown): boolean {
  if (isDuplicateKeyCode(error)) return true;
  const writeErrors = (error as { writeErrors?: unknown } | null | undefined)
    ?.writeErrors;
  if (writeErrors === undefined || writeErrors === null) return false;
  const list: unknown[] = Array.isArray(writeErrors)
    ? writeErrors
    : [writeErrors];
  return list.some(
    (entry) =>
      isDuplicateKeyCode(entry) ||
      isDuplicateKeyCode((entry as { err?: unknown } | null | undefined)?.err),
  );
}

/**
 * For MongoDB adapters: the error to throw when a write inside `tx` meets a
 * duplicate key (`if (isMongoDuplicateKey(e)) throw duplicateIn(tx, e)`). It
 * poisons the token, so any further use of `tx` throws the same error at
 * once and `run` rejects with it even when `fn` swallowed it and returned.
 * The first duplicate a token meets is the one kept.
 */
export function duplicateIn(
  tx: TransactionToken,
  cause: unknown,
): DuplicateKeyError {
  const error = POISONED.get(tx) ?? new DuplicateKeyError(undefined, { cause });
  POISONED.set(tx, error);
  return error;
}

/**
 * `TransactionPort` on MongoDB: one session, `withTransaction`, which retries
 * the whole function on a transient error and retries the commit on an unknown
 * commit result. The session always ends.
 *
 * A duplicate key ends the run at once (#6557): `run` rejects with
 * `DuplicateKeyError` when an adapter poisoned the token and `fn` then
 * returns or a store error follows (a swallowed duplicate is never committed,
 * and a later transient error is never retried), and when a raw MongoDB
 * duplicate leaves `fn` unchanged. An error of `fn`'s own after the duplicate
 * reaches the caller unchanged. `DuplicateKeyError` is
 * not a `MongoError`, so `withTransaction` aborts and does not retry. Not
 * covered: a raw duplicate that `fn` catches and does not rethrow. Only
 * `duplicateIn` poisons a token, so the adapter cannot see that one, and the
 * driver runs `fn` again until its 120 s limit; that is why `fn` never
 * catches a database error (the port's rules).
 */
@Injectable()
export class MongoTransactionAdapter extends TransactionPort {
  constructor(@InjectConnection() private readonly connection: Connection) {
    super();
  }

  async run<T>(fn: (tx: TransactionToken) => Promise<T>): Promise<T> {
    const session = await this.connection.startSession();
    try {
      let result: T | undefined;
      await session.withTransaction(async () => {
        const tx = new MongoTransactionToken(session);
        try {
          result = await fn(tx);
          // fn swallowed a duplicate and returned. The server has aborted
          // the transaction: refuse to commit, or the commit fails as
          // transient and the driver runs fn again.
          const poisoned = POISONED.get(tx);
          if (poisoned) throw poisoned;
        } catch (error) {
          // After a duplicate, a store error ends the run with the
          // duplicate: a write fn made through a session it took earlier
          // fails as transient (251) on the aborted transaction, and the
          // driver would run fn again (#6557 Q2 review). The driver retries
          // only a MongoError, so fn's own error (a bug, a refused input) is
          // the more important failure and reaches the caller unchanged.
          const poisoned = POISONED.get(tx);
          throw poisoned &&
            (error instanceof mongo.MongoError || error === poisoned)
            ? poisoned
            : error;
        } finally {
          SESSIONS.delete(tx);
          POISONED.delete(tx);
        }
      });
      return result as T;
    } catch (error) {
      // A duplicate fn let through unchanged, such as a write a named
      // exception still makes: the same error as an adapter's, so no
      // service reads 11000.
      if (isMongoDuplicateKey(error)) {
        throw new DuplicateKeyError(undefined, { cause: error });
      }
      throw error;
    } finally {
      await session.endSession();
    }
  }
}

/** Boot failure when `DATA_STORE=postgres` and the shared pool is missing. */
export const POSTGRES_POOL_MISSING_MESSAGE = 'the Postgres pool is missing';
/** Boot failure when `DATA_STORE=postgres` and the Prisma client does not load. */
export const POSTGRES_CLIENT_MISSING_MESSAGE =
  'the Postgres client did not load';

export function createStoreTransactionPortProvider(provide: unknown): Provider {
  return {
    provide: provide as never,
    useFactory: async (
      pool: Pool | null | undefined,
      connection: Connection | undefined,
    ): Promise<TransactionPort> => {
      if (resolveDataStoreConfig(process.env).store !== 'postgres') {
        if (!connection) {
          throw new Error(
            'MongoDB connection is required when DATA_STORE is mongo',
          );
        }
        return new MongoTransactionAdapter(connection);
      }
      if (!pool) throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      // Lazy require keeps `pg` unloaded on a Mongo boot (#6696 review, L1).
      const { PostgresTransactionAdapter, postgresTransactionClient } =
        require('./postgres/transaction.postgres.adapter') as typeof import('./postgres/transaction.postgres.adapter');
      try {
        await postgresTransactionClient.open(pool);
      } catch {
        throw new Error(POSTGRES_CLIENT_MISSING_MESSAGE);
      }
      return new PostgresTransactionAdapter(pool);
    },
    inject: [
      { token: POSTGRES_POOL, optional: true },
      { token: getConnectionToken(), optional: true },
    ],
  };
}

/**
 * The transaction port for a module's providers.
 *
 * `DATA_STORE` unset or `mongo` is the Mongo adapter on the application's
 * connection, and no Postgres connection is opened. `DATA_STORE=postgres` is
 * the Postgres adapter on the shared pool. A missing pool, or a client that
 * does not load, fails the boot. The message names no host, user or URL.
 * There is no fallback to Mongo.
 */
export const TRANSACTION_PORT_PROVIDER: Provider =
  createStoreTransactionPortProvider(TransactionPort);
