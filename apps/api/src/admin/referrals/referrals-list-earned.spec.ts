import { HQ_ACCESS } from '../scope/admin-geo-scope';
import { ReferralsService } from './referrals.service';

/*
 * #3484 S2b: the Referrals list's "earned" counts only the bonuses that were paid.
 * A bonus still waiting for the partner is shown beside it as pending, and a
 * voided bonus is counted in neither figure.
 */

const FRIEND_A = '507f1f77bcf86cd799439021';

function chain(result: unknown) {
  const query = {
    exec: jest.fn().mockResolvedValue(result),
    lean: jest.fn(),
    limit: jest.fn(),
    select: jest.fn(),
    skip: jest.fn(),
    sort: jest.fn(),
  };
  for (const key of ['lean', 'limit', 'select', 'skip', 'sort'] as const) {
    query[key].mockReturnValue(query);
  }
  return query;
}

function makeService({
  users,
  payouts,
  bonusRows,
}: {
  users: Record<string, unknown>[];
  payouts: Record<string, unknown>[];
  bonusRows: Record<string, unknown>[];
}) {
  const userModel = {
    find: jest.fn(() => chain(users)),
    countDocuments: jest.fn(() => chain(users.length)),
  };
  return new ReferralsService(
    userModel as never,
    { find: jest.fn(() => chain(payouts)) } as never,
    {
      rewardSettings: jest
        .fn()
        .mockResolvedValue({ inviter_max_conversions: 10 }),
    } as never,
    undefined,
    undefined,
    undefined,
    undefined,
    { find: jest.fn(() => chain(bonusRows)) } as never,
  );
}

const FRIEND = {
  _id: FRIEND_A,
  username: 'alice_smith_1',
  createdAt: new Date('2026-09-01T00:00:00.000Z'),
};

describe('the Referrals list > given bonuses in each state > then earned is what was paid (#3484 S2b)', () => {
  it('shows a bonus waiting for the partner as pending, beside what was earned', async () => {
    const service = makeService({
      users: [FRIEND],
      payouts: [
        { referee_id: FRIEND_A, bonus_amount: 32, idempotency_key: 'key-paid' },
        {
          referee_id: FRIEND_A,
          bonus_amount: 25.5,
          idempotency_key: 'key-waiting',
        },
      ],
      bonusRows: [
        {
          referral_bonus_payout_key: 'key-paid',
          conversion_status: 'approved',
        },
        {
          referral_bonus_payout_key: 'key-waiting',
          conversion_status: 'pending',
        },
      ],
    });

    const result = await service.findAll({ page: '1', limit: '20' }, HQ_ACCESS);

    expect(result.data[0]).toMatchObject({ earned: 32, pending: 25.5 });
  });

  /*
   * #3484 S2b: the list's count is the friend's slots. A waiting bonus holds one, and
   * a voided one frees its own.
   */
  it('counts a waiting bonus as a slot, and a voided one as none', async () => {
    const service = makeService({
      users: [FRIEND],
      payouts: [
        { referee_id: FRIEND_A, bonus_amount: 32, idempotency_key: 'key-paid' },
        {
          referee_id: FRIEND_A,
          bonus_amount: 25.5,
          idempotency_key: 'key-waiting',
        },
        {
          referee_id: FRIEND_A,
          bonus_amount: 4.5,
          idempotency_key: 'key-voided',
        },
      ],
      bonusRows: [
        {
          referral_bonus_payout_key: 'key-paid',
          conversion_status: 'approved',
        },
        {
          referral_bonus_payout_key: 'key-waiting',
          conversion_status: 'pending',
        },
        {
          referral_bonus_payout_key: 'key-voided',
          conversion_status: 'rejected',
          referral_bonus_void_reason: 'source_rejected',
        },
      ],
    });

    const result = await service.findAll({ page: '1', limit: '20' }, HQ_ACCESS);

    expect(result.data[0]).toMatchObject({
      conversions: 2,
      earned: 32,
      pending: 25.5,
    });
  });

  it('counts a voided bonus in neither figure', async () => {
    const service = makeService({
      users: [FRIEND],
      payouts: [
        { referee_id: FRIEND_A, bonus_amount: 32, idempotency_key: 'key-paid' },
        {
          referee_id: FRIEND_A,
          bonus_amount: 4.5,
          idempotency_key: 'key-voided',
        },
      ],
      bonusRows: [
        {
          referral_bonus_payout_key: 'key-paid',
          conversion_status: 'approved',
        },
        {
          referral_bonus_payout_key: 'key-voided',
          conversion_status: 'rejected',
          referral_bonus_void_reason: 'source_rejected',
        },
      ],
    });

    const result = await service.findAll({ page: '1', limit: '20' }, HQ_ACCESS);

    expect(result.data[0]).toMatchObject({
      earned: 32,
      pending: 0,
      conversions: 1,
    });
  });
});
