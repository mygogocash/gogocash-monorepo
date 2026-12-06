import { Logger } from '@nestjs/common';
import {
  isNotificationActivityEventKey,
  resolveNotificationActivityPath,
} from '@gogocash/contracts';
import { Types } from 'mongoose';

import { projectFields } from 'src/test-support/project-fields';

import {
  NOTIFICATION_EVENT_CATALOG,
  NOTIFICATION_EVENT_KEYS,
  type NotificationEventKey,
} from './notification-event.catalog';
import {
  asDeliveryPort,
  asPreferencePort,
  fakeDeliveryPort,
  fakePreferencePort,
} from './notification-ports.fake';
import { NotificationService } from './notification.service';
import type {
  PushDispatchSummary,
  PushDispatcherService,
} from './push-dispatcher.service';
import { MongoNotificationMemberReadAdapter } from './notification-member-read.mongo.adapter';

/**
 * The push branch of `NotificationService.dispatch`.
 *
 * Kept out of `notification.service.spec.ts` on purpose: that suite renders real
 * email templates, and these cases need to patch the event catalog to reach a
 * channel that is dormant by design.
 */

const EVENT = 'withdrawal.paid' as const;
const USER_ID = new Types.ObjectId().toHexString();

const SUMMARY: PushDispatchSummary = {
  status: 'sent',
  attempted: 1,
  sent: 1,
  retried: 0,
  pruned: 0,
  failed: 0,
};

/**
 * Push claim payloads only. Every dispatch also writes an `in_app` row before
 * the outbound channels run, so "did push claim?" has to ask about push.
 */
function pushClaims(claim: jest.Mock): Record<string, unknown>[] {
  return claim.mock.calls
    .map((call) => call[0] as Record<string, unknown>)
    .filter((payload) => payload?.channel === 'push');
}

function buildHarness(
  args: {
    preference?: { push_enabled?: boolean } | null;
    user?: { market?: string } | null;
    summary?: PushDispatchSummary;
    claimFails?: boolean;
    omitDispatcher?: boolean;
  } = {},
) {
  const user = args.user === undefined ? { market: 'TH' } : args.user;
  // Answers with only the fields the projection asks for, as Mongo does, so
  // a field dropped from it reaches push as `undefined` (#5862 R2-M1).
  const userModel = {
    findById: jest.fn().mockReturnValue({
      select: jest.fn((fields: unknown) => ({
        lean: jest.fn().mockResolvedValue(projectFields(user, fields)),
      })),
    }),
  };
  const deliveries = fakeDeliveryPort();
  // Scoped to push on purpose. `claimFails` models a push occurrence that
  // was already claimed; the in-app row is written through another method, so
  // this cannot reject it (the two use different keys).
  deliveries.claimOccurrence.mockImplementation(
    async (claim: { channel?: string }) =>
      args.claimFails && claim?.channel === 'push' ? 'duplicate' : 'claimed',
  );
  const preferences = fakePreferencePort(
    (args.preference === undefined
      ? { push_enabled: true }
      : args.preference) as never,
  );

  const dispatchToUser = jest.fn().mockResolvedValue(args.summary ?? SUMMARY);
  const dispatcher = {
    dispatchToUser,
    deliverToTargets: jest.fn(),
  } as unknown as PushDispatcherService;

  // Only the collaborators the push branch touches are real fakes; the email
  // branch is stubbed out wholesale so a template render cannot colour these
  // assertions.
  const service = new NotificationService(
    new MongoNotificationMemberReadAdapter(userModel as never),
    asPreferencePort(preferences),
    asDeliveryPort(deliveries),
    {} as never,
    {} as never,
    args.omitDispatcher ? undefined : dispatcher,
  );
  (
    service as unknown as { dispatchEmail: () => Promise<unknown> }
  ).dispatchEmail = jest.fn().mockResolvedValue({ status: 'sent' });

  return {
    service,
    userModel,
    deliveries,
    preferences,
    dispatchToUser,
  };
}

const input = {
  event: EVENT,
  userId: USER_ID,
  occurrenceId: 'wd_1',
  vars: { amount: '100' },
};

describe('NotificationService push channel', () => {
  const original = NOTIFICATION_EVENT_CATALOG[EVENT];

  function withPushChannel(extra: Record<string, unknown> = {}): void {
    (NOTIFICATION_EVENT_CATALOG as unknown as Record<string, unknown>)[EVENT] =
      {
        ...original,
        channels: [...original.channels, 'push'],
        ...extra,
      };
  }

  beforeEach(() => {
    process.env.PUSH_ENABLED = '1';
    process.env.PUSH_INTERNAL_USER_IDS = USER_ID;
  });

  afterEach(() => {
    (NOTIFICATION_EVENT_CATALOG as unknown as Record<string, unknown>)[EVENT] =
      original;
    delete process.env.PUSH_ENABLED;
    delete process.env.PUSH_INTERNAL_USER_IDS;
    delete process.env.PUSH_ENABLED_MARKETS;
    delete process.env.NOTIFICATION_CAMPAIGNS_ENABLED;
  });

  it('stays dark end to end when rollout allowlists are omitted, even if push and campaigns are enabled', async () => {
    withPushChannel();
    delete process.env.PUSH_INTERNAL_USER_IDS;
    delete process.env.PUSH_ENABLED_MARKETS;
    process.env.NOTIFICATION_CAMPAIGNS_ENABLED = '1';
    const h = buildHarness();

    const result = await h.service.dispatch(input);

    expect(pushClaims(h.deliveries.claimOccurrence)).toHaveLength(0);
    expect(h.dispatchToUser).not.toHaveBeenCalled();
    expect(result.status).toBe('sent');
  });

  it('given an explicit internal-account allowlist > then it claims and dispatches', async () => {
    withPushChannel();
    const h = buildHarness();

    await h.service.dispatch(input);

    // A push-scoped claim key, distinct from the email claim for the same
    // occurrence, so the two channels cannot fence each other out.
    expect(pushClaims(h.deliveries.claimOccurrence)).toEqual([
      expect.objectContaining({
        channel: 'push',
        idempotencyKey: 'withdrawal.paid:push:wd_1',
      }),
    ]);
    expect(h.dispatchToUser).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: USER_ID,
        dedupeKey: 'withdrawal.paid:push:wd_1',
      }),
    );
  });

  it('given an explicit market allowlist > then a member in that market dispatches', async () => {
    withPushChannel();
    delete process.env.PUSH_INTERNAL_USER_IDS;
    process.env.PUSH_ENABLED_MARKETS = 'TH';
    const h = buildHarness({ user: { market: 'TH' } });

    await h.service.dispatch(input);

    expect(pushClaims(h.deliveries.claimOccurrence)).toHaveLength(1);
    expect(h.dispatchToUser).toHaveBeenCalledTimes(1);
  });

  it('given a malformed market allowlist > then it refuses before claiming', async () => {
    withPushChannel();
    delete process.env.PUSH_INTERNAL_USER_IDS;
    process.env.PUSH_ENABLED_MARKETS = 'TH,unknown';
    const h = buildHarness({ user: { market: 'TH' } });

    await h.service.dispatch(input);

    expect(pushClaims(h.deliveries.claimOccurrence)).toHaveLength(0);
    expect(h.dispatchToUser).not.toHaveBeenCalled();
  });

  it('given the user row is missing > then it refuses before claiming', async () => {
    withPushChannel();
    const h = buildHarness({ user: null });

    await h.service.dispatch(input);

    expect(pushClaims(h.deliveries.claimOccurrence)).toHaveLength(0);
    expect(h.dispatchToUser).not.toHaveBeenCalled();
  });

  it('renders push copy through the shared catalog, per device locale', async () => {
    withPushChannel();
    const h = buildHarness();

    await h.service.dispatch(input);

    const render = h.dispatchToUser.mock.calls[0][0].payload;
    const th = render('th');
    const en = render('en');

    expect(th).toEqual({
      title: expect.any(String),
      body: expect.any(String),
      path: '/wallet',
    });
    // Proof the locale reaches the renderer rather than being ignored.
    expect(th.title).not.toBe(en.title);
    // Push copy is the short form; the email sign-off must not leak into it.
    expect(`${th.title}${th.body}`).not.toMatch(/GoGoCash Team/i);
  });

  describe('tap path', () => {
    const originals = new Map<NotificationEventKey, unknown>();

    function withPushOn(key: NotificationEventKey): void {
      const catalog = NOTIFICATION_EVENT_CATALOG as unknown as Record<
        string,
        { channels: readonly string[] }
      >;
      originals.set(key, catalog[key]);
      const entry = catalog[key];
      catalog[key] = {
        ...entry,
        channels: entry.channels.includes('push')
          ? entry.channels
          : [...entry.channels, 'push'],
      };
    }

    afterEach(() => {
      const catalog = NOTIFICATION_EVENT_CATALOG as unknown as Record<
        string,
        unknown
      >;
      for (const [key, entry] of originals) catalog[key] = entry;
      originals.clear();
    });

    // Every key, not only the ones that list push today: when an event gains
    // the push channel later, its tap must already land where its Activity row
    // does, without anyone remembering to add a path.
    it.each(
      // The keys the Activity contract knows. The welcome (#5726 slice 5.6) has
      // no Activity row, so no page to open; the test after these pins that no
      // push is sent for it.
      NOTIFICATION_EVENT_KEYS.filter(isNotificationActivityEventKey).map(
        (key) => [key],
      ),
    )(
      'given %s > then the push opens the same page as its Activity row',
      async (key) => {
        withPushOn(key);
        const h = buildHarness();

        await h.service.dispatch({ ...input, event: key });

        const render = h.dispatchToUser.mock.calls[0][0].payload;
        for (const locale of ['en', 'th', 'vi'] as const) {
          const payload = render(locale);
          expect(payload.path).toBe(resolveNotificationActivityPath(key));
          // The app navigates `data.path` with router.push, which needs exactly
          // one leading slash: never protocol-relative, never a URL.
          expect(payload.path).toMatch(/^\/(?!\/)/);
        }
      },
    );

    it('given a security event > then the tap opens Account Settings, not the wallet', async () => {
      withPushOn('security.new_sign_in');
      const h = buildHarness();

      await h.service.dispatch({ ...input, event: 'security.new_sign_in' });

      const render = h.dispatchToUser.mock.calls[0][0].payload;
      expect(render('en').path).toBe('/language');
    });

    it('given the welcome with push forced on > then nothing is pushed or claimed, because it has no page to open (#5726 slice 5.6)', async () => {
      withPushOn('account.welcome');
      const h = buildHarness();

      await h.service.dispatch({ ...input, event: 'account.welcome' });

      expect(h.dispatchToUser).not.toHaveBeenCalled();
      expect(pushClaims(h.deliveries.claimOccurrence)).toHaveLength(0);
    });
  });

  it('given the kill switch is off > then it never claims the occurrence', async () => {
    withPushChannel();
    delete process.env.PUSH_ENABLED;
    const h = buildHarness();

    await h.service.dispatch(input);

    // Claiming while disabled would burn the idempotency key and permanently
    // suppress the push that a later PUSH_ENABLED=1 should have sent.
    expect(pushClaims(h.deliveries.claimOccurrence)).toHaveLength(0);
    expect(h.dispatchToUser).not.toHaveBeenCalled();
  });

  it.each([
    ['no preference row', null],
    ['an explicit opt-out', { push_enabled: false }],
    ['a row with the field absent', {}],
  ])('given %s > then it sends nothing', async (_label, preference) => {
    withPushChannel();
    const h = buildHarness({ preference });

    await h.service.dispatch(input);

    // Absence of consent is not consent. push_enabled defaults false.
    expect(h.dispatchToUser).not.toHaveBeenCalled();
  });

  it('given no occurrence id > then it refuses, because a replay could push twice', async () => {
    withPushChannel();
    const h = buildHarness();

    await h.service.dispatch({ ...input, occurrenceId: '  ' });

    expect(h.dispatchToUser).not.toHaveBeenCalled();
  });

  it('given the occurrence is already claimed > then it does not push again', async () => {
    withPushChannel();
    const h = buildHarness({ claimFails: true });

    await h.service.dispatch(input);

    expect(h.dispatchToUser).not.toHaveBeenCalled();
  });

  it('records the ledger row as sent only when a device accepted', async () => {
    withPushChannel();
    const h = buildHarness({
      summary: { ...SUMMARY, status: 'failed', sent: 0, retried: 1 },
    });

    await h.service.dispatch(input);

    const settlement = h.deliveries.settleAfterSend.mock.calls[0][1] as {
      status: string;
    };
    expect(settlement.status).not.toBe('sent');
  });

  it('never releases the push claim on failure', async () => {
    withPushChannel();
    const h = buildHarness({
      summary: { ...SUMMARY, status: 'failed', sent: 0, failed: 1 },
    });

    await h.service.dispatch(input);

    // Same rule as email: a duplicate money notification is worse than a
    // missing one, so nothing deletes the claim. Replay is the outbox's job.
    expect(h.deliveries.settleAfterSend).toHaveBeenCalledTimes(1);
  });

  it('given push throws > then the email result is untouched', async () => {
    withPushChannel();
    const h = buildHarness();
    h.dispatchToUser.mockRejectedValue(new Error('push exploded'));

    // The whole point of the wiring: push is additive and cannot downgrade an
    // email that already went out.
    await expect(h.service.dispatch(input)).resolves.toEqual({
      status: 'sent',
    });
  });

  it('given an opted-in member > then consent is read once, for that member', async () => {
    withPushChannel();
    const h = buildHarness();

    await h.service.dispatch(input);

    expect(h.preferences.findByUser).toHaveBeenCalledTimes(1);
    const asked = h.preferences.findByUser.mock.calls[0][0];
    expect(asked).toBeInstanceOf(Types.ObjectId);
    expect(String(asked)).toBe(USER_ID);
  });

  it('given the store fails on the push claim with an error that is not a duplicate > then nothing is pushed and the email result is untouched', async () => {
    withPushChannel();
    const h = buildHarness();
    h.deliveries.claimOccurrence.mockImplementation(
      async (claim: { channel?: string }) => {
        if (claim?.channel === 'push') throw new Error('down');
        return 'claimed';
      },
    );

    await expect(h.service.dispatch(input)).resolves.toEqual({
      status: 'sent',
    });
    expect(h.dispatchToUser).not.toHaveBeenCalled();
    expect(h.deliveries.settleAfterSend).not.toHaveBeenCalled();
  });

  it('given no dispatcher is provided > then dispatch still succeeds', async () => {
    withPushChannel();
    const h = buildHarness({ omitDispatcher: true });

    // The dependency is @Optional() so existing email-only wiring keeps working.
    await expect(h.service.dispatch(input)).resolves.toEqual({
      status: 'sent',
    });
  });
});

/** #5862 review round 1, follow-up A: the push channel for an erased member. */
describe('NotificationService push channel > an erased member (#5862 follow-up A)', () => {
  const original = NOTIFICATION_EVENT_CATALOG[EVENT];

  beforeEach(() => {
    (NOTIFICATION_EVENT_CATALOG as unknown as Record<string, unknown>)[EVENT] =
      { ...original, channels: [...original.channels, 'push'] };
    process.env.PUSH_ENABLED = '1';
    process.env.PUSH_INTERNAL_USER_IDS = USER_ID;
  });

  afterEach(() => {
    (NOTIFICATION_EVENT_CATALOG as unknown as Record<string, unknown>)[EVENT] =
      original;
    delete process.env.PUSH_ENABLED;
    delete process.env.PUSH_INTERNAL_USER_IDS;
  });

  it('given an erased account > then no push claim, no push and no in-app row', async () => {
    const h = buildHarness({
      user: {
        market: 'TH',
        anonymized_at: new Date('2026-08-11T00:00:00Z'),
      } as {
        market?: string;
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

    expect(h.dispatchToUser).not.toHaveBeenCalled();
    expect(h.deliveries.claimOccurrence).not.toHaveBeenCalled();
    expect(h.deliveries.recordActivity).not.toHaveBeenCalled();
    expect(h.preferences.findByUser).not.toHaveBeenCalled();
  });

  it('given the first member read fails and push then reads an erased account > then no push claim and no push', async () => {
    const h = buildHarness({
      user: {
        market: 'TH',
        anonymized_at: new Date('2026-08-11T00:00:00Z'),
      } as {
        market?: string;
      },
    });
    h.userModel.findById.mockImplementationOnce(() => {
      throw new Error('mongo blip');
    });
    const errors = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);

    try {
      await h.service.dispatch(input);
    } finally {
      errors.mockRestore();
    }

    expect(pushClaims(h.deliveries.claimOccurrence)).toHaveLength(0);
    expect(h.dispatchToUser).not.toHaveBeenCalled();
  });

  it('given a live member > then the email and push channels share one read of the member', async () => {
    const h = buildHarness();
    // The real email channel: the member has no address, so it skips with no
    // provider call, after reading the member as it always has.
    delete (h.service as unknown as { dispatchEmail?: unknown }).dispatchEmail;

    const result = await h.service.dispatch(input);

    expect(result.status).toBe('skipped_no_verified_email');
    expect(h.dispatchToUser).toHaveBeenCalledTimes(1);
    expect(h.userModel.findById).toHaveBeenCalledTimes(1);
  });
});
