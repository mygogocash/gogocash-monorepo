import { Types } from 'mongoose';

import { MongoQuestOutboxAdapter } from './quest-outbox.mongo.adapter';
import { describeQuestOutboxPortContract } from './quest-outbox.port.contract';
import {
  FakeQuestOutboxStore,
  throwingQuestOutboxModel,
} from './testing/fake-quest-outbox';

/**
 * The port contract on the real adapter over the in-memory store, so CI
 * (which skips the replica-set spec) still runs it (#6403 Part 1).
 */
describe('MongoQuestOutboxAdapter on the fake store (#6403)', () => {
  const store = new FakeQuestOutboxStore();

  describeQuestOutboxPortContract('fake', () => ({
    port: () => new MongoQuestOutboxAdapter(store as never),
    reset: async () => {
      store.rows.length = 0;
    },
    stored: async () =>
      store.rows.map((row) => {
        const copy: Record<string, unknown> = { ...row };
        delete copy._id;
        delete copy.__v;
        delete copy.createdAt;
        delete copy.updatedAt;
        return copy;
      }),
    brokenPort: () =>
      new MongoQuestOutboxAdapter(throwingQuestOutboxModel() as never),
    idOf: async (sourceEventId) => {
      const row = store.rows.find(
        (entry) => entry.source_event_id === sourceEventId,
      );
      if (!row) throw new Error(`no fake row for ${sourceEventId}`);
      return row._id;
    },
  }));

  it('an ObjectId does not match the same hex as a string', () => {
    const id = new Types.ObjectId();
    store.rows.push({
      _id: id,
      source_type: 'account_registration',
      source_event_id: 'typed',
      status: 'retryable',
      available_at: new Date('2026-11-01T00:00:00.000Z'),
      createdAt: new Date('2026-11-01T00:00:00.000Z'),
    });
    const found = store.find({ _id: id.toHexString() });
    return expect(found.lean()).resolves.toEqual([]);
  });
});
