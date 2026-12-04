import {
  MongoTransactionAdapter,
  mongoTokenFor,
} from 'src/data-access/transaction.mongo.adapter';

import { MongoAdminActivityAdapter } from './admin-activity.mongo.adapter';
import { describeAdminActivityPortContract } from './admin-activity.port.contract';
import {
  fakeAdminActivityStore,
  isFakeActivityDown,
} from './testing/fake-admin-activity-store';

/**
 * #6402 Part 3: the admin audit log port's contract on the real MongoDB
 * adapter and the real transaction adapter, over in-memory stand-ins for the
 * event model and the connection (`testing/fake-admin-activity-store.ts`),
 * so the contract runs in CI, where the real-MongoDB spec skips.
 */
describeAdminActivityPortContract('in-memory stand-ins (CI)', () => {
  const store = fakeAdminActivityStore();
  return {
    port: () => new MongoAdminActivityAdapter(store.model as never),
    transactions: () => new MongoTransactionAdapter(store.connection as never),
    reset: async () => store.clear(),
    store: async (rows) => store.insert(rows),
    stored: async () => store.stored(),
    idOf: (hex) => hex,
    brokenPort: () => new MongoAdminActivityAdapter(store.brokenModel as never),
    isStoreDownError: isFakeActivityDown,
    callerTransaction: async (fn) => {
      const session = await store.connection.startSession();
      try {
        session.startTransaction();
        try {
          await fn(mongoTokenFor(session as never));
        } catch (error) {
          await session.abortTransaction();
          throw error;
        }
        await session.commitTransaction();
      } finally {
        await session.endSession();
      }
    },
    idleSession: async (fn) => {
      const session = await store.connection.startSession();
      try {
        await fn(session as never);
      } finally {
        await session.endSession();
      }
    },
  };
});

describe('MongoAdminActivityAdapter on the in-memory stand-ins only', () => {
  it("sends the required insert on the caller's idle session, and on none without one", async () => {
    const store = fakeAdminActivityStore();
    const port = new MongoAdminActivityAdapter(store.model as never);
    const session = await store.connection.startSession();
    const row = {
      occurred_at: new Date('2026-11-15T07:08:00.000Z'),
      actor_type: 'system' as const,
      action: 'job.ran',
      entity_type: 'job',
      summary: 'A job ran',
      metadata: {},
    };
    await port.insertRequiredChange(row, null, session as never);
    await port.insertRequiredChange(row, null);
    expect(store.sessionsUsed).toHaveLength(2);
    expect(store.sessionsUsed[0]).toBe(session);
    expect(store.sessionsUsed[1]).toBeUndefined();
    await session.endSession();
  });
});
