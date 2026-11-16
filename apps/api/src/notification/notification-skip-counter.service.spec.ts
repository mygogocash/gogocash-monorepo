import { MongoNotificationSkipCountAdapter } from './notification-skip-count.mongo.adapter';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import {
  ADMIN_V2_EMAIL_SKIP_CHANNELS,
  ADMIN_V2_EMAIL_SKIP_REASONS,
} from '@gogocash/contracts';
import { Logger } from '@nestjs/common';
import { MongoClient } from 'mongodb';

import { OPS_ALERT_EVENT_KEYS } from 'src/ops-alert/ops-alert-event.catalog';

import { NOTIFICATION_EVENT_CATALOG } from './notification-event.catalog';
import {
  NotificationSkipCounterService,
  SKIP_COUNTER_INDEX_MISSING_RECHECK_MS,
  SKIP_COUNTER_INDEX_RECHECK_MS,
  SKIP_COUNTER_LOG_INTERVAL_MS,
  SKIP_COUNTER_MAX_IN_FLIGHT,
  SKIP_COUNTER_MAX_TIME_MS,
  skipCountKey,
} from './notification-skip-counter.service';

/**
 * #5813: one counter document per Bangkok day, message, channel and reason,
 * raised with `$inc` on an upsert. The writer is bookkeeping: it fails closed
 * without its unique index, never throws, never delays a send, and writes no
 * member data. The real upsert, the unique key under a race and the aggregate
 * are proven on a real MongoDB in `notification-skip-counter.mongo.spec.ts`.
 */

const INPUT = {
  event_key: 'withdrawal.paid',
  channel: 'email',
  reason: 'opted_out',
} as const;
// 10 Nov 2026, 12:00 in Bangkok (05:00Z).
const NOON = new Date('2026-11-10T05:00:00.000Z');

const ID_INDEX = { name: '_id_', key: { _id: 1 } };
const UNIQUE_INDEX = {
  name: 'notification_skip_count_unique_v1',
  key: { day: 1, event_key: 1, channel: 1, reason: 1 },
  unique: true,
};

/** Only `Date` is faked: promises and `setImmediate` keep running. */
const useClock = (now: Date) =>
  jest.useFakeTimers({
    now,
    doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'],
  });

const nextTurn = () => new Promise<void>((resolve) => setImmediate(resolve));

/** A model stand-in: `updateOne().exec()` and `collection.indexes()`. */
function harness(
  options: {
    indexes?: Array<Record<string, unknown>>;
    exec?: jest.Mock;
  } = {},
) {
  const exec =
    options.exec ?? jest.fn().mockResolvedValue({ upsertedCount: 1 });
  const updateOne = jest.fn(() => ({ exec }));
  const indexes = jest
    .fn()
    .mockResolvedValue(options.indexes ?? [ID_INDEX, UNIQUE_INDEX]);
  const service = new NotificationSkipCounterService(
    new MongoNotificationSkipCountAdapter({
      updateOne,
      collection: { indexes },
    } as never),
  );
  return { service, updateOne, exec, indexes };
}

let warn: jest.SpyInstance;
let log: jest.SpyInstance;
beforeEach(() => {
  warn = jest
    .spyOn(Logger.prototype, 'warn')
    .mockImplementation(() => undefined);
  log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe('skipCountKey (#5813)', () => {
  it('names the Bangkok day: 23:59:59.999 is still the 10th, midnight is the 11th, whatever the host zone', () => {
    const day = (iso: string) => skipCountKey(INPUT, new Date(iso))?.day;
    expect(day('2026-11-10T16:59:59.999Z')).toBe('2026-11-10');
    expect(day('2026-11-10T17:00:00.000Z')).toBe('2026-11-11');
    // The UTC date is still the 10th for seven more hours.
    expect(day('2026-11-10T23:59:59.999Z')).toBe('2026-11-11');
    expect(day('2026-11-10T00:00:00.000Z')).toBe('2026-11-10');
    expect(day('2026-12-31T16:59:59.999Z')).toBe('2026-12-31');
    expect(day('2026-12-31T17:00:00.000Z')).toBe('2027-01-01');
  });

  it('is exactly the four key fields, whatever else the caller passes', () => {
    expect(
      skipCountKey(
        {
          ...INPUT,
          user_id: '507f1f77bcf86cd799439011',
          email: 'member@example.com',
        } as never,
        NOON,
      ),
    ).toEqual({
      day: '2026-11-10',
      event_key: 'withdrawal.paid',
      channel: 'email',
      reason: 'opted_out',
    });
  });

  it('accepts every member message, every ops alert kind, every skip channel and every reason', () => {
    for (const event_key of [
      ...Object.keys(NOTIFICATION_EVENT_CATALOG),
      ...OPS_ALERT_EVENT_KEYS,
    ]) {
      expect(skipCountKey({ ...INPUT, event_key }, NOON)).not.toBeNull();
    }
    for (const channel of ADMIN_V2_EMAIL_SKIP_CHANNELS) {
      expect(skipCountKey({ ...INPUT, channel }, NOON)).not.toBeNull();
    }
    for (const reason of ADMIN_V2_EMAIL_SKIP_REASONS) {
      expect(skipCountKey({ ...INPUT, reason }, NOON)).not.toBeNull();
    }
  });

  it('keeps the two catalogs apart, since a counter document carries no ledger name', () => {
    const member = new Set(Object.keys(NOTIFICATION_EVENT_CATALOG));
    expect(OPS_ALERT_EVENT_KEYS.filter((key) => member.has(key))).toEqual([]);
  });

  it.each([
    ['a member id for a message', { event_key: '507f1f77bcf86cd799439011' }],
    ['an address for a message', { event_key: 'member@example.com' }],
    ['an unknown message', { event_key: 'withdrawal.teleported' }],
    ['an empty message', { event_key: '' }],
    ['the Activity row as a channel', { channel: 'in_app' }],
    ['an unknown channel', { channel: 'fax' }],
    ['an unknown reason', { reason: 'member_was_rude' }],
    [
      'free text for a reason',
      { reason: 'Opted out 507f1f77bcf86cd799439011' },
    ],
    ['a non-string reason', { reason: 42 }],
  ])('refuses %s', (_name, override) => {
    expect(skipCountKey({ ...INPUT, ...override } as never, NOON)).toBeNull();
  });

  it('refuses a time that is not a valid date', () => {
    expect(skipCountKey(INPUT, new Date(Number.NaN))).toBeNull();
    expect(skipCountKey(INPUT, '2026-11-10' as never)).toBeNull();
  });
});

describe('NotificationSkipCounterService (#5813)', () => {
  it('raises one counter by one: an upsert on the four key fields, $inc of one, nothing else', async () => {
    const { service, updateOne } = harness();
    service.record(INPUT, NOON);
    await service.idle();
    expect(updateOne).toHaveBeenCalledTimes(1);
    expect(updateOne).toHaveBeenCalledWith(
      {
        day: '2026-11-10',
        event_key: 'withdrawal.paid',
        channel: 'email',
        reason: 'opted_out',
      },
      { $inc: { count: 1 } },
      { upsert: true, maxTimeMS: SKIP_COUNTER_MAX_TIME_MS },
    );
  });

  it('counts each decision: three skips of one key are three increments of that key', async () => {
    const { service, updateOne } = harness();
    for (let i = 0; i < 3; i += 1) service.record(INPUT, NOON);
    await service.idle();
    expect(updateOne).toHaveBeenCalledTimes(3);
    const filters = updateOne.mock.calls.map((call) => (call as unknown[])[0]);
    expect(new Set(filters.map((filter) => JSON.stringify(filter))).size).toBe(
      1,
    );
  });

  it('keys different reasons, channels and messages apart', async () => {
    const { service, updateOne } = harness();
    service.record(INPUT, NOON);
    service.record({ ...INPUT, reason: 'no_verified_email' }, NOON);
    service.record({ ...INPUT, channel: 'push' }, NOON);
    service.record({ ...INPUT, event_key: 'cashback.tracked' }, NOON);
    await service.idle();
    const filters = updateOne.mock.calls.map((call) => (call as unknown[])[0]);
    expect(new Set(filters.map((filter) => JSON.stringify(filter))).size).toBe(
      4,
    );
  });

  it('takes the Bangkok day of the moment of the call when no time is passed', async () => {
    useClock(new Date('2026-11-10T16:59:59.000Z'));
    const { service, updateOne } = harness();
    service.record(INPUT);
    jest.setSystemTime(new Date('2026-11-10T17:00:01.000Z'));
    service.record(INPUT);
    await service.idle();
    const days = updateOne.mock.calls.map(
      (call) => ((call as unknown[])[0] as { day: string }).day,
    );
    expect(days).toEqual(['2026-11-10', '2026-11-11']);
  });

  it('returns nothing and writes later: the caller never waits for the readiness check or the write', async () => {
    const exec = jest.fn(() => new Promise(() => undefined));
    const { service, updateOne } = harness({ exec });
    expect(service.record(INPUT, NOON)).toBeUndefined();
    // Not even started: the index check comes first and is itself asynchronous.
    expect(updateOne).not.toHaveBeenCalled();
    await nextTurn();
    expect(updateOne).toHaveBeenCalledTimes(1);
  });

  it('writes the four fields and the increment only, whatever the caller passes (no member id, no address)', async () => {
    const { service, updateOne } = harness();
    service.record(
      {
        ...INPUT,
        user_id: '507f1f77bcf86cd799439011',
        email: 'member@example.com',
        occurrenceId: 'withdraw-1',
      } as never,
      NOON,
    );
    await service.idle();
    // The exact shape, so a field a caller sneaks in cannot ride along.
    expect(updateOne.mock.calls).toEqual([
      [
        {
          day: '2026-11-10',
          event_key: 'withdrawal.paid',
          channel: 'email',
          reason: 'opted_out',
        },
        { $inc: { count: 1 } },
        { upsert: true, maxTimeMS: SKIP_COUNTER_MAX_TIME_MS },
      ],
    ]);
    expect(JSON.stringify(updateOne.mock.calls)).not.toMatch(
      /507f1f77|member@example|withdraw-1|user_id|occurrence/,
    );
  });

  describe('fails closed without the unique key', () => {
    it('writes nothing while the key is missing, and asks Mongo once however many skips arrive', async () => {
      useClock(NOON);
      const { service, updateOne, indexes } = harness({ indexes: [ID_INDEX] });
      for (let i = 0; i < 5; i += 1) service.record(INPUT);
      await service.idle();
      expect(updateOne).not.toHaveBeenCalled();
      expect(indexes).toHaveBeenCalledTimes(1);

      jest.advanceTimersByTime(SKIP_COUNTER_INDEX_MISSING_RECHECK_MS - 1);
      service.record(INPUT);
      await service.idle();
      expect(indexes).toHaveBeenCalledTimes(1);
      expect(updateOne).not.toHaveBeenCalled();
    });

    it('starts counting within a minute of the migration, with no restart', async () => {
      useClock(NOON);
      const { service, updateOne, indexes } = harness({ indexes: [ID_INDEX] });
      service.record(INPUT);
      await service.idle();
      expect(updateOne).not.toHaveBeenCalled();

      indexes.mockResolvedValue([ID_INDEX, UNIQUE_INDEX]);
      jest.advanceTimersByTime(SKIP_COUNTER_INDEX_MISSING_RECHECK_MS);
      service.record(INPUT);
      await service.idle();
      expect(updateOne).toHaveBeenCalledTimes(1);
      expect(indexes).toHaveBeenCalledTimes(2);
    });

    it('trusts a key it has seen for five minutes, then checks again and stops if it is gone', async () => {
      useClock(NOON);
      const { service, updateOne, indexes } = harness();
      service.record(INPUT);
      await service.idle();
      jest.advanceTimersByTime(SKIP_COUNTER_INDEX_RECHECK_MS - 1);
      service.record(INPUT);
      await service.idle();
      expect(indexes).toHaveBeenCalledTimes(1);
      expect(updateOne).toHaveBeenCalledTimes(2);

      indexes.mockResolvedValue([ID_INDEX]);
      jest.advanceTimersByTime(1);
      service.record(INPUT);
      await service.idle();
      expect(indexes).toHaveBeenCalledTimes(2);
      expect(updateOne).toHaveBeenCalledTimes(2);
    });

    it.each([
      ['not unique', { ...UNIQUE_INDEX, unique: false }],
      ['partial', { ...UNIQUE_INDEX, partialFilterExpression: { count: 1 } }],
      ['sparse', { ...UNIQUE_INDEX, sparse: true }],
      ['hidden', { ...UNIQUE_INDEX, hidden: true }],
      [
        'on the same fields in another order',
        {
          ...UNIQUE_INDEX,
          key: { event_key: 1, day: 1, channel: 1, reason: 1 },
        },
      ],
      ['on fewer fields', { ...UNIQUE_INDEX, key: { day: 1, event_key: 1 } }],
    ])(
      'does not take an index that is %s for the key',
      async (_name, index) => {
        const { service, updateOne } = harness({ indexes: [ID_INDEX, index] });
        service.record(INPUT, NOON);
        await service.idle();
        expect(updateOne).not.toHaveBeenCalled();
      },
    );

    it('treats an index list it cannot read as missing, and says so without naming anything', async () => {
      const { service, updateOne, indexes } = harness();
      indexes.mockRejectedValue(
        new Error('socket closed for 507f1f77bcf86cd799439011'),
      );
      service.record(INPUT, NOON);
      await service.idle();
      expect(updateOne).not.toHaveBeenCalled();
      const said = warn.mock.calls.map((call) => String(call[0])).join('\n');
      expect(said).toContain('Error');
      expect(said).not.toContain('507f1f77');
      expect(said).not.toContain('socket closed');
    });

    it('keeps failing closed for the skips that follow an index list it could not read, without asking again for a minute, then counts once it can read it', async () => {
      useClock(NOON);
      const { service, updateOne, indexes } = harness();
      indexes.mockRejectedValueOnce(new Error('socket closed'));
      service.record(INPUT);
      await service.idle();
      expect(updateOne).not.toHaveBeenCalled();

      // The next skips, inside the minute, are refused too, from what the
      // failed look found: nothing is trusted from a look that failed.
      service.record(INPUT);
      service.record(INPUT);
      await service.idle();
      expect(updateOne).not.toHaveBeenCalled();
      expect(indexes).toHaveBeenCalledTimes(1);

      jest.advanceTimersByTime(SKIP_COUNTER_INDEX_MISSING_RECHECK_MS);
      service.record(INPUT);
      await service.idle();
      expect(indexes).toHaveBeenCalledTimes(2);
      expect(updateOne).toHaveBeenCalledTimes(1);
    });

    it('says once that counting is not set up, and once when it starts', async () => {
      useClock(NOON);
      const { service, indexes } = harness({ indexes: [ID_INDEX] });
      service.record(INPUT);
      await service.idle();
      jest.advanceTimersByTime(SKIP_COUNTER_INDEX_MISSING_RECHECK_MS);
      service.record(INPUT);
      await service.idle();
      const notSetUp = warn.mock.calls.filter((call) =>
        /not set up/.test(String(call[0])),
      );
      expect(notSetUp).toHaveLength(1);
      expect(String(notSetUp[0][0])).toContain(
        'npm run migrate:notification-skip-count-index',
      );

      indexes.mockResolvedValue([ID_INDEX, UNIQUE_INDEX]);
      jest.advanceTimersByTime(SKIP_COUNTER_INDEX_MISSING_RECHECK_MS);
      service.record(INPUT);
      await service.idle();
      expect(
        log.mock.calls.filter((call) => /counting/i.test(String(call[0]))),
      ).toHaveLength(1);
    });
  });

  describe('never throws, never rejects', () => {
    const failures: Array<[string, () => ReturnType<typeof harness>]> = [
      [
        'the write rejects',
        () =>
          harness({
            exec: jest.fn().mockRejectedValue(
              Object.assign(
                new Error('E11000 for member 507f1f77bcf86cd799439011'),
                {
                  code: 11000,
                },
              ),
            ),
          }),
      ],
      [
        'the write throws at once',
        () => {
          const h = harness();
          h.updateOne.mockImplementation(() => {
            throw new Error('sync boom 507f1f77bcf86cd799439011');
          });
          return h;
        },
      ],
      [
        'the index check rejects',
        () => {
          const h = harness();
          h.indexes.mockRejectedValue(new Error('socket closed'));
          return h;
        },
      ],
      [
        'the index check throws at once',
        () => {
          const h = harness();
          h.indexes.mockImplementation(() => {
            throw new Error('sync index boom');
          });
          return h;
        },
      ],
    ];

    it.each(failures)(
      'when %s: record returns, idle settles, and one warning names the message, channel, reason and error type only',
      async (_name, make) => {
        const { service } = make();
        expect(() => service.record(INPUT, NOON)).not.toThrow();
        await expect(service.idle()).resolves.toBeUndefined();
        expect(warn).toHaveBeenCalled();
        const said = warn.mock.calls.map((call) => String(call[0])).join('\n');
        expect(said).not.toMatch(/507f1f77|E11000|sync boom|socket closed/);
      },
    );

    it('says what failed: the message, channel, reason and error name', async () => {
      const { service } = harness({
        exec: jest.fn().mockRejectedValue(new TypeError('x')),
      });
      service.record(INPUT, NOON);
      await service.idle();
      const said = warn.mock.calls.map((call) => String(call[0])).join('\n');
      expect(said).toContain('withdrawal.paid');
      expect(said).toContain('email');
      expect(said).toContain('opted_out');
      expect(said).toContain('TypeError');
    });

    it('logs a failure at most once a minute, so an outage does not flood the log', async () => {
      useClock(NOON);
      const { service } = harness({
        exec: jest.fn().mockRejectedValue(new Error('down')),
      });
      for (let i = 0; i < 20; i += 1) service.record(INPUT);
      await service.idle();
      const failed = () =>
        warn.mock.calls.filter((call) => /write failed/.test(String(call[0])));
      expect(failed()).toHaveLength(1);

      jest.advanceTimersByTime(SKIP_COUNTER_LOG_INTERVAL_MS);
      service.record(INPUT);
      await service.idle();
      expect(failed()).toHaveLength(2);
    });

    it('refuses what is not countable without throwing, and says so without echoing it', async () => {
      const { service, updateOne } = harness();
      expect(() =>
        service.record(
          { ...INPUT, event_key: 'member@example.com' } as never,
          NOON,
        ),
      ).not.toThrow();
      await service.idle();
      expect(updateOne).not.toHaveBeenCalled();
      const said = warn.mock.calls.map((call) => String(call[0])).join('\n');
      expect(said).toMatch(/not counted/i);
      expect(said).not.toContain('member@example.com');
    });
  });

  describe('is bounded: it drops, it never queues', () => {
    it(`starts at most ${SKIP_COUNTER_MAX_IN_FLIGHT} writes at once while Mongo does not answer, and says so once`, async () => {
      const exec = jest.fn(() => new Promise(() => undefined));
      const { service, updateOne } = harness({ exec });
      for (let i = 0; i < SKIP_COUNTER_MAX_IN_FLIGHT + 25; i += 1) {
        service.record(INPUT, NOON);
      }
      await nextTurn();
      expect(updateOne).toHaveBeenCalledTimes(SKIP_COUNTER_MAX_IN_FLIGHT);
      expect(
        warn.mock.calls.filter((call) =>
          /dropped|saturated/i.test(String(call[0])),
        ),
      ).toHaveLength(1);
    });

    it('takes writes again as soon as in-flight ones settle', async () => {
      const { service, updateOne } = harness();
      for (let i = 0; i < SKIP_COUNTER_MAX_IN_FLIGHT; i += 1) {
        service.record(INPUT, NOON);
      }
      await service.idle();
      expect(updateOne).toHaveBeenCalledTimes(SKIP_COUNTER_MAX_IN_FLIGHT);
      service.record(INPUT, NOON);
      await service.idle();
      expect(updateOne).toHaveBeenCalledTimes(SKIP_COUNTER_MAX_IN_FLIGHT + 1);
    });
  });
});

/**
 * The review of #6111 (Medium): the counter's writes are fire-and-forget, but
 * they still borrow connections from the pool the send path reads and claims
 * from. The driver's default pool is 100, the app sets none of its own, and the
 * driver waits for a connection with no limit (`waitQueueTimeoutMS` 0). A cap
 * equal to the pool, and a write with no time limit, let a slow Mongo hold
 * every connection with increments while the sends queue behind them.
 */
describe('keeps off the pool the sends share (#6111 review)', () => {
  // Read from the installed driver, so a driver that changes its default is
  // noticed here and the cap is re-sized on purpose.
  const DRIVER_POOL = new MongoClient('mongodb://127.0.0.1:27017').options
    .maxPoolSize;

  it('is sized against the pool the app really has: the driver default, because the app sets no pool size of its own', () => {
    expect(DRIVER_POOL).toBe(100);
    const appModule = readFileSync(
      resolve(__dirname, '../app.module.ts'),
      'utf8',
    );
    // A pool size set here (or a wait limit) changes what the cap is a
    // fraction of: re-size SKIP_COUNTER_MAX_IN_FLIGHT when this fails. A size
    // given in MONGO_URI is outside what a spec can see.
    expect(appModule).not.toMatch(
      /maxPoolSize|minPoolSize|maxConnecting|waitQueueTimeoutMS/,
    );
  });

  it('caps the writes in flight at a quarter of that pool or less, so a stalled Mongo cannot starve the send path', () => {
    expect(SKIP_COUNTER_MAX_IN_FLIGHT * 4).toBeLessThanOrEqual(DRIVER_POOL);
    expect(SKIP_COUNTER_MAX_IN_FLIGHT).toBeGreaterThanOrEqual(1);
  });

  it('gives the server a time limit that is a few hundred milliseconds to two seconds: long enough for a brief stall, short enough to free the connection', () => {
    expect(Number.isInteger(SKIP_COUNTER_MAX_TIME_MS)).toBe(true);
    expect(SKIP_COUNTER_MAX_TIME_MS).toBeGreaterThanOrEqual(200);
    expect(SKIP_COUNTER_MAX_TIME_MS).toBeLessThanOrEqual(2_000);
  });

  it('puts that limit on every write', async () => {
    const { service, updateOne } = harness();
    service.record(INPUT, NOON);
    service.record({ ...INPUT, reason: 'duplicate' }, NOON);
    await service.idle();
    const options = updateOne.mock.calls.map((call) => (call as unknown[])[2]);
    expect(options).toHaveLength(2);
    for (const option of options) {
      // A number, not merely equal to the constant: `toEqual` reads an
      // undefined limit as a missing one, so a missing limit must not pass.
      expect(typeof (option as { maxTimeMS?: unknown }).maxTimeMS).toBe(
        'number',
      );
      expect(option).toEqual({
        upsert: true,
        maxTimeMS: SKIP_COUNTER_MAX_TIME_MS,
      });
    }
  });

  it('puts the same limit on the index check, the only other call it makes', async () => {
    const { service, indexes } = harness();
    service.record(INPUT, NOON);
    await service.idle();
    expect(indexes).toHaveBeenCalledTimes(1);
    expect(indexes).toHaveBeenCalledWith({
      maxTimeMS: SKIP_COUNTER_MAX_TIME_MS,
    });
  });
});
