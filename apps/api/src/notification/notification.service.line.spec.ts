import { Logger } from '@nestjs/common';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

import { Types } from 'mongoose';

import { projectFields } from 'src/test-support/project-fields';

import { renderNotificationCopy } from './notification-copy.catalog';
import {
  NOTIFICATION_EVENT_CATALOG,
  NOTIFICATION_EVENT_KEYS,
} from './notification-event.catalog';
import {
  asDeliveryPort,
  asPreferencePort,
  fakeDeliveryPort,
  fakePreferencePort,
} from './notification-ports.fake';
import { NotificationService } from './notification.service';
import type { LineNotifyTransport } from './line-notify.transport';
import { MongoNotificationMemberReadAdapter } from './notification-member-read.mongo.adapter';

/**
 * The LINE branch of `NotificationService.dispatch`.
 *
 * Separate from the email and push suites so these cases can stub both of
 * those branches wholesale: what is under test is only whether, and what, the
 * member is sent over LINE.
 */

const USER_ID = new Types.ObjectId().toHexString();
const LINE_ID = 'U4af4980629f0e1f1c8b2a1d1e5c3b7a9';

function lineClaims(claim: jest.Mock): Record<string, unknown>[] {
  return claim.mock.calls
    .map((call) => call[0] as Record<string, unknown>)
    .filter((payload) => payload?.channel === 'line');
}

function buildHarness(
  args: {
    preference?: Record<string, unknown> | null;
    user?: Record<string, unknown> | null;
    sendResult?: boolean | Error;
    claimFails?: boolean;
    omitTransport?: boolean;
  } = {},
) {
  const user =
    args.user === undefined ? { id_line: LINE_ID, locale: 'th' } : args.user;
  // Answers with only the fields the projection asks for, as Mongo does, so
  // a field dropped from it reaches LINE as `undefined` (#5862 R2-M1).
  const userModel = {
    findById: jest.fn().mockReturnValue({
      select: jest.fn((fields: unknown) => ({
        lean: jest.fn().mockResolvedValue(projectFields(user, fields)),
      })),
    }),
  };
  const preferences = fakePreferencePort(
    (args.preference === undefined
      ? { line_enabled: true }
      : args.preference) as never,
  );
  const deliveries = fakeDeliveryPort();
  deliveries.claimOccurrence.mockImplementation(
    async (claim: { channel?: string }) =>
      args.claimFails && claim?.channel === 'line' ? 'duplicate' : 'claimed',
  );
  const pushText = jest.fn(async () => {
    if (args.sendResult instanceof Error) throw args.sendResult;
    return args.sendResult ?? true;
  });
  const transport = { pushText } as unknown as LineNotifyTransport;

  const service = new NotificationService(
    new MongoNotificationMemberReadAdapter(userModel as never),
    asPreferencePort(preferences),
    asDeliveryPort(deliveries),
    {} as never,
    {} as never,
    undefined,
    args.omitTransport ? undefined : transport,
  );
  // Email and push are stubbed out: their own suites own them.
  const internals = service as unknown as {
    dispatchEmail: () => Promise<unknown>;
    dispatchPush: () => Promise<void>;
  };
  internals.dispatchEmail = jest.fn().mockResolvedValue({ status: 'sent' });
  internals.dispatchPush = jest.fn().mockResolvedValue(undefined);

  return { service, deliveries, preferences, userModel, pushText };
}

const input = {
  event: 'withdrawal.approved' as const,
  userId: USER_ID,
  occurrenceId: 'wd_1',
  vars: { amount: '250.00', currency: 'THB', reference: 'wd_1' },
};

describe('NotificationService LINE channel', () => {
  beforeEach(() => {
    process.env.LINE_NOTIFY_ENABLED = '1';
    process.env.LINE_MESSAGING_CHANNEL_TOKEN = 'synthetic-channel-token';
  });

  afterEach(() => {
    delete process.env.LINE_NOTIFY_ENABLED;
    delete process.env.LINE_MESSAGING_CHANNEL_TOKEN;
  });

  describe('flag off (today)', () => {
    it.each([
      ['unset', undefined],
      ['"0"', '0'],
      ['"true"', 'true'],
    ])(
      'given LINE_NOTIFY_ENABLED %s > then nothing is claimed or sent over LINE',
      async (_label, value) => {
        if (value === undefined) delete process.env.LINE_NOTIFY_ENABLED;
        else process.env.LINE_NOTIFY_ENABLED = value;
        const h = buildHarness();

        const result = await h.service.dispatch(input);

        expect(lineClaims(h.deliveries.claimOccurrence)).toHaveLength(0);
        expect(h.pushText).not.toHaveBeenCalled();
        // The email result is exactly what it was before LINE existed.
        expect(result).toEqual({ status: 'sent' });
      },
    );
  });

  it('given an opted-in member with a linked LINE account > then the event goes to them once, as plain text in their language', async () => {
    const h = buildHarness();

    await h.service.dispatch(input);

    expect(lineClaims(h.deliveries.claimOccurrence)).toEqual([
      expect.objectContaining({
        channel: 'line',
        eventKey: 'withdrawal.approved',
        idempotencyKey: 'withdrawal.approved:line:wd_1',
      }),
    ]);
    const rendered = renderNotificationCopy(
      'withdrawal.approved',
      input.vars,
      'th',
    );
    expect(h.pushText).toHaveBeenCalledTimes(1);
    expect(h.pushText).toHaveBeenCalledWith(
      LINE_ID,
      `${rendered.subject}\n\n${rendered.lines.join('\n')}`,
    );
    const [, text] = h.pushText.mock.calls[0] as unknown as [string, string];
    expect(text).toContain('250.00 THB');
    // The email footer talks about EMAIL notifications; it has no place here.
    expect(text).not.toContain('อีเมล');
    expect(h.deliveries.settleAfterSend).toHaveBeenCalledWith(
      'withdrawal.approved:line:wd_1',
      { status: 'sent', sentAt: expect.any(Date) },
    );
  });

  it('given a member with no linked LINE account > then nothing is sent', async () => {
    const h = buildHarness({ user: { locale: 'th' } });

    await h.service.dispatch(input);

    expect(lineClaims(h.deliveries.claimOccurrence)).toHaveLength(0);
    expect(h.pushText).not.toHaveBeenCalled();
  });

  it.each([
    ['no preference row', null],
    ['an explicit opt-out', { line_enabled: false }],
    ['a row with the field absent', { email_enabled: true }],
  ])('given %s > then nothing is sent', async (_label, preference) => {
    const h = buildHarness({ preference });

    await h.service.dispatch(input);

    expect(h.pushText).not.toHaveBeenCalled();
  });

  it('given a security event that always emails > then LINE still needs the member opt-in', async () => {
    // `alwaysSend` guarantees the EMAIL. LINE is an extra channel the member
    // chose, so it is never sent without that choice.
    const h = buildHarness({ preference: { line_enabled: false } });

    await h.service.dispatch({
      event: 'security.new_sign_in',
      userId: USER_ID,
      occurrenceId: 'login_1',
    });

    expect(h.pushText).not.toHaveBeenCalled();
  });

  it('given no Messaging API token > then nothing is claimed', async () => {
    delete process.env.LINE_MESSAGING_CHANNEL_TOKEN;
    const h = buildHarness();

    await h.service.dispatch(input);

    expect(lineClaims(h.deliveries.claimOccurrence)).toHaveLength(0);
    expect(h.pushText).not.toHaveBeenCalled();
  });

  it('given the occurrence was already claimed > then it does not send again', async () => {
    const h = buildHarness({ claimFails: true });

    await h.service.dispatch(input);

    expect(h.pushText).not.toHaveBeenCalled();
  });

  it('given no occurrence id > then it refuses, because a replay could send twice', async () => {
    const h = buildHarness();

    await h.service.dispatch({ ...input, occurrenceId: '  ' });

    expect(h.pushText).not.toHaveBeenCalled();
  });

  it('given LINE refuses the push > then the claim is kept as failed and the email result is untouched', async () => {
    const h = buildHarness({ sendResult: false });

    await expect(h.service.dispatch(input)).resolves.toEqual({
      status: 'sent',
    });
    expect(h.deliveries.settleAfterSend).toHaveBeenCalledWith(
      'withdrawal.approved:line:wd_1',
      { status: 'failed' },
    );
  });

  it('given the transport throws > then dispatch still resolves', async () => {
    const h = buildHarness({ sendResult: new Error('LINE exploded') });

    await expect(h.service.dispatch(input)).resolves.toEqual({
      status: 'sent',
    });
  });

  it('given an opted-in member > then consent is read once, for that member', async () => {
    const h = buildHarness();

    await h.service.dispatch(input);

    expect(h.preferences.findByUser).toHaveBeenCalledTimes(1);
    const asked = h.preferences.findByUser.mock.calls[0][0];
    expect(asked).toBeInstanceOf(Types.ObjectId);
    expect(String(asked)).toBe(USER_ID);
  });

  it('given the store fails on the LINE claim with an error that is not a duplicate > then nothing is sent and the email result is untouched', async () => {
    const h = buildHarness();
    h.deliveries.claimOccurrence.mockImplementation(
      async (claim: { channel?: string }) => {
        if (claim?.channel === 'line') throw new Error('down');
        return 'claimed';
      },
    );

    await expect(h.service.dispatch(input)).resolves.toEqual({
      status: 'sent',
    });
    expect(h.pushText).not.toHaveBeenCalled();
    expect(h.deliveries.settleAfterSend).not.toHaveBeenCalled();
  });

  it('given no transport is wired > then dispatch still succeeds', async () => {
    const h = buildHarness({ omitTransport: true });

    await expect(h.service.dispatch(input)).resolves.toEqual({
      status: 'sent',
    });
  });

  describe('transactional only', () => {
    it('given every event that lists LINE > then each is a transactional catalog event', () => {
      for (const key of NOTIFICATION_EVENT_KEYS) {
        const definition = NOTIFICATION_EVENT_CATALOG[key];
        if (!definition.channels.includes('line')) continue;
        expect(['money', 'rewards', 'security']).toContain(definition.category);
      }
    });

    it('given an event that is not in the catalog > then nothing is sent', async () => {
      const h = buildHarness();

      await h.service.dispatch({
        ...input,
        event: 'campaign.promotional' as never,
      });

      expect(h.pushText).not.toHaveBeenCalled();
    });

    it('given the source tree > then only the transactional dispatcher can reach the LINE transport', () => {
      // Policy (knowledge/compliance/phase-1-channels.md): no LINE promo,
      // broadcast or multicast. Campaigns fan out through their own drain, so
      // the structural guarantee is that nothing outside NotificationService
      // (and the module that provides it) imports the transport at all.
      const srcRoot = path.resolve(__dirname, '..');
      const importers: string[] = [];
      const walk = (dir: string) => {
        for (const name of readdirSync(dir)) {
          const full = path.join(dir, name);
          if (statSync(full).isDirectory()) {
            walk(full);
          } else if (name.endsWith('.ts') && !name.endsWith('.spec.ts')) {
            if (/line-notify\.transport['"]/.test(readFileSync(full, 'utf8'))) {
              importers.push(path.relative(srcRoot, full));
            }
          }
        }
      };
      walk(srcRoot);

      expect(importers.sort()).toEqual(
        [
          'notification/notification.module.ts',
          'notification/notification.service.ts',
        ].sort(),
      );
    });
  });
});

/** #5862 review round 1, follow-up A: the LINE channel for an erased member. */
describe('NotificationService LINE channel > an erased member (#5862 follow-up A)', () => {
  beforeEach(() => {
    process.env.LINE_NOTIFY_ENABLED = '1';
    process.env.LINE_MESSAGING_CHANNEL_TOKEN = 'synthetic-channel-token';
  });

  afterEach(() => {
    delete process.env.LINE_NOTIFY_ENABLED;
    delete process.env.LINE_MESSAGING_CHANNEL_TOKEN;
  });

  it('given an erased account that still has a LINE id > then no LINE claim and no LINE push', async () => {
    const h = buildHarness({
      user: {
        id_line: LINE_ID,
        locale: 'th',
        anonymized_at: new Date('2026-08-11T00:00:00Z'),
      },
    });
    const logs = jest
      .spyOn(Logger.prototype, 'log')
      .mockImplementation(() => undefined);

    try {
      await h.service.dispatch(input);
    } finally {
      logs.mockRestore();
    }

    expect(lineClaims(h.deliveries.claimOccurrence)).toHaveLength(0);
    expect(h.pushText).not.toHaveBeenCalled();
  });

  it('given a live member > then LINE sends as before', async () => {
    const h = buildHarness({
      user: { id_line: LINE_ID, locale: 'th', anonymized_at: null },
    });

    await h.service.dispatch(input);

    expect(h.pushText).toHaveBeenCalledTimes(1);
  });
});
