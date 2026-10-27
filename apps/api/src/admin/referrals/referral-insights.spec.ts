import { ForbiddenException } from '@nestjs/common';
import { sumAccumulator } from '../../test-support/payout-new-evaluator';
import { REFERRAL_BONUS_PAID_MATCH } from 'src/point/referral-bonus-state';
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

function makeService(
  people: unknown[] = [],
  money: unknown[] = [],
): {
  service: ReferralsService;
  userAggregate: jest.Mock;
  payoutAggregate: jest.Mock;
} {
  const userAggregate = jest.fn().mockResolvedValue(people);
  const payoutAggregate = jest.fn().mockResolvedValue(money);
  const service = new ReferralsService(
    { aggregate: userAggregate } as never,
    { aggregate: payoutAggregate } as never,
    {
      rewardSettings: jest
        .fn()
        .mockResolvedValue({ inviter_max_conversions: 10 }),
    } as never,
  );
  return { service, userAggregate, payoutAggregate };
}

/** The `$match` stage of whichever pipeline the mock was handed. */
function matchStage(mock: jest.Mock): Record<string, unknown> {
  const pipeline = mock.mock.calls[0]?.[0] as { $match?: unknown }[];
  const stage = pipeline?.find((s) => '$match' in s);
  return (stage?.$match ?? {}) as Record<string, unknown>;
}

describe('ReferralsService.getInsights', () => {
  /*
   * #3484 S2b: bonus money counts as paid only once its bonus row is approved. Each
   * payout is joined to its bonus row, and only a paid one is summed.
   */
  it('sums only the bonuses whose bonus row is paid, after joining each payout to its bonus row', async () => {
    const { service, payoutAggregate } = makeService();

    await service.getInsights({ range: '30d' }, TH_ACCESS);

    const pipeline = payoutAggregate.mock.calls[0]?.[0] as Record<
      string,
      unknown
    >[];
    const lookupAt = pipeline.findIndex((stage) => '$lookup' in stage);
    const paidAt = pipeline.findIndex(
      (stage) =>
        '$match' in stage && stage.$match === REFERRAL_BONUS_PAID_MATCH,
    );
    expect(pipeline[lookupAt]).toEqual({
      $lookup: {
        from: 'conversions',
        localField: 'idempotency_key',
        foreignField: 'referral_bonus_payout_key',
        as: 'bonus',
      },
    });
    expect(paidAt).toBeGreaterThan(lookupAt);
  });

  it('reports the people, the money and the join-to-shop rate', async () => {
    const { service } = makeService(
      [{ friends_joined: 12, friends_shopped: 5, inviters: 8 }],
      [{ bonus_paid_satang: 34050 }],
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
    const paid = [
      { bonus_amount: 24.958 },
      { bonus_amount: 0.1 },
      { bonus_amount: 0.2 },
      { bonus_amount: 97.87000000000012 },
      // A row that is not a number counts as nothing, as MongoDB's $sum does.
      { bonus_amount: null },
    ];
    const { service, payoutAggregate } = makeService([]);
    payoutAggregate.mockImplementation(
      async (pipeline: Record<string, unknown>[]) => {
        const group = pipeline.find((stage) => '$group' in stage)?.$group as
          Record<string, unknown> | undefined;
        if (!group) return [];
        const row: Record<string, number> = {};
        for (const [field, accumulator] of Object.entries(group)) {
          if (field !== '_id') row[field] = sumAccumulator(accumulator, paid);
        }
        return [row];
      },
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
    const { service } = makeService([], []);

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
    const { service, userAggregate, payoutAggregate } = makeService();

    await service.getInsights({ range: 'all' }, TH_ACCESS);

    expect(matchStage(userAggregate)).not.toHaveProperty('createdAt');
    expect(matchStage(payoutAggregate)).not.toHaveProperty('createdAt');
  });

  it('bounds both the people and the money by the chosen window', async () => {
    const { service, userAggregate, payoutAggregate } = makeService();

    await service.getInsights(
      { range: 'custom:2026-09-01:2026-09-30' },
      TH_ACCESS,
    );

    const people = matchStage(userAggregate).createdAt as {
      $gte: Date;
      $lte: Date;
    };
    const money = matchStage(payoutAggregate).createdAt as {
      $gte: Date;
      $lte: Date;
    };
    expect(people.$gte.toISOString()).toBe('2026-08-31T17:00:00.000Z');
    expect(money.$gte.toISOString()).toBe('2026-08-31T17:00:00.000Z');
    // Same window on both, so the money tile and the people tiles describe one
    // period rather than two that happen to share a label.
    expect(money.$lte.toISOString()).toBe(people.$lte.toISOString());
  });

  it('returns zeros for an admin with no countries, without querying', async () => {
    const { service, userAggregate, payoutAggregate } = makeService();

    await expect(
      service.getInsights({ range: '30d' }, EMPTY_ACCESS),
    ).resolves.toMatchObject({ friends_joined: 0, bonus_paid: 0 });
    expect(userAggregate).not.toHaveBeenCalled();
    expect(payoutAggregate).not.toHaveBeenCalled();
  });

  /*
   * Same refusal as the payout ledger, and for the same reason: a payout row
   * records an amount with no country and no currency on it, so there is no
   * honest way to show this panel to an admin who cannot see Thailand. Zeros
   * would read as "the programme has paid nothing".
   */
  it('refuses an admin who cannot see Thailand', async () => {
    const { service, payoutAggregate } = makeService();

    await expect(
      service.getInsights({ range: '30d' }, VN_ACCESS),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(payoutAggregate).not.toHaveBeenCalled();
  });

  it('defaults to the last 30 days when no range is asked for', async () => {
    const { service } = makeService();

    await expect(service.getInsights({}, HQ_ACCESS)).resolves.toMatchObject({
      range: '30d',
    });
  });
});
