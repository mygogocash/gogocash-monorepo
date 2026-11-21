import { readFileSync } from 'fs';
import { join } from 'path';
import { Logger } from '@nestjs/common';
import { Types } from 'mongoose';
import {
  GOGOPASS_BILLING_LEDGER_REQUIRED_INDEXES,
  GOGOPASS_BILLING_MONEY_EVENT_TYPES,
} from './gogopass-billing-ledger.contract';
import { MongoGoGoPassBillingLedgerAdapter } from './gogopass-billing-ledger.mongo.adapter';
import { GoGoPassBillingLedgerService } from './gogopass-billing-ledger.service';
import { GoGoPassBillingEventSchema } from './schemas/gogopass-billing-ledger.schema';

type Row = Record<string, unknown>;

const RENEWAL = {
  event: {
    id: 'evt-1',
    type: 'RENEWAL',
    app_user_id: 'rc-1',
    store: 'APP_STORE',
    transaction_id: 'tx-9',
    product_id: 'gogopass_monthly_thb_v2',
    price_in_purchased_currency: 49,
    currency: 'THB',
    period_type: 'NORMAL',
    environment: 'PRODUCTION',
    event_timestamp_ms: 1793404800000,
    purchased_at_ms: 1793404800000,
    expiration_at_ms: 1796083200000,
  },
};

const ENABLED = { GOGOPASS_BILLING_LEDGER_ENABLED: '1' };
const receivedAt = new Date('2026-10-29T10:00:00.000Z');

/** An event with the same app user, product and store transaction as RENEWAL. */
function eventFor(id: string, type: string, extra: Row = {}) {
  return { event: { ...RENEWAL.event, id, type, ...extra } };
}

/** What the database reports once the migration has built every ledger index. */
function builtIndexes() {
  return GOGOPASS_BILLING_LEDGER_REQUIRED_INDEXES.map((index) => ({
    name: index.name,
    key: index.key,
    ...(index.unique ? { unique: true } : {}),
    ...(index.partialFilterExpression
      ? { partialFilterExpression: index.partialFilterExpression }
      : {}),
  }));
}

/** The query shapes this service sends: equality, null (missing or null) and $in. */
function matchesQuery(row: Row, query: Row): boolean {
  return Object.entries(query).every(([field, expected]) => {
    const actual = row[field];
    if (expected === null) return actual === undefined || actual === null;
    if (
      typeof expected === 'object' &&
      expected !== null &&
      '$in' in expected
    ) {
      return (expected.$in as unknown[]).includes(actual);
    }
    return actual === expected;
  });
}

/** The partial filters this emulator evaluates: $in on one field. Others fail loudly. */
function matchesPartialFilter(row: Row, filter: Row): boolean {
  return Object.entries(filter).every(([field, condition]) => {
    if (
      typeof condition === 'object' &&
      condition !== null &&
      '$in' in condition
    ) {
      return (condition.$in as unknown[]).includes(row[field]);
    }
    throw new Error(
      `test emulator cannot evaluate ${JSON.stringify(condition)}`,
    );
  });
}

/**
 * Stands in for the unique indexes the migration builds: the contract's own
 * definitions, checked against the rows already stored. A clash throws the
 * E11000 the driver throws, which the writer answers as `duplicate`.
 */
function insertWithUniqueIndexes(stored: Row[], row: Row): void {
  for (const index of GOGOPASS_BILLING_LEDGER_REQUIRED_INDEXES) {
    if (!index.unique) continue;
    const inScope = (candidate: Row) =>
      !index.partialFilterExpression ||
      matchesPartialFilter(candidate, index.partialFilterExpression);
    if (!inScope(row)) continue;
    const clash = stored.some(
      (existing) =>
        inScope(existing) &&
        Object.keys(index.key).every((field) => existing[field] === row[field]),
    );
    if (clash) {
      throw Object.assign(new Error('E11000 duplicate key error'), {
        code: 11000,
      });
    }
  }
}

type UsersQuery = {
  select: (projection: string) => UsersQuery;
  limit: (count: number) => UsersQuery;
  lean: () => UsersQuery;
  exec: () => Promise<Row[]>;
};

/**
 * A find chain over the in-memory users. It honours select and limit, as the
 * database does, so a field the writer does not project is not seen.
 */
function usersQuery(users: Row[], filter: Row): UsersQuery {
  let max = Number.POSITIVE_INFINITY;
  let projection: string[] | undefined;
  const chain: UsersQuery = {
    select: (fields) => {
      projection = fields.split(/\s+/).filter(Boolean);
      return chain;
    },
    limit: (count) => {
      max = count;
      return chain;
    },
    lean: () => chain,
    exec: async () =>
      users
        .filter((user) => matchesQuery(user, filter))
        .slice(0, max)
        .map((user) =>
          projection
            ? Object.fromEntries(
                projection
                  .filter((field) => field in user)
                  .map((field) => [field, user[field]]),
              )
            : user,
        ),
  };
  return chain;
}

function setup(users: Row[] = []) {
  const stored: Row[] = [];
  const indexes = jest.fn().mockResolvedValue(builtIndexes());
  const create = jest.fn(async (row: Row) => {
    insertWithUniqueIndexes(stored, row);
    stored.push(row);
    return row;
  });
  const find = jest.fn((filter: Row) => usersQuery(users, filter));
  const ledgerModel = { create, collection: { indexes } };
  const service = new GoGoPassBillingLedgerService(
    new MongoGoGoPassBillingLedgerAdapter(
      ledgerModel as never,
      {
        find,
      } as never,
    ),
  );
  return { service, indexes, create, find, stored };
}

describe('GoGoPassBillingLedgerService', () => {
  let warn: jest.SpyInstance;

  beforeEach(() => {
    warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('given the switch is not exactly 1 > then nothing is read or written', async () => {
    for (const env of [
      {},
      { GOGOPASS_BILLING_LEDGER_ENABLED: 'true' },
      { GOGOPASS_BILLING_LEDGER_ENABLED: 'yes' },
      { GOGOPASS_BILLING_LEDGER_ENABLED: ' 1' },
    ]) {
      const { service, indexes, create, find } = setup();
      await expect(
        service.recordWebhookEvent(RENEWAL, receivedAt, env),
      ).resolves.toBe('disabled');
      expect(indexes).not.toHaveBeenCalled();
      expect(find).not.toHaveBeenCalled();
      expect(create).not.toHaveBeenCalled();
    }
  });

  it('given a malformed or unsupported event > then it is ignored', async () => {
    const { service } = setup();
    await expect(
      service.recordWebhookEvent({}, receivedAt, ENABLED),
    ).resolves.toBe('ignored');
    await expect(
      service.recordWebhookEvent(
        { event: { id: 'e', type: 'TEST' } },
        receivedAt,
        ENABLED,
      ),
    ).resolves.toBe('ignored');
  });

  it('given the indexes are missing > then it records nothing and names the migration', async () => {
    const { service, indexes, create } = setup();
    indexes.mockResolvedValue([]);
    await expect(
      service.recordWebhookEvent(RENEWAL, receivedAt, ENABLED),
    ).resolves.toBe('not_ready');
    expect(create).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain(
      'migrate:gogopass-billing-ledger',
    );

    indexes.mockRejectedValue({ code: 26 });
    await expect(
      service.recordWebhookEvent(RENEWAL, receivedAt, ENABLED),
    ).resolves.toBe('not_ready');
    expect(create).not.toHaveBeenCalled();
  });

  it('given exactly one account holds the app user id > then it records the row with the member link', async () => {
    const userId = new Types.ObjectId();
    const { service, create, find } = setup([
      { _id: userId, revenuecat_app_user_id: 'rc-1' },
    ]);

    await expect(
      service.recordWebhookEvent(RENEWAL, receivedAt, ENABLED),
    ).resolves.toBe('recorded');
    expect(create).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        event_id: 'evt-1',
        event_type: 'renewal',
        price_minor: 4900,
        currency: 'THB',
        store: 'app_store',
        store_transaction_id: 'tx-9',
        provider: 'revenuecat',
        verification: 'reported',
        app_user_id: 'rc-1',
      }),
    );
    const row = create.mock.calls[0][0] as { user_id: Types.ObjectId };
    expect(row.user_id).toBeInstanceOf(Types.ObjectId);
    expect(row.user_id.toHexString()).toBe(userId.toHexString());
    expect(find).toHaveBeenCalledWith({
      revenuecat_app_user_id: { $in: ['rc-1'] },
    });
  });

  it('given two accounts or none > then it records the row without a member link', async () => {
    const twoAccounts = [
      { _id: new Types.ObjectId(), revenuecat_app_user_id: 'rc-1' },
      { _id: new Types.ObjectId(), revenuecat_app_user_id: 'rc-1' },
    ];
    for (const users of [twoAccounts, []]) {
      const { service, create } = setup(users);
      await expect(
        service.recordWebhookEvent(RENEWAL, receivedAt, ENABLED),
      ).resolves.toBe('recorded');
      expect(create).toHaveBeenCalledTimes(1);
      expect(create.mock.calls[0][0]).not.toHaveProperty('user_id');
    }
  });

  it.each(['deletion_requested_at', 'anonymized_at'])(
    'given the account has %s set > then the event is recorded without a member link',
    async (field) => {
      const { service, create } = setup([
        {
          _id: new Types.ObjectId(),
          revenuecat_app_user_id: 'rc-1',
          [field]: new Date('2026-10-28T00:00:00.000Z'),
        },
      ]);
      await expect(
        service.recordWebhookEvent(RENEWAL, receivedAt, ENABLED),
      ).resolves.toBe('recorded');
      expect(create.mock.calls[0][0]).not.toHaveProperty('user_id');
    },
  );

  it('given the ids match one account pending deletion and one other account > then the row is recorded without a member link', async () => {
    const { service, create } = setup([
      {
        _id: new Types.ObjectId(),
        revenuecat_app_user_id: 'rc-1',
        deletion_requested_at: new Date('2026-10-28T00:00:00.000Z'),
      },
      { _id: new Types.ObjectId(), revenuecat_app_user_id: 'rc-2' },
    ]);
    await expect(
      service.recordWebhookEvent(
        { event: { ...RENEWAL.event, aliases: ['rc-2'] } },
        receivedAt,
        ENABLED,
      ),
    ).resolves.toBe('recorded');
    expect(create).toHaveBeenCalledTimes(1);
    expect(create.mock.calls[0][0]).not.toHaveProperty('user_id');
  });

  it.each<[string, Row[]]>([
    [
      'one account pending deletion and one other account',
      [
        {
          _id: new Types.ObjectId(),
          revenuecat_app_user_id: 'rc-1',
          deletion_requested_at: new Date('2026-10-28T00:00:00.000Z'),
        },
        { _id: new Types.ObjectId(), revenuecat_app_user_id: 'rc-2' },
      ],
    ],
    [
      'two active accounts',
      [
        { _id: new Types.ObjectId(), revenuecat_app_user_id: 'rc-1' },
        { _id: new Types.ObjectId(), revenuecat_app_user_id: 'rc-2' },
      ],
    ],
  ])(
    'given the event matches %s and its own id is neither > then the row keeps the event id and gets no member link',
    async (_label, users) => {
      const { service, create } = setup(users);
      await expect(
        service.recordWebhookEvent(
          eventFor('evt-two', 'RENEWAL', {
            app_user_id: '$RCAnonymousID:abc',
            aliases: ['$RCAnonymousID:abc', 'rc-1', 'rc-2'],
          }),
          receivedAt,
          ENABLED,
        ),
      ).resolves.toBe('recorded');
      expect(create).toHaveBeenCalledTimes(1);
      const row = create.mock.calls[0][0] as Row;
      expect(row.app_user_id).toBe('$RCAnonymousID:abc');
      expect(row).not.toHaveProperty('user_id');
    },
  );

  it.each<[string, Row]>([
    ['aliases', { aliases: ['$RCAnonymousID:abc', 'rc-1'] }],
    ['original_app_user_id', { original_app_user_id: 'rc-1' }],
    ['transferred_to', { transferred_to: ['rc-1'] }],
  ])(
    'given the only matching account is pending deletion and the event names it only in %s > then the row carries that account id and no member link',
    async (_field, ids) => {
      const { service, create } = setup([
        {
          _id: new Types.ObjectId(),
          revenuecat_app_user_id: 'rc-1',
          deletion_requested_at: new Date('2026-10-28T00:00:00.000Z'),
        },
      ]);
      await expect(
        service.recordWebhookEvent(
          eventFor('evt-alias', 'RENEWAL', {
            app_user_id: '$RCAnonymousID:abc',
            ...ids,
          }),
          receivedAt,
          ENABLED,
        ),
      ).resolves.toBe('recorded');
      const row = create.mock.calls[0][0] as Row;
      expect(row.app_user_id).toBe('rc-1');
      expect(row).not.toHaveProperty('user_id');
    },
  );

  it('given the only matching account is erased > then the row keeps the event id and gets no member link', async () => {
    const { service, create } = setup([
      {
        _id: new Types.ObjectId(),
        revenuecat_app_user_id: 'rc-1',
        anonymized_at: new Date('2026-10-28T00:00:00.000Z'),
      },
    ]);
    await expect(
      service.recordWebhookEvent(
        eventFor('evt-erased', 'RENEWAL', {
          app_user_id: '$RCAnonymousID:abc',
          aliases: ['$RCAnonymousID:abc', 'rc-1'],
        }),
        receivedAt,
        ENABLED,
      ),
    ).resolves.toBe('recorded');
    const row = create.mock.calls[0][0] as Row;
    expect(row.app_user_id).toBe('$RCAnonymousID:abc');
    expect(row).not.toHaveProperty('user_id');
  });

  it.each<[string, Row]>([
    ['CANCELLATION', { cancel_reason: 'UNSUBSCRIBE' }],
    ['PRODUCT_CHANGE', { new_product_id: 'gogopass_annual_thb_v2' }],
  ])(
    'given two %s events with different event ids and one store transaction > then both are recorded',
    async (type, extra) => {
      const { service, stored } = setup();
      await expect(
        service.recordWebhookEvent(
          eventFor('evt-a', type, extra),
          receivedAt,
          ENABLED,
        ),
      ).resolves.toBe('recorded');
      await expect(
        service.recordWebhookEvent(
          eventFor('evt-b', type, extra),
          receivedAt,
          ENABLED,
        ),
      ).resolves.toBe('recorded');
      expect(stored.map((row) => row.event_id)).toEqual(['evt-a', 'evt-b']);
    },
  );

  it.each<[string, Row]>([
    ['RENEWAL', {}],
    ['CANCELLATION', { cancel_reason: 'CUSTOMER_SUPPORT' }],
  ])(
    'given two money events of one type with one store transaction > then the second answers duplicate',
    async (type, extra) => {
      const { service, stored } = setup();
      await expect(
        service.recordWebhookEvent(
          eventFor('evt-a', type, extra),
          receivedAt,
          ENABLED,
        ),
      ).resolves.toBe('recorded');
      await expect(
        service.recordWebhookEvent(
          eventFor('evt-b', type, extra),
          receivedAt,
          ENABLED,
        ),
      ).resolves.toBe('duplicate');
      expect(stored).toHaveLength(1);
    },
  );

  it('given a redelivery (duplicate key) > then it returns duplicate', async () => {
    const { service, create } = setup();
    create.mockRejectedValue({ code: 11000 });
    await expect(
      service.recordWebhookEvent(RENEWAL, receivedAt, ENABLED),
    ).resolves.toBe('duplicate');
  });

  it('given any other write error > then it returns failed and logs only the event type and error class', async () => {
    const { service, create } = setup();
    create.mockRejectedValue(
      Object.assign(new TypeError('tx-9 rc-1 boom'), {}),
    );
    await expect(
      service.recordWebhookEvent(RENEWAL, receivedAt, ENABLED),
    ).resolves.toBe('failed');
    expect(warn).toHaveBeenCalledTimes(1);
    const line = String(warn.mock.calls[0][0]);
    expect(line).toContain('renewal');
    expect(line).toContain('TypeError');
    expect(line).not.toContain('tx-9');
    expect(line).not.toContain('rc-1');
    expect(line).not.toContain('boom');
  });

  it('given ready indexes > then readiness is cached for five minutes, and a missing answer is not', async () => {
    const ready = setup();
    await ready.service.recordWebhookEvent(RENEWAL, receivedAt, ENABLED);
    await ready.service.recordWebhookEvent(
      RENEWAL,
      new Date(receivedAt.getTime() + 60_000),
      ENABLED,
    );
    expect(ready.indexes).toHaveBeenCalledTimes(1);

    const missing = setup();
    missing.indexes.mockResolvedValue([]);
    await missing.service.recordWebhookEvent(RENEWAL, receivedAt, ENABLED);
    await missing.service.recordWebhookEvent(RENEWAL, receivedAt, ENABLED);
    expect(missing.indexes).toHaveBeenCalledTimes(2);
  });
});

describe('GoGoPassBillingEventSchema', () => {
  it('keeps the member link as a real ObjectId path, not Mixed (#2867)', () => {
    expect(GoGoPassBillingEventSchema.path('user_id').instance).toBe(
      'ObjectId',
    );
    expect(GoGoPassBillingEventSchema.indexes()).toContainEqual([
      { event_id: 1 },
      expect.objectContaining({
        name: 'uniq_gogopass_billing_event_id',
        unique: true,
      }),
    ]);
  });

  it('fences the store transaction for money event types only (#4069)', () => {
    expect(GoGoPassBillingEventSchema.indexes()).toContainEqual([
      { store: 1, store_transaction_id: 1, event_type: 1 },
      expect.objectContaining({
        name: 'uniq_gogopass_billing_store_transaction_event',
        unique: true,
        partialFilterExpression: {
          event_type: {
            $in: ['initial', 'renewal', 'refund', 'refund_reversed'],
          },
        },
      }),
    ]);
  });

  it('fences exactly the money event types, so adding one forces a reviewed index rebuild (#4069)', () => {
    // A failure means the money list and the frozen fence differ. Changing
    // the fence changes a production unique index: the migration reports the
    // built index as a conflict and never rewrites it, so readiness stays
    // not_ready and every webhook answers 503 until a reviewed manual drop
    // and rebuild. Plan that rebuild, or keep the new type out of the list.
    const money = [...GOGOPASS_BILLING_MONEY_EVENT_TYPES].sort();
    const fenceName = 'uniq_gogopass_billing_store_transaction_event';
    const fencedTypes = (filter: unknown) =>
      [...(filter as { event_type: { $in: string[] } }).event_type.$in].sort();
    const contract = GOGOPASS_BILLING_LEDGER_REQUIRED_INDEXES.find(
      (index) => index.name === fenceName,
    );
    const built = GoGoPassBillingEventSchema.indexes().find(
      ([, options]) => options.name === fenceName,
    );
    expect(fencedTypes(contract?.partialFilterExpression)).toEqual(money);
    expect(fencedTypes(built?.[1].partialFilterExpression)).toEqual(money);
  });

  it('keeps the fence filter a frozen literal, not read from the money list (#4069)', () => {
    // The fence filter is taken when the module loads, so a test cannot add a
    // money type at runtime to see it. The source states the independence.
    const source = readFileSync(
      join(__dirname, 'gogopass-billing-ledger.contract.ts'),
      'utf8',
    );
    const start = source.indexOf(
      "name: 'uniq_gogopass_billing_store_transaction_event'",
    );
    const end = source.indexOf("name: 'gogopass_billing_user_events'");
    expect(start).toBeGreaterThan(0);
    expect(end).toBeGreaterThan(start);
    expect(source.slice(start, end)).not.toContain(
      'GOGOPASS_BILLING_MONEY_EVENT_TYPES',
    );
  });

  it('leaves index builds to the migration, not to API boot (autoIndex off)', () => {
    expect(GoGoPassBillingEventSchema.get('autoIndex')).toBe(false);
  });
});
