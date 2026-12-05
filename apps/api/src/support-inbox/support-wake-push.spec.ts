import { Logger } from '@nestjs/common';
import { Types } from 'mongoose';

import { captureEveryLog } from '../test-support/capture-every-log';

import {
  SUPPORT_WAKE_PUSH_COALESCE_MS,
  SUPPORT_WAKE_PUSH_PATH,
  SupportWakePushService,
  supportWakePushPayload,
} from './support-wake-push';
import { MongoSupportWakePushAdapter } from './support-wake-push.mongo.adapter';
import type {
  SupportPushSlotClaim,
  SupportWakePushPort,
} from './support-wake-push.port';
import { MongoSupportInboxMemberAdapter } from './support-inbox-member.mongo.adapter';

/**
 * S10 (plan 2026-09-27 §9, T8): the support-reply wake push is text-free,
 * gated like transactional push, and coalesced to one per member per 5 min.
 */

const STAFF_TEXT = 'Your claim for order 99881 at Lazada was approved';

function setup(
  options: {
    pushEnabled?: boolean;
    optedIn?: boolean;
    market?: string;
    lastPushAt?: Date | null;
    dispatchThrows?: boolean;
  } = {},
) {
  const member = new Types.ObjectId();
  const threadRow: Record<string, unknown> = {
    _id: new Types.ObjectId(),
    channel: 'in_app',
    channel_user_id: String(member),
    gogocash_user_id: member,
    last_member_push_at: options.lastPushAt ?? null,
  };
  const threads = {
    updateOne: jest.fn(
      async (
        filter: Record<string, unknown>,
        update: Record<string, unknown>,
      ) => {
        const cutoff = (
          (filter.$or as Array<Record<string, { $lte?: Date }>>)[1]
            .last_member_push_at as { $lte: Date }
        ).$lte;
        const last = threadRow.last_member_push_at as Date | null;
        if (last && last.getTime() > cutoff.getTime()) {
          return { matchedCount: 0 };
        }
        Object.assign(
          threadRow,
          (update.$set as Record<string, unknown>) ?? {},
        );
        return { matchedCount: 1 };
      },
    ),
  };
  const users = {
    findById: jest.fn(() => ({
      select: () => ({
        lean: async () => ({ market: options.market ?? 'TH' }),
      }),
    })),
  };
  const preferences = {
    getPreferences: jest.fn(async () => ({
      push: {
        enabled: options.optedIn ?? true,
        available: true,
        comingSoon: false,
      },
    })),
  };
  const dispatcher = {
    dispatchToUser: jest.fn(async () => {
      if (options.dispatchThrows)
        throw Object.assign(new Error('boom'), { code: 'E_BOOM' });
      return {
        status: 'sent',
        attempted: 1,
        sent: 1,
        retried: 0,
        pruned: 0,
        failed: 0,
      };
    }),
  };
  const service = new SupportWakePushService(
    new MongoSupportWakePushAdapter(threads as never),
    new MongoSupportInboxMemberAdapter(users as never),
    preferences as never,
    dispatcher as never,
  );
  const thread = {
    _id: threadRow._id as Types.ObjectId,
    channel: 'in_app',
    channel_user_id: String(member),
    gogocash_user_id: member,
  };
  return {
    service,
    thread,
    threadRow,
    threads,
    dispatcher,
    preferences,
    member,
  };
}

describe('SupportWakePushService', () => {
  let logSpy: jest.SpyInstance;

  beforeEach(() => {
    process.env.PUSH_ENABLED = '1';
    process.env.PUSH_ENABLED_MARKETS = 'TH';
    logSpy = jest
      .spyOn(Logger.prototype, 'log')
      .mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => {
    delete process.env.PUSH_ENABLED;
    delete process.env.PUSH_ENABLED_MARKETS;
    delete process.env.PUSH_INTERNAL_USER_IDS;
    jest.restoreAllMocks();
  });

  it('sends one generic push keyed to the staff message, opening /wallet/support', async () => {
    const { service, thread, dispatcher, member } = setup();
    const result = await service.notifyStaffReply({
      thread,
      messageId: 'msg-1',
    });

    expect(result).toBe('sent');
    expect(dispatcher.dispatchToUser).toHaveBeenCalledTimes(1);
    const request = (
      dispatcher.dispatchToUser.mock.calls[0] as unknown[]
    )[0] as {
      userId: string;
      dedupeKey: string;
      payload: (locale: 'en' | 'th' | 'vi') => unknown;
    };
    expect(request.userId).toBe(String(member));
    expect(request.dedupeKey).toBe('support:reply:msg-1');
    expect(request.payload('en')).toEqual({
      title: 'GoGoCash Support',
      body: 'You have a new reply',
      path: SUPPORT_WAKE_PUSH_PATH,
      data: { tag: 'support_reply', path: '/wallet/support' },
    });
  });

  it('is English or Thai only: a vi device gets the English copy', () => {
    expect(supportWakePushPayload('vi')).toEqual(supportWakePushPayload('en'));
    expect(supportWakePushPayload('th').body).toBe('คุณมีข้อความตอบกลับใหม่');
  });

  it('never carries message text, amounts, order ids or shop names (T8)', () => {
    for (const locale of ['en', 'th', 'vi'] as const) {
      const json = JSON.stringify(supportWakePushPayload(locale));
      expect(json).not.toContain(STAFF_TEXT);
      expect(json).not.toMatch(/\d{3,}|Lazada|claim|THB|฿/i);
      expect(Object.keys(supportWakePushPayload(locale)).sort()).toEqual([
        'body',
        'data',
        'path',
        'title',
      ]);
    }
  });

  it('coalesces a burst to one push per member per 5 minutes', async () => {
    const now = new Date('2026-09-27T10:00:00Z');
    const { service, thread, dispatcher } = setup();

    expect(
      await service.notifyStaffReply({ thread, messageId: 'a', now }),
    ).toBe('sent');
    expect(
      await service.notifyStaffReply({
        thread,
        messageId: 'b',
        now: new Date(now.getTime() + 60_000),
      }),
    ).toBe('skipped_coalesced');
    expect(
      await service.notifyStaffReply({
        thread,
        messageId: 'c',
        now: new Date(now.getTime() + SUPPORT_WAKE_PUSH_COALESCE_MS + 1),
      }),
    ).toBe('sent');
    expect(dispatcher.dispatchToUser).toHaveBeenCalledTimes(2);
  });

  it.each<[string, Parameters<typeof setup>[0], string]>([
    ['PUSH_ENABLED off', { pushEnabled: false }, 'skipped_disabled'],
    ['member opted out', { optedIn: false }, 'skipped_opted_out'],
    ['market outside the rollout', { market: 'VN' }, 'skipped_rollout'],
  ])('sends nothing when %s', async (_label, options, expected) => {
    const { service, thread, dispatcher, threadRow } = setup(options);
    if (options?.pushEnabled === false) delete process.env.PUSH_ENABLED;

    expect(await service.notifyStaffReply({ thread, messageId: 'm' })).toBe(
      expected,
    );
    expect(dispatcher.dispatchToUser).not.toHaveBeenCalled();
    // A skipped member does not burn the coalescing slot.
    expect(threadRow.last_member_push_at).toBeNull();
  });

  it('ignores anything that is not an in-app thread owned by its channel user', async () => {
    const { service, thread, dispatcher } = setup();
    expect(
      await service.notifyStaffReply({
        thread: { ...thread, channel: 'line_oa' },
        messageId: 'm',
      }),
    ).toBe('skipped_not_in_app');
    expect(
      await service.notifyStaffReply({
        thread: { ...thread, gogocash_user_id: new Types.ObjectId() },
        messageId: 'm',
      }),
    ).toBe('skipped_not_in_app');
    expect(dispatcher.dispatchToUser).not.toHaveBeenCalled();
  });

  it('never throws, and logs only the result code', async () => {
    const { service, thread } = setup({ dispatchThrows: true });
    await expect(
      service.notifyStaffReply({ thread, messageId: 'm' }),
    ).resolves.toBe('error');
    const logged = JSON.stringify(logSpy.mock.calls);
    expect(logged).toContain('support.wake_push result=error');
    expect(logged).not.toContain(STAFF_TEXT);
  });

  // #6468 Part 2: the update the claim sent before the move, in CI. The
  // recordings pin it too, but they run only on a real replica set.
  it('sends the one conditional update it always sent, with two arguments and no option', async () => {
    const now = new Date('2026-09-27T10:00:00Z');
    const { service, thread, threads } = setup();
    await service.notifyStaffReply({ thread, messageId: 'm', now });
    expect(threads.updateOne.mock.calls).toEqual([
      [
        {
          _id: thread._id,
          $or: [
            { last_member_push_at: null },
            {
              last_member_push_at: {
                $lte: new Date(now.getTime() - SUPPORT_WAKE_PUSH_COALESCE_MS),
              },
            },
          ],
        },
        { $set: { last_member_push_at: now } },
      ],
    ]);
  });

  it('leaves the slot claimed when the push fails after it', async () => {
    const now = new Date('2026-09-27T10:00:00Z');
    const { service, thread, threadRow } = setup({ dispatchThrows: true });
    await expect(
      service.notifyStaffReply({ thread, messageId: 'm', now }),
    ).resolves.toBe('error');
    expect(threadRow.last_member_push_at).toEqual(now);
  });
});

/**
 * #6468 Part 2: the claim of the member's push slot goes through
 * `SupportWakePushPort`. These run in CI on a stub port, so the service's
 * half of the contract (what it asks, what it does with each answer, and in
 * which order) is pinned without a database.
 */
describe('SupportWakePushService on the wake push port', () => {
  const NOW = new Date('2026-11-15T05:00:00.000Z');

  type Step = 'preferences' | 'member' | 'claim' | 'push';

  function portSetup(
    options: {
      claim?: boolean;
      fails?: Step;
      optedIn?: boolean;
      market?: string;
      channel?: string;
      /** The thread is linked to a member other than its channel user. */
      linkedElsewhere?: boolean;
      /** A channel user id that is not a member id; the thread is linked to it. */
      channelUserId?: string;
    } = {},
  ) {
    const order: Step[] = [];
    const claims: SupportPushSlotClaim[] = [];
    const failure = (step: Step) =>
      Object.assign(new Error(`${step} failed`), { code: `E_${step}` });
    const member = new Types.ObjectId();
    const port: SupportWakePushPort = {
      claimMemberPushSlot: jest.fn(async (claim: SupportPushSlotClaim) => {
        order.push('claim');
        claims.push(claim);
        if (options.fails === 'claim') throw failure('claim');
        return options.claim ?? true;
      }),
    };
    const users = {
      findById: jest.fn(() => ({
        select: () => ({
          lean: async () => {
            order.push('member');
            if (options.fails === 'member') throw failure('member');
            return { market: options.market ?? 'TH' };
          },
        }),
      })),
    };
    const preferences = {
      getPreferences: jest.fn(async () => {
        order.push('preferences');
        if (options.fails === 'preferences') throw failure('preferences');
        return {
          push: {
            enabled: options.optedIn ?? true,
            available: true,
            comingSoon: false,
          },
        };
      }),
    };
    const dispatcher = {
      dispatchToUser: jest.fn(async () => {
        order.push('push');
        if (options.fails === 'push') throw failure('push');
        return {
          status: 'sent',
          attempted: 1,
          sent: 1,
          retried: 0,
          pruned: 0,
          failed: 0,
        };
      }),
    };
    const service = new SupportWakePushService(
      port,
      new MongoSupportInboxMemberAdapter(users as never),
      preferences as never,
      dispatcher as never,
    );
    const thread = {
      _id: new Types.ObjectId(),
      channel: options.channel ?? 'in_app',
      channel_user_id: options.channelUserId ?? String(member),
      gogocash_user_id: (options.channelUserId ??
        (options.linkedElsewhere ? new Types.ObjectId() : member)) as never,
    };
    return { service, thread, port, order, claims, dispatcher, member };
  }

  beforeEach(() => {
    process.env.PUSH_ENABLED = '1';
    process.env.PUSH_ENABLED_MARKETS = 'TH';
  });
  afterEach(() => {
    delete process.env.PUSH_ENABLED;
    delete process.env.PUSH_ENABLED_MARKETS;
    delete process.env.PUSH_INTERNAL_USER_IDS;
    jest.restoreAllMocks();
  });

  it('asks the port once, with exactly the thread id as hex, the time it was given, and the cutoff five minutes before it', async () => {
    const { service, thread, claims } = portSetup();
    await expect(
      service.notifyStaffReply({ thread, messageId: 'm', now: NOW }),
    ).resolves.toBe('sent');
    expect(claims).toEqual([
      {
        threadId: thread._id.toHexString(),
        at: NOW,
        notAfter: new Date(NOW.getTime() - 5 * 60 * 1000),
      },
    ]);
    expect(Object.keys(claims[0]!).sort()).toEqual([
      'at',
      'notAfter',
      'threadId',
    ]);
    expect(SUPPORT_WAKE_PUSH_COALESCE_MS).toBe(5 * 60 * 1000);
  });

  it('reads the clock for the claim time when it is not given one', async () => {
    // Only `Date` is faked, so the awaits in the service run as they do.
    jest.useFakeTimers({
      now: NOW,
      doNotFake: [
        'nextTick',
        'queueMicrotask',
        'setImmediate',
        'clearImmediate',
        'setInterval',
        'clearInterval',
        'setTimeout',
        'clearTimeout',
      ],
    });
    try {
      const { service, thread, claims } = portSetup();
      await service.notifyStaffReply({ thread, messageId: 'm' });
      expect(claims[0]!.at).toEqual(NOW);
      expect(claims[0]!.notAfter).toEqual(
        new Date(NOW.getTime() - SUPPORT_WAKE_PUSH_COALESCE_MS),
      );
    } finally {
      jest.useRealTimers();
    }
  });

  it('checks preferences, then the member, then claims the slot, then pushes', async () => {
    const { service, thread, order } = portSetup();
    await service.notifyStaffReply({ thread, messageId: 'm', now: NOW });
    expect(order).toEqual(['preferences', 'member', 'claim', 'push']);
  });

  it('pushes when the port says the slot was claimed', async () => {
    const { service, thread, dispatcher } = portSetup({ claim: true });
    await expect(
      service.notifyStaffReply({ thread, messageId: 'm', now: NOW }),
    ).resolves.toBe('sent');
    expect(dispatcher.dispatchToUser).toHaveBeenCalledTimes(1);
  });

  it('answers skipped_coalesced and pushes nothing when the port says the slot was taken', async () => {
    const { service, thread, dispatcher, order } = portSetup({ claim: false });
    await expect(
      service.notifyStaffReply({ thread, messageId: 'm', now: NOW }),
    ).resolves.toBe('skipped_coalesced');
    expect(dispatcher.dispatchToUser).not.toHaveBeenCalled();
    expect(order).toEqual(['preferences', 'member', 'claim']);
  });

  it.each<[string, Parameters<typeof portSetup>[0], string]>([
    [
      'the thread is not an in-app thread',
      { channel: 'line_oa' },
      'skipped_not_in_app',
    ],
    [
      'the thread is linked to another member',
      { linkedElsewhere: true },
      'skipped_not_in_app',
    ],
    [
      'the channel user id is not a member id',
      { channelUserId: 'U1234' },
      'skipped_not_in_app',
    ],
    ['the member has opted out', { optedIn: false }, 'skipped_opted_out'],
    [
      'the member market is outside the rollout',
      { market: 'VN' },
      'skipped_rollout',
    ],
  ])('does not touch the port when %s', async (_label, options, expected) => {
    const { service, thread, port } = portSetup(options);
    await expect(
      service.notifyStaffReply({ thread, messageId: 'm', now: NOW }),
    ).resolves.toBe(expected);
    expect(port.claimMemberPushSlot).not.toHaveBeenCalled();
  });

  it.each<[string, string, Parameters<typeof portSetup>[0], boolean]>([
    ['the slot is taken', 'skipped_coalesced', { claim: false }, false],
    [
      'the thread is not an in-app thread',
      'skipped_not_in_app',
      { channel: 'line_oa' },
      false,
    ],
    [
      'the member has opted out',
      'skipped_opted_out',
      { optedIn: false },
      false,
    ],
    [
      'the member market is outside the rollout',
      'skipped_rollout',
      { market: 'VN' },
      false,
    ],
    ['push is switched off', 'skipped_disabled', {}, true],
  ])(
    'logs one line and nothing else, at any level or channel, when %s',
    async (_label, result, options, switchedOff) => {
      if (switchedOff) delete process.env.PUSH_ENABLED;
      const { service, thread } = portSetup(options);
      const logs = captureEveryLog();
      try {
        await expect(
          service.notifyStaffReply({ thread, messageId: 'm', now: NOW }),
        ).resolves.toBe(result);
        expect(logs.calls).toEqual([
          {
            via: 'Logger.prototype.log',
            args: [`support.wake_push result=${result}`],
          },
        ]);
        expect(logs.writes).toEqual([]);
      } finally {
        logs.restore();
      }
    },
  );

  it('does not touch the port when push is switched off', async () => {
    delete process.env.PUSH_ENABLED;
    const { service, thread, port } = portSetup();
    await expect(
      service.notifyStaffReply({ thread, messageId: 'm', now: NOW }),
    ).resolves.toBe('skipped_disabled');
    expect(port.claimMemberPushSlot).not.toHaveBeenCalled();
  });

  describe.each<[Step, Step[]]>([
    ['preferences', ['preferences']],
    ['member', ['preferences', 'member']],
    ['claim', ['preferences', 'member', 'claim']],
    ['push', ['preferences', 'member', 'claim', 'push']],
  ])('when the %s step fails', (step, ran) => {
    it('answers error and never throws, runs no later step, and logs only the code', async () => {
      const { service, thread, order } = portSetup({ fails: step });
      const logs = captureEveryLog();
      try {
        await expect(
          service.notifyStaffReply({ thread, messageId: 'm', now: NOW }),
        ).resolves.toBe('error');
        expect(order).toEqual(ran);
        expect(logs.calls).toEqual([
          {
            via: 'Logger.prototype.warn',
            args: [`support.wake_push_error code=E_${step}`],
          },
          {
            via: 'Logger.prototype.log',
            args: ['support.wake_push result=error'],
          },
        ]);
      } finally {
        logs.restore();
      }
    });
  });

  it('leaves the slot claimed when the push fails after it, and claims nothing again', async () => {
    const { service, thread, claims } = portSetup({ fails: 'push' });
    await service.notifyStaffReply({ thread, messageId: 'm', now: NOW });
    expect(claims).toHaveLength(1);
  });

  it('logs one line for a push that was sent, at no other level, and none of the ids', async () => {
    const { service, thread, member } = portSetup();
    const logs = captureEveryLog();
    try {
      await service.notifyStaffReply({
        thread,
        messageId: 'message-id-that-stays-out-of-the-log',
        now: NOW,
      });
      expect(logs.calls).toEqual([
        {
          via: 'Logger.prototype.log',
          args: ['support.wake_push result=sent'],
        },
      ]);
      const dump = logs.dump();
      expect(dump).not.toContain(thread._id.toHexString());
      expect(dump).not.toContain(String(member));
      expect(dump).not.toContain('message-id-that-stays-out-of-the-log');
    } finally {
      logs.restore();
    }
  });
});
