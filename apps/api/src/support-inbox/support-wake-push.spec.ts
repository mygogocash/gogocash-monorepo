import { Logger } from '@nestjs/common';
import { Types } from 'mongoose';

import {
  SUPPORT_WAKE_PUSH_COALESCE_MS,
  SUPPORT_WAKE_PUSH_PATH,
  SupportWakePushService,
  supportWakePushPayload,
} from './support-wake-push';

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
    threads as never,
    users as never,
    preferences as never,
    dispatcher as never,
  );
  const thread = {
    _id: threadRow._id as Types.ObjectId,
    channel: 'in_app',
    channel_user_id: String(member),
    gogocash_user_id: member,
  };
  return { service, thread, threadRow, dispatcher, preferences, member };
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
});
