import { Types } from 'mongoose';

import { MongoCustomerBillingAccountAdapter } from './customer-billing-account.mongo.adapter';
import { MongoGoGoPassBillingLedgerAdapter } from './gogopass-billing-ledger.mongo.adapter';
import { MongoGoGoPassBillingMemberDataAdapter } from './gogopass-billing-member-data.mongo.adapter';
import { MongoGoGoPassIndexReadinessAdapter } from './gogopass-index-readiness.mongo.adapter';
import {
  FakeIndexConnection,
  FakeLedgerModel,
  FakeUserModel,
} from './testing/fake-customer-billing-store';

/**
 * #6404 Part 1b: what each `customer-billing` adapter hands Mongoose, in CI,
 * where the real-MongoDB specs skip. Each read is main's call for call: the
 * method, the filter with its keys in main's order (compared as JSON text,
 * which keeps key order; an ObjectId prints as its hex), the projection, the
 * sort, `skip`, `limit`, `lean()` and whether `.exec()` runs. Each catch keeps
 * main's exact test: NamespaceNotFound by code 26 or by that code name, and a
 * duplicate by code 11000 only. Any other error comes back as the same object.
 * The recorded specs replay the resulting driver commands byte for byte.
 */
const HEX = '6404c0b10a00000000000001';
const RC = '6404abcd-0000-4000-8000-0000000000a1';
const MEMBER_READ_FIELDS =
  '_id event_type observed_at product_id new_product_id period_type store environment price_minor currency reason is_family_share purchased_at expires_at';

const text = (value: unknown) => JSON.stringify(value);

/** The member read filter main built, in main's key order. */
const memberFilter = (appUserId: string | null) => ({
  $and: [
    appUserId
      ? {
          $or: [
            { user_id: new Types.ObjectId(HEX) },
            { app_user_id: appUserId },
          ],
        }
      : { $or: [{ user_id: new Types.ObjectId(HEX) }] },
    { user_id: { $in: [null, new Types.ObjectId(HEX)] } },
  ],
});

describe('MongoCustomerBillingAccountAdapter (#6404 Part 1b)', () => {
  it('reads findById(id) then lean(), awaited without exec, with no projection', async () => {
    const users = new FakeUserModel();
    users.docs.push({
      _id: new Types.ObjectId(HEX),
      email: 'a@example.invalid',
    });
    await new MongoCustomerBillingAccountAdapter(users as never).findAccount(
      HEX,
    );
    expect(users.calls).toStrictEqual([
      { method: 'findById', args: [HEX], chain: [['lean'], ['then']] },
    ]);
  });

  it('hands Mongoose the id as given, so its own cast refuses bad text', async () => {
    const users = new FakeUserModel();
    const adapter = new MongoCustomerBillingAccountAdapter(users as never);
    await expect(adapter.findAccount('not-an-id')).rejects.toMatchObject({
      name: 'CastError',
    });
    expect(users.calls[0].args).toStrictEqual(['not-an-id']);
  });

  it('rethrows a store failure as the same object', async () => {
    const users = new FakeUserModel();
    const down = new Error('store down');
    users.failWith = down;
    await expect(
      new MongoCustomerBillingAccountAdapter(users as never).findAccount(HEX),
    ).rejects.toBe(down);
  });

  it('answers an id that is not stored as absent, so the service falls back to the id it was given', async () => {
    const adapter = new MongoCustomerBillingAccountAdapter({
      findById: () => ({
        lean: async () => ({ _id: null, email: 'a@example.invalid' }),
      }),
    } as never);
    await expect(adapter.findAccount(HEX)).resolves.toStrictEqual({
      email: 'a@example.invalid',
    });
  });
});

describe('MongoGoGoPassIndexReadinessAdapter (#6404 Part 1b)', () => {
  it('reads db.collection(name).indexes() once, with no option', async () => {
    const connection = new FakeIndexConnection();
    connection.collections.set('memberships', []);
    await new MongoGoGoPassIndexReadinessAdapter(
      connection as never,
    ).listIndexes('memberships');
    expect(connection.calls).toStrictEqual([
      { method: 'db.collection.indexes', args: ['memberships'], chain: [] },
    ]);
  });

  it.each([
    ['code 26 alone', { code: 26 }],
    ['the code name alone', { codeName: 'NamespaceNotFound' }],
  ])("answers 'missing' for NamespaceNotFound by %s", async (_name, error) => {
    const adapter = new MongoGoGoPassIndexReadinessAdapter({
      db: { collection: () => ({ indexes: () => Promise.reject(error) }) },
    } as never);
    await expect(adapter.listIndexes('users')).resolves.toBe('missing');
  });

  it.each([
    ['another code', Object.assign(new Error('view'), { code: 166 })],
    ['code 26 as text', { code: '26' }],
    ['a plain error', new Error('socket closed')],
  ])('rethrows %s as the same object', async (_name, error) => {
    const adapter = new MongoGoGoPassIndexReadinessAdapter({
      db: { collection: () => ({ indexes: () => Promise.reject(error) }) },
    } as never);
    await expect(adapter.listIndexes('users')).rejects.toBe(error);
  });

  it('rejects, sending nothing, when the connection has no database', async () => {
    await expect(
      new MongoGoGoPassIndexReadinessAdapter({
        db: undefined,
      } as never).listIndexes('users'),
    ).rejects.toThrow('The MongoDB connection has no database to read.');
  });
});

describe('MongoGoGoPassBillingLedgerAdapter (#6404 Part 1b)', () => {
  const setup = () => {
    const ledger = new FakeLedgerModel();
    const users = new FakeUserModel();
    const adapter = new MongoGoGoPassBillingLedgerAdapter(
      ledger as never,
      users as never,
    );
    return { ledger, users, adapter };
  };

  it('reads the ledger indexes through the model collection, once', async () => {
    const { ledger, adapter } = setup();
    ledger.indexList = [];
    await adapter.listLedgerIndexes();
    expect(ledger.calls).toStrictEqual([
      { method: 'collection.indexes', args: [], chain: [] },
    ]);
  });

  it.each([
    ['code 26 alone', { code: 26 }],
    ['the code name alone', { codeName: 'NamespaceNotFound' }],
  ])("answers 'missing' for NamespaceNotFound by %s", async (_name, error) => {
    const adapter = new MongoGoGoPassBillingLedgerAdapter(
      { collection: { indexes: () => Promise.reject(error) } } as never,
      {} as never,
    );
    await expect(adapter.listLedgerIndexes()).resolves.toBe('missing');
  });

  it('rethrows any other index read failure as the same object', async () => {
    const error = Object.assign(new Error('view'), { code: 166 });
    const adapter = new MongoGoGoPassBillingLedgerAdapter(
      { collection: { indexes: () => Promise.reject(error) } } as never,
      {} as never,
    );
    await expect(adapter.listLedgerIndexes()).rejects.toBe(error);
  });

  it('reads the members by find({ revenuecat_app_user_id: { $in } }), the four fields, limit 2, lean, exec, on a copy of the ids as given (the schema, not the adapter, trims and lower-cases them)', async () => {
    const { users, adapter } = setup();
    const ids = [` ${RC.toUpperCase()} `, '$RCAnonymousID:Synthetic'];
    await adapter.findMembersByAppUserIds(ids);
    expect(text(users.calls)).toBe(
      text([
        {
          method: 'find',
          args: [{ revenuecat_app_user_id: { $in: ids } }],
          chain: [
            [
              'select',
              '_id revenuecat_app_user_id deletion_requested_at anonymized_at',
            ],
            ['limit', 2],
            ['lean'],
            ['exec'],
          ],
        },
      ]),
    );
    const sent = (
      users.calls[0].args[0] as { revenuecat_app_user_id: { $in: unknown } }
    ).revenuecat_app_user_id.$in;
    expect(sent).not.toBe(ids);
  });

  it('answers each stored id by the writer own test on the value as stored', async () => {
    const adapter = new MongoGoGoPassBillingLedgerAdapter(
      {} as never,
      {
        find: () => {
          const chain = {
            select: () => chain,
            limit: () => chain,
            lean: () => chain,
            exec: async () => [
              { _id: new Types.ObjectId(HEX) },
              { _id: HEX.toUpperCase() },
              { _id: 'synthetic-text-id' },
              { _id: 123456789012345 },
              { _id: null },
            ],
          };
          return chain;
        },
      } as never,
    );
    await expect(adapter.findMembersByAppUserIds([RC])).resolves.toStrictEqual([
      { _id: HEX },
      { _id: HEX },
      { _id: null },
      { _id: null },
      { _id: null },
    ]);
  });

  it('inserts with create(), the member link as an ObjectId in the writer key order', async () => {
    const { ledger, adapter } = setup();
    const row = {
      provider: 'revenuecat' as const,
      verification: 'reported' as const,
      event_id: 'synthetic-event',
      provider_event_type: 'RENEWAL',
      event_type: 'renewal' as const,
      store: 'app_store',
      store_transaction_id: 'synthetic-transaction',
      observed_at: new Date('2026-11-10T01:00:00.000Z'),
      received_at: new Date('2026-11-10T01:00:05.000Z'),
      app_user_id: RC,
      user_id: HEX,
    };
    await expect(adapter.insertEvent(row)).resolves.toBe('inserted');
    const [call] = ledger.calls;
    expect(call.method).toBe('create');
    const sent = call.args[0] as Record<string, unknown>;
    expect(Object.keys(sent)).toStrictEqual(Object.keys(row));
    expect(sent.user_id).toBeInstanceOf(Types.ObjectId);
    expect((sent.user_id as Types.ObjectId).toHexString()).toBe(HEX);
    expect({ ...sent, user_id: HEX }).toStrictEqual(row);
  });

  it('inserts a row with no member link as the very row it was given', async () => {
    const { ledger, adapter } = setup();
    const row = {
      provider: 'revenuecat' as const,
      verification: 'reported' as const,
      event_id: 'synthetic-event-unlinked',
      provider_event_type: 'TRANSFER',
      event_type: 'transfer' as const,
      store: 'app_store',
      store_transaction_id: 'event:synthetic-event-unlinked',
      observed_at: new Date('2026-11-10T01:00:00.000Z'),
      received_at: new Date('2026-11-10T01:00:05.000Z'),
    };
    await adapter.insertEvent(row);
    expect(ledger.calls[0].args[0]).toBe(row);
  });

  it("answers 'duplicate' for code 11000 only", async () => {
    const adapter = new MongoGoGoPassBillingLedgerAdapter(
      { create: () => Promise.reject({ code: 11000 }) } as never,
      {} as never,
    );
    await expect(adapter.insertEvent({} as never)).resolves.toBe('duplicate');
  });

  it.each([
    ['code 11001', { code: 11001 }],
    ['code 11000 as text', { code: '11000' }],
    ['a duplicate only inside writeErrors', { writeErrors: [{ code: 11000 }] }],
    [
      'a refused write (121)',
      Object.assign(new Error('validation'), { code: 121 }),
    ],
    [
      'a validation error',
      Object.assign(new Error('bad row'), { name: 'ValidationError' }),
    ],
  ])('rethrows %s as the same object', async (_name, error) => {
    const adapter = new MongoGoGoPassBillingLedgerAdapter(
      { create: () => Promise.reject(error) } as never,
      {} as never,
    );
    await expect(adapter.insertEvent({} as never)).rejects.toBe(error);
  });
});

describe('MongoGoGoPassBillingMemberDataAdapter (#6404 Part 1b)', () => {
  const setup = () => {
    const ledger = new FakeLedgerModel();
    const users = new FakeUserModel();
    const adapter = new MongoGoGoPassBillingMemberDataAdapter(
      ledger as never,
      users as never,
    );
    return { ledger, users, adapter };
  };
  const key = { userId: HEX, revenueCatAppUserId: ` ${RC} ` };

  it('reads the account by findById(ObjectId), the three fields, lean, exec', async () => {
    const { users, adapter } = setup();
    await adapter.findAccount(HEX);
    expect(users.calls).toHaveLength(1);
    const [call] = users.calls;
    expect(call.method).toBe('findById');
    expect(call.args[0]).toBeInstanceOf(Types.ObjectId);
    expect(text(call)).toBe(
      text({
        method: 'findById',
        args: [new Types.ObjectId(HEX)],
        chain: [
          ['select', '_id revenuecat_app_user_id anonymized_at'],
          ['lean'],
          ['exec'],
        ],
      }),
    );
  });

  it('pages with find(filter), the member-read fields, sort observed_at -1 then _id -1, skip, limit, lean, exec', async () => {
    const { ledger, adapter } = setup();
    await adapter.memberRowsNewestFirst(key, 40, 20);
    expect(text(ledger.calls)).toBe(
      text([
        {
          method: 'find',
          args: [memberFilter(RC)],
          chain: [
            ['select', MEMBER_READ_FIELDS],
            ['sort', { observed_at: -1, _id: -1 }],
            ['skip', 40],
            ['limit', 20],
            ['lean'],
            ['exec'],
          ],
        },
      ]),
    );
    expect(
      (
        ledger.calls[0].args[0] as {
          $and: Array<{ $or?: Array<{ user_id?: unknown }> }>;
        }
      ).$and[0].$or?.[0].user_id,
    ).toBeInstanceOf(Types.ObjectId);
  });

  it('counts with countDocuments(filter).exec()', async () => {
    const { ledger, adapter } = setup();
    await adapter.countMemberRows({
      userId: HEX,
      revenueCatAppUserId: undefined,
    });
    expect(text(ledger.calls)).toBe(
      text([
        {
          method: 'countDocuments',
          args: [memberFilter(null)],
          chain: [['exec']],
        },
      ]),
    );
  });

  it('reads the first trial with findOne($and of the filter, the trial and the non-sandbox clauses), observed_at only, sort observed_at 1 then _id 1', async () => {
    const { ledger, adapter } = setup();
    await adapter.firstTrialRow(key);
    expect(text(ledger.calls)).toBe(
      text([
        {
          method: 'findOne',
          args: [
            {
              $and: [
                memberFilter(RC),
                { period_type: 'trial' },
                { environment: { $ne: 'sandbox' } },
              ],
            },
          ],
          chain: [
            ['select', 'observed_at'],
            ['sort', { observed_at: 1, _id: 1 }],
            ['lean'],
            ['exec'],
          ],
        },
      ]),
    );
  });

  it('exports with find(filter), the member-read fields, sort observed_at 1 then _id 1, no skip or limit', async () => {
    const { ledger, adapter } = setup();
    await adapter.memberRowsOldestFirst(key);
    expect(text(ledger.calls)).toBe(
      text([
        {
          method: 'find',
          args: [memberFilter(RC)],
          chain: [
            ['select', MEMBER_READ_FIELDS],
            ['sort', { observed_at: 1, _id: 1 }],
            ['lean'],
            ['exec'],
          ],
        },
      ]),
    );
  });

  it('starts each read when it is called, before anything is awaited, so the page reads run together', () => {
    const { ledger, users, adapter } = setup();
    void adapter.memberRowsNewestFirst(key, 0, 20);
    void adapter.countMemberRows(key);
    void adapter.firstTrialRow(key);
    void adapter.memberRowsOldestFirst(key);
    void adapter.findAccount(HEX);
    expect(
      ledger.calls.map((call) => [
        call.method,
        call.chain[call.chain.length - 1],
      ]),
    ).toStrictEqual([
      ['find', ['exec']],
      ['countDocuments', ['exec']],
      ['findOne', ['exec']],
      ['find', ['exec']],
    ]);
    expect(
      users.calls.map((call) => call.chain[call.chain.length - 1]),
    ).toStrictEqual([['exec']]);
  });

  it('rethrows a store failure of each read as the same object', async () => {
    const { ledger, users, adapter } = setup();
    const down = new Error('store down');
    ledger.failWith = down;
    users.failWith = down;
    await expect(adapter.findAccount(HEX)).rejects.toBe(down);
    await expect(adapter.memberRowsNewestFirst(key, 0, 20)).rejects.toBe(down);
    await expect(adapter.countMemberRows(key)).rejects.toBe(down);
    await expect(adapter.firstTrialRow(key)).rejects.toBe(down);
    await expect(adapter.memberRowsOldestFirst(key)).rejects.toBe(down);
  });
});
