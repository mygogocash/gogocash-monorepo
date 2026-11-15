import { Injectable, type Provider } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import type { ClientSession, Connection } from 'mongoose';

import { TransactionPort, type TransactionToken } from './transaction.port';

/**
 * The session of each live token this adapter made. Module-private: a token
 * holds no readable session (no property, key or serialised field), so
 * `mongoSessionOf` is the only way to it, which the model-injection lint
 * watches by name. A token is live only while its run of `fn` has not
 * settled: one kept after it, or from an attempt the driver retried, is
 * refused.
 */
const SESSIONS = new WeakMap<TransactionToken, ClientSession>();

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
 * outside it.
 */
export function mongoSessionOf(tx: TransactionToken): ClientSession {
  const session = SESSIONS.get(tx);
  if (!session) {
    throw new TypeError('not a MongoDB transaction token');
  }
  return session;
}

/**
 * `TransactionPort` on MongoDB: one session, `withTransaction`, which retries
 * the whole function on a transient error and retries the commit on an unknown
 * commit result. The session always ends.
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
        } finally {
          SESSIONS.delete(tx);
        }
      });
      return result as T;
    } finally {
      await session.endSession();
    }
  }
}

/** The transaction port, on MongoDB, for a module's providers. */
export const TRANSACTION_PORT_PROVIDER: Provider = {
  provide: TransactionPort,
  useClass: MongoTransactionAdapter,
};
