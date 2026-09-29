import {
  referralHalfState,
  summariseQuestReferralEarnings,
  type ReferralEarningsRow,
} from './quest-referral-earnings';

const row = (
  inviter: string,
  friend: string,
  stage: 'joined' | 'purchased',
  fields: Partial<ReferralEarningsRow> = {},
): ReferralEarningsRow => ({
  beneficiary_user_id: inviter,
  referee_user_id: friend,
  progress_scope_key: `referrer:${inviter}:referee:${friend}:stage:${stage}`,
  active_award: true,
  award_epoch: 0,
  cap_reason: null,
  active_awarded_points: 50,
  ...fields,
});

describe('reading who earned what from a referral quest (#2586)', () => {
  it.each([
    ['held points', { active_award: true }, 'paid'],
    ['a reversal', { active_award: false, award_epoch: 1 }, 'reversed'],
    [
      'the cap',
      { active_award: false, cap_reason: 'max_referrals_per_user' },
      'refused_cap',
    ],
    [
      'a quest with no cap',
      { active_award: false, cap_reason: 'max_referrals_per_user_missing' },
      'refused_no_cap',
    ],
    ['nothing awarded yet', { active_award: false }, 'pending'],
  ])('given %s > reads %s', (_label, fields, expected) => {
    expect(referralHalfState(row('i', 'f', 'joined', fields))).toBe(expected);
  });

  it('puts both halves of one friend on one line', () => {
    const [inviter] = summariseQuestReferralEarnings(
      [row('i1', 'f1', 'joined'), row('i1', 'f1', 'purchased')],
      new Map([
        ['i1', 'Inviter'],
        ['f1', 'Friend'],
      ]),
    );

    expect(inviter).toEqual({
      inviter_id: 'i1',
      inviter_name: 'Inviter',
      friends_counted: 1,
      points_active: 100,
      friends: [
        {
          friend_id: 'f1',
          friend_name: 'Friend',
          joined: { state: 'paid', points: 50 },
          purchased: { state: 'paid', points: 50 },
        },
      ],
    });
  });

  it('counts a reversed friend toward the cap but not toward points', () => {
    const [inviter] = summariseQuestReferralEarnings(
      [
        row('i1', 'f1', 'purchased', {
          active_award: false,
          award_epoch: 1,
          active_awarded_points: 0,
        }),
      ],
      new Map(),
    );

    expect(inviter).toMatchObject({
      friends_counted: 1,
      points_active: 0,
      friends: [
        {
          joined: { state: 'none', points: 0 },
          purchased: { state: 'reversed', points: 0 },
        },
      ],
    });
  });

  it('does not count a friend the cap refused', () => {
    const [inviter] = summariseQuestReferralEarnings(
      [
        row('i1', 'f1', 'joined'),
        row('i1', 'f2', 'joined', {
          active_award: false,
          cap_reason: 'max_referrals_per_user',
          active_awarded_points: 0,
        }),
      ],
      new Map(),
    );

    expect(inviter.friends_counted).toBe(1);
    expect(inviter.points_active).toBe(50);
  });

  it('sums whole points exactly and ignores corrupt values', () => {
    const [inviter] = summariseQuestReferralEarnings(
      [
        row('i1', 'f1', 'joined', { active_awarded_points: 60 }),
        row('i1', 'f2', 'joined', { active_awarded_points: 0.5 }),
        row('i1', 'f3', 'joined', { active_awarded_points: -5 }),
        row('i1', 'f4', 'joined', { active_awarded_points: 'x' }),
      ],
      new Map(),
    );

    expect(inviter.points_active).toBe(60);
  });

  it('orders inviters by points held, then friends counted', () => {
    const summary = summariseQuestReferralEarnings(
      [
        row('low', 'a', 'joined'),
        row('high', 'b', 'joined'),
        row('high', 'c', 'joined'),
      ],
      new Map(),
    );

    expect(summary.map((entry) => entry.inviter_id)).toEqual(['high', 'low']);
  });

  it('skips a row with no inviter or friend rather than inventing one', () => {
    expect(
      summariseQuestReferralEarnings(
        [row('', 'f1', 'joined'), row('i1', '', 'joined')],
        new Map(),
      ),
    ).toEqual([]);
  });

  it('reads a row from before the split as the joined half', () => {
    const [inviter] = summariseQuestReferralEarnings(
      [
        {
          ...row('i1', 'f1', 'joined'),
          progress_scope_key: 'referrer:i1:referee:f1',
        },
      ],
      new Map(),
    );

    expect(inviter.friends[0].joined.state).toBe('paid');
  });
});
