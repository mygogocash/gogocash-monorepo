import { Injectable, type Provider } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import type { ClientSession, Connection } from 'mongoose';

import { TransactionPort, type TransactionToken } from './transaction.port';

/** The MongoDB token: the session, hidden behind the port's opaque type. */
class MongoTransactionToken implements TransactionToken {
  readonly kind = 'transaction-token' as const;
  constructor(readonly session: ClientSession) {}
}

/**
 * The session inside a token, for MongoDB adapters only. Throws on a token
 * from another adapter, so a mixed-up wiring fails loud instead of writing
 * outside the transaction.
 */
export function mongoSessionOf(tx: TransactionToken): ClientSession {
  if (!(tx instanceof MongoTransactionToken)) {
    throw new TypeError('not a MongoDB transaction token');
  }
  return tx.session;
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
        result = await fn(new MongoTransactionToken(session));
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
