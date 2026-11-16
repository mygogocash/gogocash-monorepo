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
    expect(NOTIFICATION_PREFERENCE_PORT_PROVIDER).toEqual({
      provide: NotificationPreferencePort,
      useClass: MongoNotificationPreferenceAdapter,
    });
  });
});
