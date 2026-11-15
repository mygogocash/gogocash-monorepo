import type { ClientSession, Connection } from 'mongoose';

import {
  MongoTransactionAdapter,
  mongoSessionOf,
} from './transaction.mongo.adapter';
import type { TransactionToken } from './transaction.port';

/**
 * #6395 Part 4 review: the token keeps its session to itself, so
 * `mongoSessionOf` is the only way to reach it (and the model-injection lint
 * can watch that one name). The real-MongoDB contract is in
 * `transaction.contract.mongo.spec.ts`.
 */
describe('MongoTransactionAdapter token', () => {
  function adapterWithSession() {
    const session = {
      withTransaction: jest.fn(async (work: () => Promise<unknown>) => work()),
      endSession: jest.fn(async () => undefined),
    } as unknown as ClientSession;
    const connection = {
      startSession: jest.fn(async () => session),
    } as unknown as Connection;
    return { adapter: new MongoTransactionAdapter(connection), session };
  }

  it('exposes no session: no property, key, symbol or serialised field holds it', async () => {
    const { adapter, session } = adapterWithSession();
    await adapter.run(async (tx) => {
      expect(Reflect.ownKeys(tx)).toEqual(['kind']);
      expect(
        (tx as unknown as Record<string, unknown>).session,
      ).toBeUndefined();
      expect(Object.values(tx)).not.toContain(session);
      expect(JSON.parse(JSON.stringify(tx))).toEqual({
        kind: 'transaction-token',
      });
    });
  });

  it('gives the transaction’s own session through mongoSessionOf, and only for its own tokens', async () => {
    const { adapter, session } = adapterWithSession();
    let seen: TransactionToken | undefined;
    await adapter.run(async (tx) => {
      seen = tx;
      expect(mongoSessionOf(tx)).toBe(session);
    });
    expect(mongoSessionOf(seen!)).toBe(session);
    expect(() => mongoSessionOf({ kind: 'transaction-token' })).toThrow(
      'not a MongoDB transaction token',
    );
    const lookalike = Object.assign(
      Object.create(Object.getPrototypeOf(seen)),
      {
        kind: 'transaction-token',
        session,
      },
    ) as TransactionToken;
    expect(() => mongoSessionOf(lookalike)).toThrow(
      'not a MongoDB transaction token',
    );
  });
});
