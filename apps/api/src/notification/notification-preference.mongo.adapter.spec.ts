import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { Types } from 'mongoose';

import {
  MongoNotificationPreferenceAdapter,
  NOTIFICATION_PREFERENCE_PORT_PROVIDER,
} from './notification-preference.mongo.adapter';
import { NotificationPreferencePort } from './notification-preference.port';

/**
 * #6400 Part 2: what the preference adapter sends, call for call, checked in
 * CI with no database. The real-MongoDB contract is
 * `notification-preference.port.contract.mongo.spec.ts`.
 */
const USER = new Types.ObjectId();

function leanQuery(row: unknown) {
  const query = {
    lean: jest.fn().mockReturnThis(),
    then: (ok: (value: unknown) => unknown) => Promise.resolve(row).then(ok),
  };
  return query;
}

describe('MongoNotificationPreferenceAdapter queries', () => {
  it('findByUser: findOne by user_id, lean, and the row as it came', async () => {
    const row = { user_id: USER, email_enabled: true };
    const query = leanQuery(row);
    const model = { findOne: jest.fn(() => query) };

    const answer = await new MongoNotificationPreferenceAdapter(
      model as never,
    ).findByUser(USER);

    expect(model.findOne).toHaveBeenCalledWith({ user_id: USER });
    expect(query.lean).toHaveBeenCalledTimes(1);
    expect(answer).toBe(row);
  });

  it('upsert: findOneAndUpdate by user_id, $set of exactly the given flags, upsert with defaults on insert, row after, lean', async () => {
    const row = { user_id: USER, push_enabled: true };
    const query = leanQuery(row);
    const model = { findOneAndUpdate: jest.fn(() => query) };

    const answer = await new MongoNotificationPreferenceAdapter(
      model as never,
    ).upsert(USER, { push_enabled: true });

    expect(model.findOneAndUpdate).toHaveBeenCalledWith(
      { user_id: USER },
      { $set: { push_enabled: true } },
      { returnDocument: 'after', upsert: true, setDefaultsOnInsert: true },
    );
    expect(query.lean).toHaveBeenCalledTimes(1);
    expect(answer).toBe(row);
  });

  it('answers null as null for both methods', async () => {
    const model = {
      findOne: jest.fn(() => leanQuery(null)),
      findOneAndUpdate: jest.fn(() => leanQuery(null)),
    };
    const port = new MongoNotificationPreferenceAdapter(model as never);
    await expect(port.findByUser(USER)).resolves.toBeNull();
    await expect(
      port.upsert(USER, { email_enabled: false }),
    ).resolves.toBeNull();
  });

  it('the provider binds the port to this adapter', () => {
    const provider = NOTIFICATION_PREFERENCE_PORT_PROVIDER as {
      provide: unknown;
      useFactory: (pool: unknown, model: unknown) => unknown;
    };
    expect(provider.provide).toBe(NotificationPreferencePort);
    expect(provider.useFactory(null, {})).toBeInstanceOf(
      MongoNotificationPreferenceAdapter,
    );
    expect(() => provider.useFactory(null, undefined)).toThrow();
  });
});

/**
 * #6400 Part 18: the two member-id reads of `CampaignOutboxConsumerService`,
 * call for call. One goes through the Mongoose model, one through the native
 * collection, and each spec fails if the other is called.
 */
describe('MongoNotificationPreferenceAdapter member-id reads (#6400 Part 18)', () => {
  const A = new Types.ObjectId();
  const B = new Types.ObjectId();

  function modelWithDistinct(answer: unknown = [A]) {
    const nativeDistinct = jest.fn(async (..._args: unknown[]) => answer);
    const mongooseDistinct = jest.fn(async (..._args: unknown[]) => answer);
    return {
      mongooseDistinct,
      nativeDistinct,
      model: {
        distinct: mongooseDistinct,
        collection: { distinct: nativeDistinct },
      },
    };
  }

  it.each(['push_enabled', 'email_enabled'] as const)(
    'optedInMemberIds(%s): model.distinct of user_id with the chunk in $in and the field true, and not the native collection',
    async (field) => {
      const { model, mongooseDistinct, nativeDistinct } = modelWithDistinct();
      const answer = await new MongoNotificationPreferenceAdapter(
        model as never,
      ).optedInMemberIds([A, B], field);
      expect(mongooseDistinct).toHaveBeenCalledTimes(1);
      expect(mongooseDistinct.mock.calls[0]).toStrictEqual([
        'user_id',
        { user_id: { $in: [A, B] }, [field]: true },
      ]);
      expect(nativeDistinct).not.toHaveBeenCalled();
      expect(answer).toEqual([A]);
    },
  );

  it('optedInMemberIds: the ids are answered as the store gave them (the same array)', async () => {
    const stored = [A, B];
    const { model } = modelWithDistinct(stored);
    await expect(
      new MongoNotificationPreferenceAdapter(model as never).optedInMemberIds(
        [A, B],
        'push_enabled',
      ),
    ).resolves.toBe(stored);
  });

  it('optedInMemberIds: an empty chunk still sends the query, with an empty $in', async () => {
    const { model, mongooseDistinct } = modelWithDistinct([]);
    await expect(
      new MongoNotificationPreferenceAdapter(model as never).optedInMemberIds(
        [],
        'push_enabled',
      ),
    ).resolves.toEqual([]);
    expect(mongooseDistinct.mock.calls[0]).toStrictEqual([
      'user_id',
      { user_id: { $in: [] }, push_enabled: true },
    ]);
  });

  it('optedInMemberIds: the chunk is copied into $in, not passed by reference', async () => {
    const chunk = [A];
    const { model, mongooseDistinct } = modelWithDistinct();
    await new MongoNotificationPreferenceAdapter(
      model as never,
    ).optedInMemberIds(chunk, 'push_enabled');
    const filter = mongooseDistinct.mock.calls[0][1] as {
      user_id: { $in: unknown[] };
    };
    expect(filter.user_id.$in).not.toBe(chunk);
  });

  it.each([true, false])(
    'inAppMarketingMemberIds(%p): model.collection.distinct (the native driver) of user_id with the chunk in $in and marketing_in_app_enabled equal to the value, and not model.distinct',
    async (value) => {
      const { model, mongooseDistinct, nativeDistinct } = modelWithDistinct();
      const answer = await new MongoNotificationPreferenceAdapter(
        model as never,
      ).inAppMarketingMemberIds([A, B], value);
      expect(nativeDistinct).toHaveBeenCalledTimes(1);
      expect(nativeDistinct.mock.calls[0]).toStrictEqual([
        'user_id',
        { user_id: { $in: [A, B] }, marketing_in_app_enabled: value },
      ]);
      expect(mongooseDistinct).not.toHaveBeenCalled();
      expect(answer).toEqual([A]);
    },
  );

  it('inAppMarketingMemberIds: an empty chunk still sends the native query, with an empty $in', async () => {
    const { model, nativeDistinct } = modelWithDistinct([]);
    await expect(
      new MongoNotificationPreferenceAdapter(
        model as never,
      ).inAppMarketingMemberIds([], true),
    ).resolves.toEqual([]);
    expect(nativeDistinct.mock.calls[0]).toStrictEqual([
      'user_id',
      { user_id: { $in: [] }, marketing_in_app_enabled: true },
    ]);
  });

  it('a store failure is thrown from each read, never an empty answer', async () => {
    const failure = new Error('socket');
    const model = {
      distinct: jest.fn(async () => {
        throw failure;
      }),
      collection: {
        distinct: jest.fn(async () => {
          throw failure;
        }),
      },
    };
    const port = new MongoNotificationPreferenceAdapter(model as never);
    await expect(port.optedInMemberIds([A], 'push_enabled')).rejects.toBe(
      failure,
    );
    await expect(port.inAppMarketingMemberIds([A], true)).rejects.toBe(failure);
  });

  it('reads no clock: no Date.now call, and no clock read in the adapter source', async () => {
    const now = jest.spyOn(Date, 'now');
    const { model } = modelWithDistinct();
    const port = new MongoNotificationPreferenceAdapter(model as never);
    await port.optedInMemberIds([A], 'push_enabled');
    await port.inAppMarketingMemberIds([A], true);
    expect(now).not.toHaveBeenCalled();
    now.mockRestore();
    const source = readFileSync(
      join(__dirname, 'notification-preference.mongo.adapter.ts'),
      'utf8',
    );
    expect(source).not.toMatch(/new Date\(\s*\)|Date\.now\(|performance\.now/);
  });
});
