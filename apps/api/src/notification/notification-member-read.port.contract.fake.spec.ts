import { Types } from 'mongoose';

import { createFakeUserRead } from 'src/user/testing/fake-user-read';

import {
  MongoNotificationMemberReadAdapter,
  NOTIFICATION_MEMBER_READ_PORT_PROVIDER,
} from './notification-member-read.mongo.adapter';
import {
  DISPATCH_MEMBER_FIELDS,
  NotificationMemberReadPort,
} from './notification-member-read.port';
import { describeNotificationMemberReadPortContract } from './notification-member-read.port.contract';

/**
 * #6400 Part 24a: the member read port's shared contract, run in CI.
 * `notification-member-read.port.contract.mongo.spec.ts` runs the same suite
 * on a real MongoDB replica set and stays the authority, but it skips in CI.
 * Here the real adapter runs over the in-memory users fake, which casts `_id`
 * the way Mongoose does and no other field, and answers every stored field
 * to a read whose projection was dropped.
 */

const STORE_DOWN = 'database unavailable';

/** A model whose every read fails, as a database that is down. */
function brokenModel(): unknown {
  const failure = () => Promise.reject(new Error(STORE_DOWN));
  const query: Record<string, unknown> = {
    select: () => query,
    lean: () => query,
    exec: failure,
    then: (
      onFulfilled?: (value: unknown) => unknown,
      onRejected?: (reason: unknown) => unknown,
    ) => failure().then(onFulfilled, onRejected),
    catch: (onRejected?: (reason: unknown) => unknown) =>
      failure().catch(onRejected),
  };
  return new Proxy({}, { get: () => () => query });
}

describe('MongoNotificationMemberReadAdapter on the fake store (CI)', () => {
  const fake = createFakeUserRead();

  describeNotificationMemberReadPortContract('fake store', () => ({
    port: () => new MongoNotificationMemberReadAdapter(fake.model as never),
    reset: async () => {
      fake.reset();
    },
    store: async (row) => {
      fake.insert({ ...row });
    },
    brokenPort: () =>
      new MongoNotificationMemberReadAdapter(brokenModel() as never),
    isStoreDownError: (error) =>
      error instanceof Error && error.message === STORE_DOWN,
  }));
});

/**
 * The exact calls the adapter sends, which a fake that answers the same rows
 * for two different queries cannot tell apart. Each is the call the service
 * sent on main.
 */
describe('MongoNotificationMemberReadAdapter calls (#6400 Part 24a)', () => {
  const MEMBER = new Types.ObjectId('6400240a0000000000000001');

  function chain(answer: unknown) {
    const query = {
      select: jest.fn(() => query),
      lean: jest.fn(() => query),
      then: (ok: (value: unknown) => unknown, ko?: (e: unknown) => unknown) =>
        Promise.resolve(answer).then(ok, ko),
    };
    return query;
  }

  it('findDispatchMember sends findById(id).select(DISPATCH_MEMBER_FIELDS).lean()', async () => {
    const query = chain({ _id: MEMBER, email: 'a@example.test' });
    const model = { findById: jest.fn(() => query) };
    await new MongoNotificationMemberReadAdapter(
      model as never,
    ).findDispatchMember(MEMBER);
    expect(model.findById).toHaveBeenCalledWith(MEMBER);
    expect(query.select).toHaveBeenCalledWith(DISPATCH_MEMBER_FIELDS);
    expect(query.lean).toHaveBeenCalledTimes(1);
  });

  it('keeps the nine dispatch fields the service has always selected', () => {
    expect(DISPATCH_MEMBER_FIELDS).toStrictEqual({
      anonymized_at: 1,
      email: 1,
      email_verified: 1,
      locale: 1,
      email_undeliverable_at: 1,
      email_undeliverable_reason: 1,
      email_undeliverable_fingerprint: 1,
      market: 1,
      id_line: 1,
    });
  });

  it('findLocale sends findById(id).select({ locale: 1 }).lean()', async () => {
    const query = chain({ _id: MEMBER, locale: 'th' });
    const model = { findById: jest.fn(() => query) };
    await new MongoNotificationMemberReadAdapter(model as never).findLocale(
      MEMBER,
    );
    expect(model.findById).toHaveBeenCalledWith(MEMBER);
    expect(query.select).toHaveBeenCalledWith({ locale: 1 });
    expect(query.lean).toHaveBeenCalledTimes(1);
  });

  it('existsById sends exists({ _id: id }) and answers its truthiness', async () => {
    const model = {
      exists: jest
        .fn()
        .mockResolvedValueOnce({ _id: MEMBER })
        .mockResolvedValueOnce(null),
    };
    const port = new MongoNotificationMemberReadAdapter(model as never);
    await expect(port.existsById(MEMBER)).resolves.toBe(true);
    await expect(port.existsById(MEMBER)).resolves.toBe(false);
    expect(model.exists).toHaveBeenNthCalledWith(1, { _id: MEMBER });
    expect(model.exists).toHaveBeenNthCalledWith(2, { _id: MEMBER });
  });

  it('findMergeLink sends the read refuseIfMerged sends: findOne by _id, the pointer projection, lean', async () => {
    const model = {
      findOne: jest.fn(async () => ({ _id: MEMBER })),
    };
    await new MongoNotificationMemberReadAdapter(model as never).findMergeLink(
      MEMBER,
    );
    expect(model.findOne).toHaveBeenCalledTimes(1);
    expect(model.findOne.mock.calls[0]).toStrictEqual([
      { _id: MEMBER },
      { _id: 1, merged_into_user_id: 1 },
      { lean: true },
    ]);
  });

  it('findChannels sends findById(id).lean() with no projection, as the preference service did', async () => {
    const query = chain({ _id: MEMBER, email: 'a@example.test' });
    const model = { findById: jest.fn(() => query) };
    await new MongoNotificationMemberReadAdapter(model as never).findChannels(
      MEMBER,
    );
    expect(model.findById).toHaveBeenCalledWith(MEMBER);
    expect(query.select).not.toHaveBeenCalled();
    expect(query.lean).toHaveBeenCalledTimes(1);
  });

  it('the provider binds the port to this adapter', () => {
    const provider = NOTIFICATION_MEMBER_READ_PORT_PROVIDER as {
      provide: unknown;
      useFactory: (pool: unknown, model: unknown) => unknown;
    };
    expect(provider.provide).toBe(NotificationMemberReadPort);
    expect(provider.useFactory(null, {})).toBeInstanceOf(
      MongoNotificationMemberReadAdapter,
    );
    expect(() => provider.useFactory(null, undefined)).toThrow();
  });
});
