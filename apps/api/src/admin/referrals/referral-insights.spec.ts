import { ForbiddenException } from '@nestjs/common';
import { HQ_ACCESS, type AdminGeoAccess } from '../scope/admin-geo-scope';
import { ReferralsService } from './referrals.service';

const TH_ACCESS: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};

const VN_ACCESS: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['VN'] },
  countrySet: ['VN'],
};

const EMPTY_ACCESS: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: [] },
  countrySet: [],
};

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

/*
 * #3484 S2b (M3): the money is read as the window's payouts plus their bonus rows,
 * in one query each, and summed in TypeScript with `referralBonusStateOf`. The
 * people are still read by an aggregate, which is unchanged.
 */
function makeService(
  people: unknown[] = [],
  payouts: Record<string, unknown>[] = [],
  bonusRows: Record<string, unknown>[] = [],
): {
  service: ReferralsService;
  userAggregate: jest.Mock;
  payoutFind: jest.Mock;
  conversionFind: jest.Mock;
} {
  const userAggregate = jest.fn().mockResolvedValue(people);
  const payoutFind = jest.fn(() => chain(payouts));
  const conversionFind = jest.fn(() => chain(bonusRows));
  const service = new ReferralsService(
    { aggregate: userAggregate } as never,
    { find: payoutFind } as never,
    {
      rewardSettings: jest
        .fn()
        .mockResolvedValue({ inviter_max_conversions: 10 }),
    } as never,
    undefined,
    undefined,
    undefined,
    undefined,
    { find: conversionFind } as never,
  );
  return { service, userAggregate, payoutFind, conversionFind };
}

/** The `$match` stage of whichever pipeline the mock was handed. */
function matchStage(mock: jest.Mock): Record<string, unknown> {
  const pipeline = mock.mock.calls[0]?.[0] as { $match?: unknown }[];
  const stage = pipeline?.find((s) => '$match' in s);
  return (stage?.$match ?? {}) as Record<string, unknown>;
}

const BEFORE_CUTOVER = new Date('2026-10-20T03:00:00.000Z');
const AFTER_CUTOVER = new Date('2026-10-29T03:00:00.000Z');

const payout = (
  key: string,
  bonusAmount: unknown,
  createdAt: Date = BEFORE_CUTOVER,
) => ({
  idempotency_key: key,
  bonus_amount: bonusAmount,
  createdAt,
  voided_at: null,
});
const approved = (key: string) => ({
  referral_bonus_payout_key: key,
  conversion_status: 'approved',
});
const waiting = (key: string) => ({
  referral_bonus_payout_key: key,
  conversion_status: 'pending',
});
const voided = (key: string) => ({
  referral_bonus_payout_key: key,
  conversion_status: 'rejected',
  referral_bonus_void_reason: 'source_rejected',
});

describe('ReferralsService.getInsights', () => {
  /*
   * #3484 S2b: bonus money counts as paid only once its bonus row is approved. A
   * waiting or voided bonus adds nothing, and a payout with no bonus row counts as
   * paid only when it predates the cut-over. #4361: such a bonus has no
   * currency to read, so it is counted apart and never added to THB.
   */
  it('sums only the paid bonuses, reading the window and its bonus rows in one query each', async () => {
    const { service, payoutFind, conversionFind } = makeService(
      [],
      [
        payout('k-a', 100),
        payout('k-b', 50),
        payout('k-c', 25),
        payout('k-d', 10),
      ],
      [approved('k-a'), waiting('k-b'), voided('k-c')],
    );

    const result = await service.getInsights({ range: '30d' }, TH_ACCESS);

    // k-a in THB; k-d is paid with no bonus row, so its currency is unknown.
    expect(result.bonus_paid).toBe(100);
    expect(result.bonus_paid_currency_unknown).toBe(1);
    expect(payoutFind).toHaveBeenCalledTimes(1);
    expect(conversionFind.mock.calls[0]?.[0]).toEqual({
      referral_bonus_payout_key: {
        $in: ['k-a', 'k-b', 'k-c', 'k-d'],
        $type: 'string',
      },
    });
  });

  it('reads a payout with no bonus row after the cut-over as waiting, never as paid', async () => {
    const { service } = makeService([], [payout('k-e', 40, AFTER_CUTOVER)], []);

    const result = await service.getInsights({ range: '30d' }, TH_ACCESS);

    expect(result.bonus_paid).toBe(0);
  });

  it('reports the people, the money and the join-to-shop rate', async () => {
    const { service } = makeService(
      [{ friends_joined: 12, friends_shopped: 5, inviters: 8 }],
      [payout('k-a', 340.5)],
      [approved('k-a')],
    );

    await expect(
      service.getInsights({ range: '30d' }, TH_ACCESS),
    ).resolves.toEqual({
      range: '30d',
      currency: 'THB',
      inviters: 8,
      friends_joined: 12,
      friends_shopped: 5,
      // 5/12, to one decimal — the drop-off figure the panel prints.
      join_to_shop_percent: 41.7,
      bonus_paid: 340.5,
    });
  });

  /*
   * #3106: the tile is the sum of the paid bonuses, each cut to 2 decimals,
   * added in whole satang. Never a rounding of a float sum: 24.958 + 0.1 + 0.2
   * + 97.87000000000012 is 123.12, where a rounded float sum says 123.13.
   */
  it('adds the paid bonuses as cut lines in whole satang, never rounding the total (#3106)', async () => {
    const { service } = makeService(
      [],
      [
        payout('k-1', 24.958),
        payout('k-2', 0.1),
        payout('k-3', 0.2),
        payout('k-4', 97.87000000000012),
        // A row that is not a number counts as nothing, as MongoDB's $sum does.
        payout('k-5', null),
      ],
      ['k-1', 'k-2', 'k-3', 'k-4', 'k-5'].map(approved),
    );

    const result = await service.getInsights({ range: '30d' }, TH_ACCESS);

    expect(result.bonus_paid).toBe(123.12);
  });

  /*
   * A rate needs a denominator. Printing "0%" when nobody was invited reads as
   * a measured failure of the offer rather than an empty window, which is the
   * opposite of what happened.
   */
  it('leaves the rate empty when nobody joined, rather than reporting 0%', async () => {
    const { service } = makeService([], [], []);

    const result = await service.getInsights({ range: '7d' }, TH_ACCESS);

    expect(result).toMatchObject({
      friends_joined: 0,
      friends_shopped: 0,
      inviters: 0,
      bonus_paid: 0,
      join_to_shop_percent: null,
    });
  });

  /*
   * The population has to be the one the table below the panel lists, clause
   * for clause. A panel counting `$exists` alone would include the accounts
   * carrying an empty `referred_by` string and read higher than the table it
   * sits above — the exact disagreement that makes an operator distrust both.
   */
  it('counts the same invited friends the referrals table lists', async () => {
    const { service, userAggregate } = makeService();

    await service.getInsights({ range: '30d' }, TH_ACCESS);

    expect(matchStage(userAggregate)).toMatchObject({
      referred_by: { $exists: true, $nin: [null, ''] },
      market: 'TH',
    });
  });

  /*
   * `createdAt` is not guaranteed: accounts predating the timestamps carry
   * none. Every bounded window legitimately drops them, but "All time" that
   * silently drops them is a total that disagrees with the table.
   */
  it('drops the date bound entirely for All time', async () => {
    const { service, userAggregate, payoutFind } = makeService();

    await service.getInsights({ range: 'all' }, TH_ACCESS);

    expect(matchStage(userAggregate)).not.toHaveProperty('createdAt');
    expect(payoutFind.mock.calls[0]?.[0]).toEqual({});
  });

  /*
   * #3484 S2b (M1): the paid tile is a paid-date window. A bonus paid inside the
   * window counts, even when it was minted earlier, and a waiting or voided one is
   * dated by when it was minted.
   */
  it('bounds the people by when they joined and the money by when it was paid, over one window', async () => {
    const { service, userAggregate, payoutFind } = makeService();

    await service.getInsights(
      { range: 'custom:2026-09-01:2026-09-30' },
      TH_ACCESS,
    );

    const people = matchStage(userAggregate).createdAt as {
      $gte: Date;
      $lte: Date;
    };
    const filter = payoutFind.mock.calls[0]?.[0] as {
      $or: [
        { paid_at: { $gte: Date; $lte: Date } },
        { paid_at: null; createdAt: { $gte: Date; $lte: Date } },
      ];
    };
    expect(people.$gte.toISOString()).toBe('2026-08-31T17:00:00.000Z');
    expect(filter.$or[0].paid_at.$gte.toISOString()).toBe(
      '2026-08-31T17:00:00.000Z',
    );
    expect(filter.$or[1].createdAt.$gte.toISOString()).toBe(
      '2026-08-31T17:00:00.000Z',
    );
    // Same window on both, so the money tile and the people tiles describe one
    // period rather than two that happen to share a label.
    expect(filter.$or[0].paid_at.$lte.toISOString()).toBe(
      people.$lte.toISOString(),
    );
  });

  /*
   * #5540: the presets count whole Bangkok days, as on the dashboard, whose
   * `dashboardRange` this reads. The people and the money read one window,
   * from 00:00 Bangkok on its first day up to now.
   */
  it('reads 30d as the 30 whole Bangkok days up to now, for the people and the money alike', async () => {
    // 00:01 on 15/10/2026 in Bangkok; UTC still reads 14/10.
    jest.useFakeTimers({ now: new Date('2026-10-14T17:01:00.000Z') });
    try {
      const { service, userAggregate, payoutFind } = makeService();

      await service.getInsights({ range: '30d' }, TH_ACCESS);

      const window = {
        $gte: new Date('2026-09-15T17:00:00.000Z'),
        $lte: new Date('2026-10-14T17:01:00.000Z'),
      };
      expect(matchStage(userAggregate).createdAt).toEqual(window);
      expect(payoutFind.mock.calls[0]?.[0]).toEqual({
        $or: [{ paid_at: window }, { paid_at: null, createdAt: window }],
      });
    } finally {
      jest.useRealTimers();
    }
  });

  it('returns zeros for an admin with no countries, without querying', async () => {
    const { service, userAggregate, payoutFind } = makeService();

    await expect(
      service.getInsights({ range: '30d' }, EMPTY_ACCESS),
    ).resolves.toMatchObject({ friends_joined: 0, bonus_paid: 0 });
    expect(userAggregate).not.toHaveBeenCalled();
    expect(payoutFind).not.toHaveBeenCalled();
  });

  /*
   * Same refusal as the payout ledger, and for the same reason: a payout row
   * records an amount with no country and no currency on it, so there is no
   * honest way to show this panel to an admin who cannot see Thailand. Zeros
   * would read as "the programme has paid nothing".
   */
  it('refuses an admin who cannot see Thailand', async () => {
    const { service, payoutFind } = makeService();

    await expect(
      service.getInsights({ range: '30d' }, VN_ACCESS),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(payoutFind).not.toHaveBeenCalled();
  });

  it('defaults to the last 30 days when no range is asked for', async () => {
    const { service } = makeService();

    await expect(service.getInsights({}, HQ_ACCESS)).resolves.toMatchObject({
      range: '30d',
    });
  });
});
