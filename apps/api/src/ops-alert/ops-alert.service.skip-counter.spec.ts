import { MongoNotificationSkipCountAdapter } from 'src/notification/notification-skip-count.mongo.adapter';
import { Logger } from '@nestjs/common';

import {
  NotificationSkipCounterService,
  SKIP_COUNTER_MAX_TIME_MS,
} from 'src/notification/notification-skip-counter.service';

import { MongoAlertLedgerAdapter } from './alert-ledger.mongo.adapter';
import { OpsAlertService } from './ops-alert.service';

/**
 * #5813: the two skips `OpsAlertService` decides (no usable ops mailbox, and a
 * repeat of an occurrence) are each counted once, under email, and the counter
 * can never change an alert or delay it. A send that happens, an unknown alert
 * kind and a missing occurrence id count nothing.
 */

const OPS_MAILBOX = 'ops-team@gogocash.example';
const EVENT = 'ops.withdrawal.requested';
const INPUT = {
  event: EVENT,
  occurrenceId: 'withdrawal-secret-9',
  vars: { amount: '1,500.00', currency: 'THB', method: 'bank_transfer' },
} as const;

type Args = {
  recipient?: string | undefined;
  duplicate?: boolean;
  counter?: { record: jest.Mock } | NotificationSkipCounterService;
};

function build(args: Args = {}) {
  const recipient = 'recipient' in args ? args.recipient : OPS_MAILBOX;
  const deliveryModel = {
    create: jest.fn(async () => {
      if (args.duplicate) {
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
    renderOpsAlert: jest.fn().mockResolvedValue('<p>alert</p>'),
  };
  const recipients = {
    recipientsFor: jest.fn().mockResolvedValue([OPS_MAILBOX]),
  };
  const config = {
    get: (key: string) =>
      key === 'env.OPS_ALERT_EMAIL' ? recipient : undefined,
  };
  const counter = args.counter ?? { record: jest.fn() };
  const service = new OpsAlertService(
    new MongoAlertLedgerAdapter(deliveryModel as never),
    emailService as never,
    branded as never,
    recipients as never,
    config as never,
    counter as never,
  );
  return {
    service,
    deliveryModel,
    emailService,
    counter,
    recorded: () =>
      ((counter as { record: jest.Mock }).record.mock.calls as unknown[][]).map(
        (call) => call[0],
      ),
  };
}

let logs: Record<'error' | 'warn' | 'log', jest.SpyInstance>;
beforeEach(() => {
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
  jest.useRealTimers();
  jest.restoreAllMocks();
});

const skipped = (reason: string) => ({
  event_key: EVENT,
  channel: 'email',
  reason,
});

describe('OpsAlertService counts its skips (#5813)', () => {
  it('counts nothing for an alert that is sent', async () => {
    const h = build();
    await expect(h.service.dispatch(INPUT)).resolves.toEqual({
      status: 'sent',
    });
    expect(h.recorded()).toEqual([]);
  });

  it.each([
    ['unset', undefined],
    ['blank', '   '],
    ['not an address', 'ops mailbox'],
    ['missing the domain', 'ops@'],
  ])(
    'counts one not_configured skip, with no ledger row and no mail, when OPS_ALERT_EMAIL is %s',
    async (_name, recipient) => {
      const h = build({ recipient });
      await expect(h.service.dispatch(INPUT)).resolves.toEqual({
        status: 'skipped_not_configured',
      });
      expect(h.recorded()).toEqual([skipped('not_configured')]);
      expect(h.deliveryModel.create).not.toHaveBeenCalled();
      expect(h.emailService.sendEmail).not.toHaveBeenCalled();
    },
  );

  it('counts one duplicate skip for a repeat of an occurrence', async () => {
    const h = build({ duplicate: true });
    await expect(h.service.dispatch(INPUT)).resolves.toEqual({
      status: 'skipped_duplicate',
    });
    expect(h.recorded()).toEqual([skipped('duplicate')]);
    expect(h.emailService.sendEmail).not.toHaveBeenCalled();
  });

  it('counts nothing for an unknown alert kind or a missing occurrence id: both are failures, not skips', async () => {
    const unknown = build();
    await expect(
      unknown.service.dispatch({ ...INPUT, event: 'ops.nope' as never }),
    ).resolves.toEqual({ status: 'failed' });
    const unnamed = build();
    await expect(
      unnamed.service.dispatch({ ...INPUT, occurrenceId: '  ' }),
    ).resolves.toEqual({ status: 'failed' });
    expect(unknown.recorded()).toEqual([]);
    expect(unnamed.recorded()).toEqual([]);
  });

  it('hands the counter the catalog key, the channel and the reason and nothing else', async () => {
    const h = build({ recipient: '' });
    await h.service.dispatch(INPUT);
    expect(h.recorded()).toEqual([skipped('not_configured')]);
    expect(Object.keys(h.recorded()[0] as object).sort()).toEqual([
      'channel',
      'event_key',
      'reason',
    ]);
  });
});

describe('the counter can never change an ops alert or delay it (#5813)', () => {
  const counters: Array<[string, () => { record: jest.Mock }]> = [
    [
      'throws at once',
      () => ({
        record: jest.fn(() => {
          throw new Error(`boom for ${OPS_MAILBOX}`);
        }),
      }),
    ],
    [
      'returns a promise that rejects',
      () => ({
        record: jest.fn(() =>
          Promise.reject(new Error(`boom for ${OPS_MAILBOX}`)),
        ),
      }),
    ],
    [
      'returns a promise that never settles',
      () => ({ record: jest.fn(() => new Promise<void>(() => undefined)) }),
    ],
  ];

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

  it.each(counters)(
    'a counter that %s: the same result for a missing mailbox and for a repeat, and the dispatch settles',
    async (name, makeCounter) => {
      for (const args of [{ recipient: '' }, { duplicate: true }] as Args[]) {
        const baseline = build(args);
        const expected = await baseline.service.dispatch(INPUT);

        const h = build({ ...args, counter: makeCounter() });
        const settled = await withinMs(h.service.dispatch(INPUT), 1_000);

        expect(settled).not.toBe('hung');
        expect(settled).toEqual(expected);
        expect(h.deliveryModel.create.mock.calls).toEqual(
          baseline.deliveryModel.create.mock.calls,
        );
        expect(
          (h.counter as { record: jest.Mock }).record,
        ).toHaveBeenCalledTimes(1);
        // A counter that fails is caught and logged, not left to surface later.
        // (One that never settles has nothing to log.)
        await new Promise<void>((resolve) => setImmediate(resolve));
        const logged = logs.error.mock.calls.filter((call) =>
          String(call[0]).startsWith('Skip count not recorded'),
        );
        expect(logged.length).toBeGreaterThanOrEqual(
          name === 'returns a promise that never settles' ? 0 : 1,
        );
        logs.error.mockClear();
      }
    },
  );

  it('logs the alert kind, the channel and the reason and the error type, never the mailbox or the error text', async () => {
    const h = build({
      recipient: '',
      counter: {
        record: jest.fn(() => {
          throw new TypeError(`boom for ${OPS_MAILBOX}`);
        }),
      },
    });
    await h.service.dispatch(INPUT);
    const said = [...logs.error.mock.calls, ...logs.warn.mock.calls]
      .map((call) => String(call[0]))
      .join('\n');
    expect(said).toContain(EVENT);
    expect(said).toContain('not_configured');
    expect(said).toContain('TypeError');
    expect(said).not.toContain(OPS_MAILBOX);
    expect(said).not.toContain('boom');
  });

  it('works with no counter wired at all', async () => {
    const deliveryModel = { create: jest.fn(), updateOne: jest.fn() };
    const service = new OpsAlertService(
      new MongoAlertLedgerAdapter(deliveryModel as never),
      {} as never,
      {} as never,
      {} as never,
      { get: () => '' } as never,
    );
    await expect(service.dispatch(INPUT)).resolves.toEqual({
      status: 'skipped_not_configured',
    });
  });
});

describe('with the real counter: one upsert on the Bangkok day, and no mailbox or occurrence in it (#5813)', () => {
  const UNIQUE = {
    name: 'notification_skip_count_unique_v1',
    key: { day: 1, event_key: 1, channel: 1, reason: 1 },
    unique: true,
  };

  function realCounter() {
    const updateOne = jest.fn(() => ({
      exec: jest.fn().mockResolvedValue({}),
    }));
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

  it.each([
    [
      '23:59:59.999 in Bangkok is still the 10th',
      '2026-11-10T16:59:59.999Z',
      '2026-11-10',
    ],
    [
      'midnight in Bangkok is the 11th',
      '2026-11-10T17:00:00.000Z',
      '2026-11-11',
    ],
  ])('%s', async (_name, instant, day) => {
    jest.useFakeTimers({
      now: new Date(instant),
      doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'],
    });
    const { counter, updateOne } = realCounter();
    const h = build({ recipient: '', counter });

    await h.service.dispatch(INPUT);
    await counter.idle();

    expect(updateOne.mock.calls).toEqual([
      [
        { day, event_key: EVENT, channel: 'email', reason: 'not_configured' },
        { $inc: { count: 1 } },
        { upsert: true, maxTimeMS: SKIP_COUNTER_MAX_TIME_MS },
      ],
    ]);
  });

  it('counts a repeat on the same key, and never writes the mailbox or the occurrence id', async () => {
    const { counter, updateOne } = realCounter();
    const h = build({ duplicate: true, counter });
    await h.service.dispatch(INPUT);
    await counter.idle();
    expect(updateOne).toHaveBeenCalledTimes(1);
    const written = JSON.stringify(updateOne.mock.calls);
    expect(written).toContain('duplicate');
    expect(written).not.toContain(OPS_MAILBOX);
    expect(written).not.toContain('withdrawal-secret-9');
  });
});
