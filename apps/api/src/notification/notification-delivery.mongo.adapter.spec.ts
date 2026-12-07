import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { Types } from 'mongoose';

import {
  MongoNotificationDeliveryAdapter,
  NOTIFICATION_DELIVERY_PORT_PROVIDER,
} from './notification-delivery.mongo.adapter';
import { NotificationDeliveryPort } from './notification-delivery.port';

/**
 * #6400 Part 4: what the delivery adapter sends, call for call, checked in CI
 * with no database. The real-MongoDB contract is
 * `notification-delivery.port.contract.mongo.spec.ts`.
 */
const USER = new Types.ObjectId();
const FILTER = { user_id: USER, channel: 'in_app', status: { $ne: 'failed' } };

function findChain(rows: unknown) {
  const calls: string[] = [];
  const chain = {
    sort: jest.fn(() => (calls.push('sort'), chain)),
    skip: jest.fn(() => (calls.push('skip'), chain)),
    limit: jest.fn(() => (calls.push('limit'), chain)),
    lean: jest.fn(() => (calls.push('lean'), Promise.resolve(rows))),
  };
  return { chain, calls };
}

describe('MongoNotificationDeliveryAdapter queries', () => {
  it('countVisible: countDocuments of the member, the channel and every status but failed, and the count as it came', async () => {
    const model = { countDocuments: jest.fn(async () => 7) };

    const answer = await new MongoNotificationDeliveryAdapter(
      model as never,
    ).countVisible(USER, 'in_app');

    expect(model.countDocuments).toHaveBeenCalledTimes(1);
    expect(model.countDocuments).toHaveBeenCalledWith(FILTER);
    expect(answer).toBe(7);
  });

  it('findVisiblePage: find on the same filter, sort createdAt -1, skip, limit, lean, in that order, and the rows as they came', async () => {
    const rows = [{ _id: new Types.ObjectId() }];
    const { chain, calls } = findChain(rows);
    const model = { find: jest.fn(() => chain) };

    const answer = await new MongoNotificationDeliveryAdapter(
      model as never,
    ).findVisiblePage(USER, 'in_app', { skip: 40, limit: 20 });

    expect(model.find).toHaveBeenCalledWith(FILTER);
    expect(chain.sort).toHaveBeenCalledWith({ createdAt: -1 });
    expect(chain.skip).toHaveBeenCalledWith(40);
    expect(chain.limit).toHaveBeenCalledWith(20);
    expect(calls).toEqual(['sort', 'skip', 'limit', 'lean']);
    expect(answer).toBe(rows);
  });

  it('adds no projection and no tie-breaker: sort is exactly createdAt', async () => {
    const { chain } = findChain([]);
    const model = { find: jest.fn(() => chain) };

    await new MongoNotificationDeliveryAdapter(model as never).findVisiblePage(
      USER,
      'in_app',
      { skip: 0, limit: 1 },
    );

    expect(Object.keys(chain)).not.toContain('select');
    expect(chain.sort.mock.calls).toEqual([[{ createdAt: -1 }]]);
  });

  it('lets a store failure out of both methods', async () => {
    const failure = new Error('store down');
    const model = {
      countDocuments: jest.fn(async () => {
        throw failure;
      }),
      find: jest.fn(() => ({
        sort: () => ({
          skip: () => ({
            limit: () => ({ lean: () => Promise.reject(failure) }),
          }),
        }),
      })),
    };
    const adapter = new MongoNotificationDeliveryAdapter(model as never);

    await expect(adapter.countVisible(USER, 'in_app')).rejects.toBe(failure);
    await expect(
      adapter.findVisiblePage(USER, 'in_app', { skip: 0, limit: 1 }),
    ).rejects.toBe(failure);
  });

  it('is provided as the port', () => {
    const provider = NOTIFICATION_DELIVERY_PORT_PROVIDER as {
      provide: unknown;
      useFactory: (pool: unknown, model: unknown) => unknown;
    };
    expect(provider.provide).toBe(NotificationDeliveryPort);
    expect(provider.useFactory(null, {})).toBeInstanceOf(
      MongoNotificationDeliveryAdapter,
    );
    expect(() => provider.useFactory(null, undefined)).toThrow();
  });
});

/**
 * #6400 Part 6: what the adapter sends for the 30-day count reads, checked
 * with no database: the pipeline stage for stage, the option, and the index
 * listing.
 */
const FROM = new Date('2026-10-16T17:00:00.000Z');
const TO = new Date('2026-11-15T05:00:00.000Z');
const QUERY = {
  keys: ['withdrawal.paid', 'security.new_sign_in'],
  channels: ['email', 'push'],
  from: FROM,
  to: TO,
};
const PIPELINE = [
  {
    $match: {
      event_key: { $in: ['withdrawal.paid', 'security.new_sign_in'] },
      channel: { $in: ['email', 'push'] },
      createdAt: { $gte: FROM, $lt: TO },
    },
  },
  {
    $group: {
      _id: {
        event_key: '$event_key',
        channel: '$channel',
        status: '$status',
        kind: '$provider_error_kind',
      },
      count: { $sum: 1 },
      last_sent_at: { $max: '$sent_at' },
    },
  },
];
const GROUPS = [
  {
    _id: { event_key: 'withdrawal.paid', channel: 'email', status: 'sent' },
    count: 2,
  },
];

function aggregateModel(rows: unknown) {
  const option = jest.fn().mockResolvedValue(rows);
  return { model: { aggregate: jest.fn(() => ({ option })) }, option };
}

describe('MongoNotificationDeliveryAdapter count reads', () => {
  it('outcomeCountsByMessage: aggregate of exactly the match and group stages, with the maxTimeMS, and the groups as they came', async () => {
    const { model, option } = aggregateModel(GROUPS);

    const answer = await new MongoNotificationDeliveryAdapter(
      model as never,
    ).outcomeCountsByMessage(QUERY, {
      maxTimeMS: 10_000,
    });

    expect(model.aggregate).toHaveBeenCalledTimes(1);
    expect(model.aggregate).toHaveBeenCalledWith(PIPELINE);
    expect(option).toHaveBeenCalledWith({ maxTimeMS: 10_000 });
    expect(answer).toBe(GROUPS);
  });

  it('outcomeCountsByMessage: an empty answer is an empty array, a failure throws', async () => {
    const none = aggregateModel([]);
    await expect(
      new MongoNotificationDeliveryAdapter(
        none.model as never,
      ).outcomeCountsByMessage(QUERY, { maxTimeMS: 1 }),
    ).resolves.toEqual([]);

    const down = {
      aggregate: jest.fn(() => ({
        option: jest.fn().mockRejectedValue(new Error('socket')),
      })),
    };
    await expect(
      new MongoNotificationDeliveryAdapter(
        down as never,
      ).outcomeCountsByMessage(QUERY, { maxTimeMS: 1 }),
    ).rejects.toThrow('socket');
  });

  it('countIndexReady: lists the collection indexes and answers whether the count index is among them', async () => {
    const indexes = jest
      .fn()
      .mockResolvedValueOnce([
        { name: '_id_', key: { _id: 1 } },
        {
          name: 'event_key_1_channel_1_createdAt_-1',
          key: { event_key: 1, channel: 1, createdAt: -1 },
        },
      ])
      .mockResolvedValueOnce([{ name: '_id_', key: { _id: 1 } }])
      .mockRejectedValueOnce(Object.assign(new Error('ns'), { code: 26 }))
      .mockRejectedValueOnce(new Error('socket'));
    const port = new MongoNotificationDeliveryAdapter({
      collection: { indexes },
    } as never);

    await expect(port.countIndexReady()).resolves.toBe(true);
    await expect(port.countIndexReady()).resolves.toBe(false);
    await expect(port.countIndexReady()).resolves.toBe(false);
    await expect(port.countIndexReady()).rejects.toThrow('socket');
  });
});

/**
 * #6400 Part 18: the promotional push cap slot, as
 * `CampaignOutboxConsumerService` sent it before the move.
 */
describe('MongoNotificationDeliveryAdapter slot queries (#6400 Part 18)', () => {
  const SENT_AT = new Date('2026-11-16T12:00:00.000Z');
  const SLOT = {
    userId: USER,
    eventKey: 'campaign.promotional_push',
    channel: 'promo_push_cap',
    idempotencyKey: 'promo_push_cap:2026-11-16:abc:1',
    sentAt: SENT_AT,
  };
  const adapterOver = (model: unknown) =>
    new MongoNotificationDeliveryAdapter(model as never);

  it('claimSlot: one create of the row with the member, event key, channel, key, status sent and the sentAt given, and answers claimed', async () => {
    const model = { create: jest.fn(async () => ({})) };
    await expect(adapterOver(model).claimSlot(SLOT)).resolves.toBe('claimed');
    expect(model.create).toHaveBeenCalledTimes(1);
    expect((model.create.mock.calls as unknown[][])[0]).toStrictEqual([
      {
        user_id: USER,
        event_key: 'campaign.promotional_push',
        channel: 'promo_push_cap',
        idempotency_key: 'promo_push_cap:2026-11-16:abc:1',
        status: 'sent',
        sent_at: SENT_AT,
      },
    ]);
  });

  it('claimSlot: a duplicate-key error (code 11000) is answered held', async () => {
    const model = {
      create: jest.fn(async () => {
        throw Object.assign(new Error('E11000 duplicate key'), { code: 11000 });
      }),
    };
    await expect(adapterOver(model).claimSlot(SLOT)).resolves.toBe('held');
    expect(model.create).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['a validation error with no code', new Error('invalid')],
    [
      'another write error code',
      Object.assign(new Error('write conflict'), { code: 112 }),
    ],
    [
      'a code 11001 (not the duplicate-key code)',
      Object.assign(new Error('other'), { code: 11001 }),
    ],
    [
      'a string code "11000"',
      Object.assign(new Error('string code'), { code: '11000' }),
    ],
    [
      'a network error',
      Object.assign(new Error('closed'), { code: 'ECONNRESET' }),
    ],
  ])('claimSlot: %s is thrown, not answered', async (_label, failure) => {
    const model = {
      create: jest.fn(async () => {
        throw failure;
      }),
    };
    await expect(adapterOver(model).claimSlot(SLOT)).rejects.toBe(failure);
  });

  it('claimSlot: a thrown value that is not an object is thrown as it is', async () => {
    const model = {
      create: jest.fn(async () => {
        // eslint-disable-next-line @typescript-eslint/only-throw-error
        throw undefined;
      }),
    };
    await expect(adapterOver(model).claimSlot(SLOT)).rejects.toBe(undefined);
  });

  it('releaseSlot: one deleteOne on the idempotency key and nothing else, answering true when one row went', async () => {
    const model = { deleteOne: jest.fn(async () => ({ deletedCount: 1 })) };
    await expect(
      adapterOver(model).releaseSlot('promo_push_cap:2026-11-16:abc:1'),
    ).resolves.toBe(true);
    expect(model.deleteOne).toHaveBeenCalledTimes(1);
    expect((model.deleteOne.mock.calls as unknown[][])[0]).toStrictEqual([
      { idempotency_key: 'promo_push_cap:2026-11-16:abc:1' },
    ]);
  });

  it('releaseSlot: answers false when no row went', async () => {
    const model = { deleteOne: jest.fn(async () => ({ deletedCount: 0 })) };
    await expect(adapterOver(model).releaseSlot('k')).resolves.toBe(false);
  });

  it.each([undefined, null, ''])(
    'releaseSlot: a missing key (%p) sends no query and answers false',
    async (missing) => {
      const model = { deleteOne: jest.fn(async () => ({ deletedCount: 1 })) };
      await expect(
        adapterOver(model).releaseSlot(missing as never),
      ).resolves.toBe(false);
      expect(model.deleteOne).not.toHaveBeenCalled();
    },
  );

  it('releaseSlot: a store failure is thrown', async () => {
    const failure = new Error('socket');
    const model = {
      deleteOne: jest.fn(async () => {
        throw failure;
      }),
    };
    await expect(adapterOver(model).releaseSlot('k')).rejects.toBe(failure);
  });

  it('reads no clock: no Date.now call, and no clock read in the adapter source', async () => {
    const now = jest.spyOn(Date, 'now');
    const model = {
      create: jest.fn(async () => ({})),
      deleteOne: jest.fn(async () => ({ deletedCount: 1 })),
    };
    await adapterOver(model).claimSlot(SLOT);
    await adapterOver(model).releaseSlot('k');
    expect(now).not.toHaveBeenCalled();
    now.mockRestore();
    const source = readFileSync(
      join(__dirname, 'notification-delivery.mongo.adapter.ts'),
      'utf8',
    );
    expect(source).not.toMatch(/new Date\(\s*\)|Date\.now\(|performance\.now/);
  });
});

/**
 * #6400 Part 20: the four ledger writes `NotificationService` sent itself
 * before the move, as the adapter sends them now: the document handed to
 * `create` and the filter and update handed to `updateOne`, no more.
 */
describe('MongoNotificationDeliveryAdapter service writes (#6400 Part 20)', () => {
  const AT = new Date('2026-11-17T08:00:00.000Z');
  const KEY = 'withdrawal.paid:email:wd_1';
  const CLAIM = {
    userId: USER,
    eventKey: 'withdrawal.paid',
    channel: 'email',
    idempotencyKey: KEY,
  };
  const adapterOver = (model: unknown) =>
    new MongoNotificationDeliveryAdapter(model as never);
  const duplicate = () =>
    Object.assign(new Error('E11000 duplicate key'), { code: 11000 });
  const refusing = (failure: unknown) => ({
    create: jest.fn(async () => {
      throw failure;
    }),
  });
  const notDuplicates: Array<[string, unknown]> = [
    ['a validation error with no code', new Error('invalid')],
    ['another write error code', Object.assign(new Error('x'), { code: 112 })],
    ['code 11001', Object.assign(new Error('x'), { code: 11001 })],
    ['a string code "11000"', Object.assign(new Error('x'), { code: '11000' })],
  ];

  it('claimOccurrence: one create with the member, event key, channel, key and status claimed, and no time', async () => {
    const model = { create: jest.fn(async () => ({})) };
    await expect(adapterOver(model).claimOccurrence(CLAIM)).resolves.toBe(
      'claimed',
    );
    expect(model.create).toHaveBeenCalledTimes(1);
    expect((model.create.mock.calls as unknown[][])[0]).toStrictEqual([
      {
        user_id: USER,
        event_key: 'withdrawal.paid',
        channel: 'email',
        idempotency_key: KEY,
        status: 'claimed',
      },
    ]);
  });

  it('claimOccurrence: a duplicate-key error (code 11000) is answered duplicate', async () => {
    const model = refusing(duplicate());
    await expect(adapterOver(model).claimOccurrence(CLAIM)).resolves.toBe(
      'duplicate',
    );
    expect(model.create).toHaveBeenCalledTimes(1);
  });

  it.each(notDuplicates)(
    'claimOccurrence: %s is thrown, not answered',
    async (_label, failure) => {
      await expect(
        adapterOver(refusing(failure)).claimOccurrence(CLAIM),
      ).rejects.toBe(failure);
    },
  );

  it('recordActivity: one create with status sent, the sentAt and the vars given', async () => {
    const model = { create: jest.fn(async () => ({})) };
    const vars = { amount: '100.00', currency: 'THB' };
    await expect(
      adapterOver(model).recordActivity({
        ...CLAIM,
        channel: 'in_app',
        idempotencyKey: 'withdrawal.paid:in_app:wd_1',
        sentAt: AT,
        vars,
      }),
    ).resolves.toBe('written');
    expect((model.create.mock.calls as unknown[][])[0]).toStrictEqual([
      {
        user_id: USER,
        event_key: 'withdrawal.paid',
        channel: 'in_app',
        idempotency_key: 'withdrawal.paid:in_app:wd_1',
        status: 'sent',
        sent_at: AT,
        vars,
      },
    ]);
  });

  it('recordActivity: a duplicate key is answered duplicate and any other failure is thrown', async () => {
    const row = { ...CLAIM, sentAt: AT, vars: {} };
    await expect(
      adapterOver(refusing(duplicate())).recordActivity(row),
    ).resolves.toBe('duplicate');
    for (const [, failure] of notDuplicates) {
      await expect(
        adapterOver(refusing(failure)).recordActivity(row),
      ).rejects.toBe(failure);
    }
  });

  it('recordUndeliverableSkip: one create with status skipped, skip_reason undeliverable and the reason', async () => {
    const model = { create: jest.fn(async () => ({})) };
    await expect(
      adapterOver(model).recordUndeliverableSkip({
        ...CLAIM,
        idempotencyKey: `${KEY}:undeliverable`,
        undeliverableReason: 'hard_bounce',
      }),
    ).resolves.toBe('written');
    expect((model.create.mock.calls as unknown[][])[0]).toStrictEqual([
      {
        user_id: USER,
        event_key: 'withdrawal.paid',
        channel: 'email',
        idempotency_key: `${KEY}:undeliverable`,
        status: 'skipped',
        skip_reason: 'undeliverable',
        undeliverable_reason: 'hard_bounce',
      },
    ]);
  });

  it('recordUndeliverableSkip: a duplicate key is answered duplicate and any other failure is thrown', async () => {
    const row = { ...CLAIM, undeliverableReason: 'complaint' as const };
    await expect(
      adapterOver(refusing(duplicate())).recordUndeliverableSkip(row),
    ).resolves.toBe('duplicate');
    for (const [, failure] of notDuplicates) {
      await expect(
        adapterOver(refusing(failure)).recordUndeliverableSkip(row),
      ).rejects.toBe(failure);
    }
  });

  it.each([
    [
      'sent without a provider id',
      { status: 'sent' as const, sentAt: AT },
      { status: 'sent', sent_at: AT },
    ],
    [
      'sent with a provider id',
      { status: 'sent' as const, sentAt: AT, providerMessageId: 're_1' },
      { status: 'sent', provider_message_id: 're_1', sent_at: AT },
    ],
    [
      'failed without a kind',
      { status: 'failed' as const },
      { status: 'failed' },
    ],
    [
      'failed with a kind',
      { status: 'failed' as const, providerErrorKind: 'network' as const },
      { status: 'failed', provider_error_kind: 'network' },
    ],
  ])(
    'settleAfterSend: %s sends one updateOne on the key with exactly that $set and no options',
    async (_label, settlement, expectedSet) => {
      const model = {
        updateOne: jest.fn(async () => ({ matchedCount: 1 })),
        findOneAndUpdate: jest.fn(),
      };
      await expect(
        adapterOver(model).settleAfterSend(KEY, settlement),
      ).resolves.toBe('applied');
      expect(model.updateOne).toHaveBeenCalledTimes(1);
      expect((model.updateOne.mock.calls as unknown[][])[0]).toStrictEqual([
        { idempotency_key: KEY },
        { $set: expectedSet },
      ]);
      expect(model.findOneAndUpdate).not.toHaveBeenCalled();
    },
  );

  it('settleAfterSend: no matched row is answered lost, and a store failure is thrown', async () => {
    const none = { updateOne: jest.fn(async () => ({ matchedCount: 0 })) };
    await expect(
      adapterOver(none).settleAfterSend(KEY, { status: 'failed' }),
    ).resolves.toBe('lost');
    const failure = new Error('socket');
    const down = {
      updateOne: jest.fn(async () => {
        throw failure;
      }),
    };
    await expect(
      adapterOver(down).settleAfterSend(KEY, { status: 'failed' }),
    ).rejects.toBe(failure);
  });

  it('reads no clock in the four writes', async () => {
    const now = jest.spyOn(Date, 'now');
    const model = {
      create: jest.fn(async () => ({})),
      updateOne: jest.fn(async () => ({ matchedCount: 1 })),
    };
    const adapter = adapterOver(model);
    await adapter.claimOccurrence(CLAIM);
    await adapter.recordActivity({ ...CLAIM, sentAt: AT, vars: {} });
    await adapter.recordUndeliverableSkip({
      ...CLAIM,
      undeliverableReason: 'hard_bounce',
    });
    await adapter.settleAfterSend(KEY, { status: 'sent', sentAt: AT });
    expect(now).not.toHaveBeenCalled();
    now.mockRestore();
  });
});
