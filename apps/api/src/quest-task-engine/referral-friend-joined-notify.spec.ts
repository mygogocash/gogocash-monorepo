jest.mock('src/auth/firebase-admin.provider', () => ({
  getAdminAuth: jest.fn(),
}));

import { MODULE_METADATA } from '@nestjs/common/constants';

import { buildReferralFriendJoinedNotifyHook } from 'src/notification/reward-notify.hooks';

import { REFERRAL_FRIEND_JOINED_NOTIFY } from './account-registration.service';
import { MongoQuestReferralProgrammeAdapter } from './quest-referral-programme.mongo.adapter';
import { QuestTaskEngineModule } from './quest-task-engine.module';

const KEY = 'referral:base:v1:referrer:referrer-1:referee:referee-9';

function harness(paused: boolean | Error = false) {
  const dispatch = jest.fn().mockResolvedValue({ status: 'sent' });
  const bonusPaused = jest.fn(async () => {
    if (paused instanceof Error) throw paused;
    return paused;
  });
  const hook = buildReferralFriendJoinedNotifyHook(
    { dispatch },
    { bonusPaused },
  );
  return { dispatch, bonusPaused, hook };
}

/**
 * The referrer's first signal. Before this, the only referral message in the
 * system fired when the friend SPENT — so inviting someone produced silence for
 * days and read as a broken feature.
 */
describe('referral friend-joined notification', () => {
  it('dispatches to the REFERRER, keyed on the base referral ledger key', async () => {
    const { dispatch, hook } = harness();

    await hook({
      userId: 'referrer-1',
      idempotencyKey: KEY,
      friendBonusEligible: true,
    });

    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'referrer-1',
        event: 'referral.friend_joined',
        // Same grain as the money ledger, so a retried registration cannot
        // mail the same member twice.
        occurrenceId: KEY,
      }),
    );
  });

  it('carries no personal detail about the friend', async () => {
    const { dispatch, hook } = harness();

    await hook({
      userId: 'referrer-1',
      idempotencyKey: 'k',
      friendBonusEligible: true,
    });

    // The referee's name, email and phone are none of the referrer's business,
    // and an email is a copyable, forwardable artifact. The only var is the
    // copy selector.
    expect(Object.keys(dispatch.mock.calls[0][0].vars)).toEqual([
      'inviterReward',
    ]);
  });

  /**
   * #3101 — the copy follows the FRIEND's own sign-up stamp, the value every
   * payout for this friend is decided from, never the live switch.
   */
  describe('promising a cash share (#3101)', () => {
    it('given the friend is stamped eligible and payouts run > then it promises the cash share', async () => {
      const { dispatch, hook } = harness(false);

      await hook({
        userId: 'referrer-1',
        idempotencyKey: KEY,
        friendBonusEligible: true,
      });

      expect(dispatch.mock.calls[0][0].vars).toEqual({ inviterReward: 'cash' });
    });

    it.each([
      ['stamped ineligible', false],
      ['not stamped', null],
    ] as const)(
      'given the friend is %s > then it promises nothing and does not read the hold',
      async (_label, stamp) => {
        const { dispatch, bonusPaused, hook } = harness(false);

        await hook({
          userId: 'referrer-1',
          idempotencyKey: KEY,
          friendBonusEligible: stamp,
        });

        expect(dispatch).toHaveBeenCalledTimes(1);
        expect(dispatch.mock.calls[0][0].vars).toEqual({});
        expect(bonusPaused).not.toHaveBeenCalled();
      },
    );

    it('given payouts are on hold > then it promises nothing', async () => {
      const { dispatch, hook } = harness(true);

      await hook({
        userId: 'referrer-1',
        idempotencyKey: KEY,
        friendBonusEligible: true,
      });

      expect(dispatch.mock.calls[0][0].vars).toEqual({});
    });

    it('given the hold cannot be read > then it still tells the inviter, without the promise', async () => {
      const { dispatch, hook } = harness(new Error('mongo down'));

      await hook({
        userId: 'referrer-1',
        idempotencyKey: KEY,
        friendBonusEligible: true,
      });

      expect(dispatch).toHaveBeenCalledTimes(1);
      expect(dispatch.mock.calls[0][0].vars).toEqual({});
    });

    it.each([[undefined], [null], ['false'], [0]])(
      'given the hold reads as %p > then it promises nothing',
      async (answer) => {
        const dispatch = jest.fn().mockResolvedValue({ status: 'sent' });
        const hook = buildReferralFriendJoinedNotifyHook(
          { dispatch },
          { bonusPaused: async () => answer as unknown as boolean },
        );

        await hook({
          userId: 'referrer-1',
          idempotencyKey: KEY,
          friendBonusEligible: true,
        });

        expect(dispatch.mock.calls[0][0].vars).toEqual({});
      },
    );
  });
});

type FriendJoinedFactory = {
  provide?: unknown;
  useFactory?: (
    ...deps: unknown[]
  ) => (input: {
    userId: string;
    idempotencyKey: string;
    friendBonusEligible: boolean | null;
  }) => Promise<unknown>;
  inject?: unknown[];
};

/*
 * The hook is composed in the module. Its hold reader is what decides whether
 * an eligible friend's message promises money, so the wiring is asserted
 * against the programme singleton it reads.
 */
describe('QuestTaskEngineModule friend-joined notification wiring (#3101)', () => {
  const provider = () =>
    (
      Reflect.getMetadata(
        MODULE_METADATA.PROVIDERS,
        QuestTaskEngineModule,
      ) as FriendJoinedFactory[]
    ).find((entry) => entry?.provide === REFERRAL_FRIEND_JOINED_NOTIFY);

  const programme = (stored: Record<string, unknown> | null) =>
    new MongoQuestReferralProgrammeAdapter({
      findOne: () => ({ lean: async () => stored }),
    } as never);

  it.each([
    [
      'a programme with payouts running',
      { referral_bonus_paused: false },
      { inviterReward: 'cash' },
    ],
    ['an empty programme collection', null, { inviterReward: 'cash' }],
    ['a programme on hold', { referral_bonus_paused: true }, {}],
  ] as const)(
    'given %s > then an eligible friend gets the matching copy',
    async (_label, stored, vars) => {
      const dispatch = jest.fn().mockResolvedValue({ status: 'sent' });
      const hook = provider()!.useFactory!({ dispatch }, programme(stored));

      await hook({
        userId: 'referrer-1',
        idempotencyKey: KEY,
        friendBonusEligible: true,
      });

      expect(dispatch.mock.calls[0][0].vars).toEqual(vars);
    },
  );
});
