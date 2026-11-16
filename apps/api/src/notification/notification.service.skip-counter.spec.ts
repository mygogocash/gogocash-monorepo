import { MongoNotificationSkipCountAdapter } from './notification-skip-count.mongo.adapter';
import { MongoNotificationPreferenceAdapter } from './notification-preference.mongo.adapter';
import { MongoNotificationDeliveryAdapter } from './notification-delivery.mongo.adapter';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { ADMIN_V2_EMAIL_SKIP_REASONS } from '@gogocash/contracts';
import { Logger } from '@nestjs/common';
import { Types } from 'mongoose';

import { projectFields } from 'src/test-support/project-fields';

import { NOTIFICATION_EVENT_CATALOG } from './notification-event.catalog';
import {
  NotificationSkipCounterService,
  SKIP_COUNTER_MAX_TIME_MS,
} from './notification-skip-counter.service';
import {
  NotificationService,
  type NotificationDispatchInput,
} from './notification.service';
import type { PushDispatchSummary } from './push-dispatcher.service';

/**
 * #5813: every skip decision `NotificationService` makes raises one counter
 * (`NotificationSkipCounterService.record`), and the counter can never change
 * what the send does or how long it takes. Kept out of
 * `notification.service.spec.ts`, which renders real emails.
 *
 * What is NOT a skip is pinned as hard as what is: a send that happens, a push
 * to a member with no device (it writes a `failed` ledger row, so the ledger
 * already counts it), an event that does not use the channel, a channel that is
 * not wired, and the Activity row.
 */

const USER_ID = new Types.ObjectId().toHexString();
const ADDRESS = 'member@example.com';
const EVENT = 'withdrawal.paid';
const fingerprintOf = (address: string) =>
  createHash('sha256').update(address.trim().toLowerCase()).digest('hex');

const SENT_PUSH: PushDispatchSummary = {
  status: 'sent',
  attempted: 1,
  sent: 1,
  retried: 0,
  pruned: 0,
  failed: 0,
};

const OPEN_GATES: Record<string, string> = {
  PUSH_ENABLED: '1',
  PUSH_INTERNAL_USER_IDS: USER_ID,
  LINE_NOTIFY_ENABLED: '1',
  LINE_MESSAGING_CHANNEL_TOKEN: 'line-token',
};

const member = (overrides: Record<string, unknown> = {}) => ({
  _id: USER_ID,
  email: ADDRESS,
  email_verified: true,
  market: 'TH',
  id_line: 'U-line-1',
  locale: 'en',
  ...overrides,
});
const allOn = {
  user_id: USER_ID,
  email_enabled: true,
  push_enabled: true,
  line_enabled: true,
};

type Skip = {
  event_key: string;
  channel: 'email' | 'push' | 'line';
  reason: string;
};
const skip = (
  channel: Skip['channel'],
  reason: string,
  event_key = EVENT,
): Skip => ({ event_key, channel, reason });

type Args = {
  user?: Record<string, unknown> | null;
  preference?: Record<string, unknown> | null;
  duplicateOn?: ReadonlyArray<'email' | 'push' | 'line'>;
  pushSummary?: PushDispatchSummary;
  omitPush?: boolean;
  omitLine?: boolean;
  counter?: { record: jest.Mock } | NotificationSkipCounterService;
};

function build(args: Args = {}) {
  const user = args.user === undefined ? member() : args.user;
  const preference = args.preference === undefined ? allOn : args.preference;
  const userModel = {
    findById: jest.fn().mockReturnValue({
      select: jest.fn((fields: unknown) => ({
        lean: jest.fn().mockResolvedValue(projectFields(user, fields)),
      })),
    }),
  };
  const preferenceModel = {
    findOne: jest.fn().mockReturnValue({
      lean: jest.fn().mockResolvedValue(preference),
    }),
  };
  const deliveryModel = {
    create: jest.fn(async (doc: { channel?: string }) => {
      if (
        doc?.channel &&
        (args.duplicateOn as readonly string[] | undefined)?.includes(
          doc.channel,
        )
      ) {
        throw Object.assign(new Error('dup'), { code: 11000 });
      }
      return {};
    }),
    updateOne: jest.fn().mockResolvedValue({}),
  };
  const emailService = {
    sendEmail: jest.fn().mockResolvedValue({ providerMessageId: 'msg-1' }),
  };
  const branded = {
    renderNotification: jest.fn().mockResolvedValue('<p>notice</p>'),
  };
  const dispatchToUser = jest
    .fn()
    .mockResolvedValue(args.pushSummary ?? SENT_PUSH);
  const pushText = jest.fn().mockResolvedValue(true);
  const counter = args.counter ?? { record: jest.fn() };
  const service = new NotificationService(
    userModel as never,
    new MongoNotificationPreferenceAdapter(preferenceModel as never),
    new MongoNotificationDeliveryAdapter(deliveryModel as never),
    emailService as never,
    branded as never,
    args.omitPush ? undefined : ({ dispatchToUser } as never),
    args.omitLine ? undefined : ({ pushText } as never),
    counter as never,
  );
  return {
    service,
    deliveryModel,
    emailService,
    dispatchToUser,
    pushText,
    counter,
    recorded: () =>
      ((counter as { record: jest.Mock }).record.mock.calls as unknown[][]).map(
        (call) => call[0],
      ),
  };
}

const input = (
  overrides: Partial<NotificationDispatchInput> = {},
): NotificationDispatchInput => ({
  event: EVENT,
  userId: USER_ID,
  occurrenceId: 'wd_1',
  vars: { amount: '100' },
  ...overrides,
});

let logs: Record<'error' | 'warn' | 'log', jest.SpyInstance>;
beforeEach(() => {
  Object.assign(process.env, OPEN_GATES);
  logs = {
    error: jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined),
    warn: jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined),
    log: jest
      .spyOn(Logger.prototype, 'log')
      .mockImplementation(() => undefined),
  };
});
afterEach(() => {
  for (const name of Object.keys(OPEN_GATES)) delete process.env[name];
  delete process.env.EMAIL_UNDELIVERABLE_SKIP_ENABLED;
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe('what the scenarios assume about the catalog', () => {
  it('withdrawal.paid uses email, push and LINE and is not always sent; cashback.tracked has no push; security.new_sign_in is always sent', () => {
    expect([...NOTIFICATION_EVENT_CATALOG['withdrawal.paid'].channels]).toEqual(
      ['email', 'push', 'line'],
    );
    expect(NOTIFICATION_EVENT_CATALOG['withdrawal.paid'].alwaysSend).toBe(
      false,
    );
    expect([
      ...NOTIFICATION_EVENT_CATALOG['cashback.tracked'].channels,
    ]).toEqual(['email', 'line']);
    expect(NOTIFICATION_EVENT_CATALOG['security.new_sign_in']).toMatchObject({
      alwaysSend: true,
      channels: ['email', 'line'],
    });
  });
});

describe('NotificationService counts every skip decision (#5813)', () => {
  type Scenario = {
    name: string;
    args?: Args;
    env?: Record<string, string | undefined>;
    input?: Partial<NotificationDispatchInput>;
    status: string;
    skips: Skip[];
  };

  const scenarios: Scenario[] = [
    { name: 'a send that happens counts nothing', status: 'sent', skips: [] },
    {
      name: 'no account for the member id: email, push and LINE each skip',
      args: { user: null },
      status: 'skipped_unknown_user',
      skips: [
        skip('email', 'unknown_user'),
        skip('push', 'unknown_user'),
        skip('line', 'unknown_user'),
      ],
    },
    {
      name: 'a member id that is not an id: only the email channel names it (push and LINE refuse it silently)',
      input: { userId: 'not-an-object-id' },
      status: 'skipped_unknown_user',
      skips: [skip('email', 'unknown_user')],
    },
    {
      name: 'an erased account: counted once, under email, and no channel runs',
      args: {
        user: member({ anonymized_at: new Date('2026-11-01T00:00:00Z') }),
      },
      status: 'skipped_unknown_user',
      skips: [skip('email', 'unknown_user')],
    },
    {
      name: 'no verified email counts on email only',
      args: { user: member({ email_verified: false }) },
      status: 'skipped_no_verified_email',
      skips: [skip('email', 'no_verified_email')],
    },
    {
      name: 'opted out of every channel',
      args: {
        preference: {
          ...allOn,
          email_enabled: false,
          push_enabled: false,
          line_enabled: false,
        },
      },
      status: 'skipped_opted_out',
      skips: [
        skip('email', 'opted_out'),
        skip('push', 'opted_out'),
        skip('line', 'opted_out'),
      ],
    },
    {
      name: 'no preference row is no consent: opted out on every channel',
      args: { preference: null },
      status: 'skipped_opted_out',
      skips: [
        skip('email', 'opted_out'),
        skip('push', 'opted_out'),
        skip('line', 'opted_out'),
      ],
    },
    {
      name: 'an always-sent message is not an email opt-out skip, but LINE still needs its own opt-in',
      args: {
        preference: { ...allOn, email_enabled: false, line_enabled: false },
      },
      input: { event: 'security.new_sign_in' },
      status: 'sent',
      skips: [skip('line', 'opted_out', 'security.new_sign_in')],
    },
    {
      name: 'an undeliverable address counts on email (its ledger row is written as before)',
      args: {
        user: member({
          email_undeliverable_at: new Date('2026-11-07T01:02:00.000Z'),
          email_undeliverable_reason: 'hard_bounce',
          email_undeliverable_fingerprint: fingerprintOf(ADDRESS),
        }),
      },
      status: 'skipped_undeliverable',
      skips: [skip('email', 'undeliverable')],
    },
    {
      name: 'a repeat of an occurrence the ledger already holds, on every channel',
      args: { duplicateOn: ['email', 'push', 'line'] },
      status: 'skipped_duplicate',
      skips: [
        skip('email', 'duplicate'),
        skip('push', 'duplicate'),
        skip('line', 'duplicate'),
      ],
    },
    {
      name: 'push limited to a rollout list the member is not on',
      env: { PUSH_INTERNAL_USER_IDS: undefined },
      status: 'sent',
      skips: [skip('push', 'not_in_rollout')],
    },
    {
      name: 'push switched off',
      env: { PUSH_ENABLED: undefined },
      status: 'sent',
      skips: [skip('push', 'channel_off')],
    },
    {
      name: 'LINE switched off',
      env: { LINE_NOTIFY_ENABLED: undefined },
      status: 'sent',
      skips: [skip('line', 'channel_off')],
    },
    {
      name: 'LINE switched on but with no token to send with',
      env: { LINE_MESSAGING_CHANNEL_TOKEN: undefined },
      status: 'sent',
      skips: [skip('line', 'channel_off')],
    },
    {
      name: 'no LINE account linked',
      args: { user: member({ id_line: '' }) },
      status: 'sent',
      skips: [skip('line', 'no_line_account')],
    },
    {
      name: 'a push to a member with no device is NOT a skip: its claim row is marked failed, which the ledger counts',
      args: {
        pushSummary: {
          status: 'skipped_no_devices',
          attempted: 0,
          sent: 0,
          retried: 0,
          pruned: 0,
          failed: 0,
        },
      },
      status: 'sent',
      skips: [],
    },
    {
      name: 'an event that does not use push is not a push skip, even with push off',
      env: { PUSH_ENABLED: undefined },
      input: { event: 'cashback.tracked' },
      status: 'sent',
      skips: [],
    },
    {
      name: 'a push dispatcher and a LINE transport that are not wired are not skips',
      args: { omitPush: true, omitLine: true, preference: null },
      status: 'skipped_opted_out',
      skips: [skip('email', 'opted_out')],
    },
  ];

  it.each(scenarios)('$name', async (scenario) => {
    for (const [name, value] of Object.entries(scenario.env ?? {})) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    const h = build(scenario.args);

    const result = await h.service.dispatch(input(scenario.input));

    // The email status is what it always was.
    expect(result.status).toBe(scenario.status);
    // Exactly these counters, once each, and each with exactly the three
    // fields: no day (the counter takes the moment of the call), no member.
    expect(h.recorded()).toHaveLength(scenario.skips.length);
    expect(h.recorded()).toEqual(expect.arrayContaining(scenario.skips));
    // The Activity row is never counted.
    for (const call of h.recorded() as Skip[]) {
      expect(['email', 'push', 'line']).toContain(call.channel);
      expect(Object.keys(call).sort()).toEqual([
        'channel',
        'event_key',
        'reason',
      ]);
    }
  });

  it('writes the undeliverable ledger skip row exactly as before, beside the counter', async () => {
    const h = build({
      user: member({
        email_undeliverable_at: new Date('2026-11-07T01:02:00.000Z'),
        email_undeliverable_reason: 'complaint',
        email_undeliverable_fingerprint: fingerprintOf(ADDRESS),
      }),
    });
    await h.service.dispatch(input());
    expect(h.deliveryModel.create).toHaveBeenCalledWith(
      expect.objectContaining({
        channel: 'email',
        idempotency_key: 'withdrawal.paid:email:wd_1:undeliverable',
        status: 'skipped',
        skip_reason: 'undeliverable',
        undeliverable_reason: 'complaint',
      }),
    );
    expect(h.emailService.sendEmail).not.toHaveBeenCalled();
    expect(h.recorded()).toContainEqual(skip('email', 'undeliverable'));
  });

  it('marks the no-device push claim failed, as before, and counts no skip', async () => {
    const h = build({
      pushSummary: {
        status: 'skipped_no_devices',
        attempted: 0,
        sent: 0,
        retried: 0,
        pruned: 0,
        failed: 0,
      },
    });
    await h.service.dispatch(input());
    expect(h.deliveryModel.updateOne).toHaveBeenCalledWith(
      { idempotency_key: 'withdrawal.paid:push:wd_1' },
      { $set: { status: 'failed' } },
    );
    expect(h.recorded()).toEqual([]);
  });

  it('works with no counter wired at all, as every module that provides it without the counter does', async () => {
    const h = build({ preference: null });
    const unwired = new NotificationService(
      {
        findById: jest.fn().mockReturnValue({
          select: jest.fn(() => ({
            lean: jest.fn().mockResolvedValue(member()),
          })),
        }),
      } as never,
      new MongoNotificationPreferenceAdapter({
        findOne: jest.fn().mockReturnValue({
          lean: jest.fn().mockResolvedValue(null),
        }),
      } as never),
      new MongoNotificationDeliveryAdapter(h.deliveryModel as never),
      h.emailService as never,
      {} as never,
    );
    await expect(unwired.dispatch(input())).resolves.toEqual({
      status: 'skipped_opted_out',
    });
  });
});

describe('the counter can never change a send or delay it (#5813)', () => {
  /** An opted-out member: email, push and LINE all skip, so the counter is called three times. */
  const optedOut: Args = { preference: null };

  // The in-app ledger row stamps `sent_at` from the clock, so two runs a
  // millisecond apart would differ in a field that has nothing to do with the
  // counter. Only `Date` is frozen: promises and timers run.
  beforeEach(() => {
    jest.useFakeTimers({
      now: new Date('2026-11-10T05:00:00.000Z'),
      doNotFake: [
        'nextTick',
        'setImmediate',
        'queueMicrotask',
        'setTimeout',
        'clearTimeout',
        'setInterval',
        'clearInterval',
      ],
    });
  });

  /** The promise's value, or 'hung' when it has not settled by `ms`. The timer never outlives the test. */
  async function withinMs<T>(
    promise: Promise<T>,
    ms: number,
  ): Promise<T | 'hung'> {
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        promise,
        new Promise<'hung'>((resolve) => {
          timer = setTimeout(() => resolve('hung'), ms);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  const counters: Array<[string, () => { record: jest.Mock }]> = [
    [
      'throws at once',
      () => ({
        record: jest.fn(() => {
          throw new Error(`boom for ${USER_ID} at ${ADDRESS}`);
        }),
      }),
    ],
    [
      'returns a promise that rejects',
      () => ({
        record: jest.fn(() =>
          Promise.reject(new Error(`boom for ${USER_ID} at ${ADDRESS}`)),
        ),
      }),
    ],
    [
      'returns a promise that never settles',
      () => ({ record: jest.fn(() => new Promise<void>(() => undefined)) }),
    ],
  ];

  it.each(counters)(
    'a counter that %s: the same result, the same ledger writes, and the dispatch settles',
    async (name, makeCounter) => {
      const baseline = build({ ...optedOut });
      const expected = await baseline.service.dispatch(input());

      const h = build({ ...optedOut, counter: makeCounter() });
      const settled = await withinMs(h.service.dispatch(input()), 1_000);

      expect(settled).not.toBe('hung');
      expect(settled).toEqual(expected);
      expect(h.deliveryModel.create.mock.calls).toEqual(
        baseline.deliveryModel.create.mock.calls,
      );
      expect(h.deliveryModel.updateOne.mock.calls).toEqual(
        baseline.deliveryModel.updateOne.mock.calls,
      );
      expect(h.emailService.sendEmail).not.toHaveBeenCalled();
      // It still tried to count all three skips.
      expect((h.counter as { record: jest.Mock }).record).toHaveBeenCalledTimes(
        3,
      );
      // A counter that fails is caught and logged, not left to surface later:
      // one line for each of the three skips. (One that never settles has
      // nothing to log.)
      await new Promise<void>((resolve) => setImmediate(resolve));
      const logged = logs.error.mock.calls.filter((call) =>
        String(call[0]).startsWith('Skip count not recorded'),
      );
      expect(logged).toHaveLength(
        name === 'returns a promise that never settles' ? 0 : 3,
      );
    },
  );

  it('a counter that fails does not stop a send that would have happened', async () => {
    const h = build({
      user: member({ email_verified: false }),
      counter: {
        record: jest.fn(() => {
          throw new Error('boom');
        }),
      },
    });
    await expect(h.service.dispatch(input())).resolves.toEqual({
      status: 'skipped_no_verified_email',
    });
    // Push and LINE, which were not skipped, were still sent.
    expect(h.dispatchToUser).toHaveBeenCalledTimes(1);
    expect(h.pushText).toHaveBeenCalledTimes(1);
  });

  it('logs what failed by message, channel and reason and the error type, never the member, the address or the error text', async () => {
    const h = build({
      ...optedOut,
      counter: {
        record: jest.fn(() => {
          throw new TypeError(`boom for ${USER_ID} at ${ADDRESS}`);
        }),
      },
    });
    await h.service.dispatch(input());
    const said = [...logs.error.mock.calls, ...logs.warn.mock.calls]
      .map((call) => String(call[0]))
      .join('\n');
    expect(said).toContain('withdrawal.paid');
    expect(said).toContain('opted_out');
    expect(said).toContain('TypeError');
    expect(said).not.toContain(USER_ID);
    expect(said).not.toContain(ADDRESS);
    expect(said).not.toContain('boom');
  });
});

describe('with the real counter: one upsert per skip, on the Bangkok day, and no member in it (#5813)', () => {
  const UNIQUE = {
    name: 'notification_skip_count_unique_v1',
    key: { day: 1, event_key: 1, channel: 1, reason: 1 },
    unique: true,
  };

  function realCounter() {
    const exec = jest.fn().mockResolvedValue({});
    const updateOne = jest.fn(() => ({ exec }));
    const counter = new NotificationSkipCounterService(
      new MongoNotificationSkipCountAdapter({
        updateOne,
        collection: {
          indexes: jest
            .fn()
            .mockResolvedValue([{ name: '_id_', key: { _id: 1 } }, UNIQUE]),
        },
      } as never),
    );
    return { counter, updateOne };
  }

  const filters = (updateOne: jest.Mock) =>
    (updateOne.mock.calls as unknown[][]).map(
      (call) => call[0] as Record<string, string>,
    );

  it.each([
    [
      '16:59:59.999Z is 23:59:59.999 in Bangkok, still the 10th',
      '2026-11-10T16:59:59.999Z',
      '2026-11-10',
    ],
    [
      '17:00:00.000Z is midnight in Bangkok, the 11th',
      '2026-11-10T17:00:00.000Z',
      '2026-11-11',
    ],
    [
      'noon UTC is 19:00 in Bangkok, the 10th',
      '2026-11-10T12:00:00.000Z',
      '2026-11-10',
    ],
    [
      '00:30 UTC is 07:30 in Bangkok, the same date',
      '2026-11-10T00:30:00.000Z',
      '2026-11-10',
    ],
  ])('%s', async (_name, instant, day) => {
    jest.useFakeTimers({
      now: new Date(instant),
      doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'],
    });
    const { counter, updateOne } = realCounter();
    const h = build({ preference: null, counter });

    await h.service.dispatch(input());
    await counter.idle();

    expect(filters(updateOne)).toEqual(
      expect.arrayContaining([
        {
          day,
          event_key: 'withdrawal.paid',
          channel: 'email',
          reason: 'opted_out',
        },
        {
          day,
          event_key: 'withdrawal.paid',
          channel: 'push',
          reason: 'opted_out',
        },
        {
          day,
          event_key: 'withdrawal.paid',
          channel: 'line',
          reason: 'opted_out',
        },
      ]),
    );
    expect(updateOne).toHaveBeenCalledTimes(3);
    for (const call of updateOne.mock.calls as unknown[][]) {
      expect(call[1]).toEqual({ $inc: { count: 1 } });
      expect(call[2]).toEqual({
        upsert: true,
        maxTimeMS: SKIP_COUNTER_MAX_TIME_MS,
      });
    }
  });

  it('puts a skip before midnight and the next one after it on two different days', async () => {
    jest.useFakeTimers({
      now: new Date('2026-11-10T16:59:59.999Z'),
      doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'],
    });
    const { counter, updateOne } = realCounter();
    const h = build({ user: member({ email_verified: false }), counter });

    await h.service.dispatch(input({ occurrenceId: 'a' }));
    jest.setSystemTime(new Date('2026-11-10T17:00:00.000Z'));
    await h.service.dispatch(input({ occurrenceId: 'b' }));
    await counter.idle();

    expect(filters(updateOne).map((filter) => filter.day)).toEqual([
      '2026-11-10',
      '2026-11-11',
    ]);
  });

  it('writes no member id, no address and no occurrence id, however many skips of every kind', async () => {
    const { counter, updateOne } = realCounter();
    const h = build({ preference: null, counter });
    await h.service.dispatch(input({ occurrenceId: 'withdraw-secret-77' }));
    await counter.idle();
    const written = JSON.stringify(updateOne.mock.calls);
    expect(written).not.toContain(USER_ID);
    expect(written).not.toContain(ADDRESS);
    expect(written).not.toContain('withdraw-secret-77');
    expect(written).not.toContain('user_id');
  });
});

/**
 * The contract's list of reasons is what the admin words and the counter
 * accepts. These read the two services' own source, so a reason added to the
 * contract that no code counts, or a call that counts a reason the contract
 * does not list (the counter would refuse it and log), fails here instead of
 * showing nowhere.
 */
describe("the reasons the services count are exactly the contract's list (#5813)", () => {
  const read = (file: string) => readFileSync(resolve(__dirname, file), 'utf8');
  const calls = (source: string): string[] =>
    [...source.matchAll(/this\.noteSkip\(([\s\S]*?)\);/g)].map(
      (match) => match[1],
    );
  const sources = [
    read('notification.service.ts'),
    read('../ops-alert/ops-alert.service.ts'),
  ];

  it('finds the calls at all, so a broken scan cannot pass vacuously', () => {
    expect(sources.flatMap(calls).length).toBeGreaterThan(15);
  });

  it('counts every reason the contract lists, and no other', () => {
    const channels = new Set(['email', 'push', 'line']);
    const used = new Set(
      sources
        .flatMap(calls)
        .flatMap((call) => [...call.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]))
        .filter((word) => !channels.has(word)),
    );
    expect([...used].sort()).toEqual([...ADMIN_V2_EMAIL_SKIP_REASONS].sort());
  });
});
