import {
  MongoNotificationSkipCountAdapter,
  NOTIFICATION_SKIP_COUNT_PORT_PROVIDER,
} from './notification-skip-count.mongo.adapter';
import { NotificationSkipCountPort } from './notification-skip-count.port';

/** #6400 Part 2: what the skip count adapter sends, checked with no database. */
const KEY = {
  day: '2026-11-10',
  event_key: 'withdrawal.paid',
  channel: 'email',
  reason: 'opted_out',
};
const UNIQUE = {
  name: 'notification_skip_count_unique_v1',
  key: { day: 1, event_key: 1, channel: 1, reason: 1 },
  unique: true,
};

describe('MongoNotificationSkipCountAdapter queries', () => {
  it('increment: updateOne on exactly the key, $inc count by 1, upsert with the given maxTimeMS, exec', async () => {
    const exec = jest.fn().mockResolvedValue({});
    const model = { updateOne: jest.fn(() => ({ exec })) };

    await expect(
      new MongoNotificationSkipCountAdapter(model as never).increment(KEY, {
        maxTimeMS: 1_000,
      }),
    ).resolves.toBeUndefined();

    expect(model.updateOne).toHaveBeenCalledWith(
      KEY,
      { $inc: { count: 1 } },
      { upsert: true, maxTimeMS: 1_000 },
    );
    expect(exec).toHaveBeenCalledTimes(1);
  });

  it('uniqueKeyReady: lists the collection indexes with the maxTimeMS and answers whether the unique key is among them', async () => {
    const indexes = jest
      .fn()
      .mockResolvedValueOnce([{ name: '_id_', key: { _id: 1 } }, UNIQUE])
      .mockResolvedValueOnce([{ name: '_id_', key: { _id: 1 } }]);
    const port = new MongoNotificationSkipCountAdapter({
      collection: { indexes },
    } as never);

    await expect(port.uniqueKeyReady({ maxTimeMS: 1_000 })).resolves.toBe(true);
    await expect(port.uniqueKeyReady({ maxTimeMS: 1_000 })).resolves.toBe(
      false,
    );
    expect(indexes).toHaveBeenCalledWith({ maxTimeMS: 1_000 });
  });

  it('uniqueKeyReady: a missing collection is false, any other failure throws', async () => {
    const missing = Object.assign(new Error('ns not found'), { code: 26 });
    const gone = new MongoNotificationSkipCountAdapter({
      collection: { indexes: jest.fn().mockRejectedValue(missing) },
    } as never);
    await expect(gone.uniqueKeyReady({ maxTimeMS: 1 })).resolves.toBe(false);

    const down = new MongoNotificationSkipCountAdapter({
      collection: { indexes: jest.fn().mockRejectedValue(new Error('socket')) },
    } as never);
    await expect(down.uniqueKeyReady({ maxTimeMS: 1 })).rejects.toThrow(
      'socket',
    );
  });

  it('uniqueKeyReady: with no options the listing is sent with no arguments, as before the move', async () => {
    const indexes = jest.fn().mockResolvedValue([UNIQUE]);
    await expect(
      new MongoNotificationSkipCountAdapter({
        collection: { indexes },
      } as never).uniqueKeyReady(),
    ).resolves.toBe(true);
    expect(indexes).toHaveBeenCalledWith();
  });

  it('skipTotalsByMessage: aggregate of exactly the day match and the group, with the maxTimeMS, and the buckets as they came', async () => {
    const buckets = [
      {
        _id: {
          event_key: 'withdrawal.paid',
          channel: 'email',
          reason: 'opted_out',
        },
        count: 5,
        first_day: '2026-10-20',
      },
    ];
    const option = jest.fn().mockResolvedValue(buckets);
    const model = { aggregate: jest.fn(() => ({ option })) };

    const answer = await new MongoNotificationSkipCountAdapter(
      model as never,
    ).skipTotalsByMessage(
      { fromDay: '2026-10-17', toDay: '2026-11-15' },
      { maxTimeMS: 10_000 },
    );

    expect(model.aggregate).toHaveBeenCalledTimes(1);
    expect(model.aggregate).toHaveBeenCalledWith([
      { $match: { day: { $gte: '2026-10-17', $lte: '2026-11-15' } } },
      {
        $group: {
          _id: {
            event_key: '$event_key',
            channel: '$channel',
            reason: '$reason',
          },
          count: { $sum: '$count' },
          first_day: { $min: '$day' },
        },
      },
    ]);
    expect(option).toHaveBeenCalledWith({ maxTimeMS: 10_000 });
    expect(answer).toBe(buckets);
  });

  it('skipTotalsByMessage: an empty answer is an empty array, a failure throws', async () => {
    const none = { aggregate: () => ({ option: async () => [] }) };
    await expect(
      new MongoNotificationSkipCountAdapter(none as never).skipTotalsByMessage(
        { fromDay: 'a', toDay: 'b' },
        { maxTimeMS: 1 },
      ),
    ).resolves.toEqual([]);
    const down = {
      aggregate: () => ({ option: () => Promise.reject(new Error('socket')) }),
    };
    await expect(
      new MongoNotificationSkipCountAdapter(down as never).skipTotalsByMessage(
        { fromDay: 'a', toDay: 'b' },
        { maxTimeMS: 1 },
      ),
    ).rejects.toThrow('socket');
  });

  it('the provider binds the port to this adapter', () => {
    const provider = NOTIFICATION_SKIP_COUNT_PORT_PROVIDER as {
      provide: unknown;
      useFactory: (pool: unknown, model: unknown) => unknown;
    };
    expect(provider.provide).toBe(NotificationSkipCountPort);
    expect(provider.useFactory(null, {})).toBeInstanceOf(
      MongoNotificationSkipCountAdapter,
    );
    expect(() => provider.useFactory(null, undefined)).toThrow();
  });
});
