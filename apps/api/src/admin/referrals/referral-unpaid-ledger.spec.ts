import { ForbiddenException } from '@nestjs/common';

import { HQ_ACCESS, type AdminGeoAccess } from '../scope/admin-geo-scope';
import { ReferralsService } from './referrals.service';

/*
 * The other half of the payout ledger: every bonus somebody is owed and has
 * not been paid.
 *
 * Until this exists the only referral money screen lists what WAS paid — so an
 * inviter writing in to say "I got nothing" simply is not on it, and the honest
 * answer looks identical to "you earned nothing". Support has no way to tell a
 * correct zero from a payment that broke.
 */

const VN_ACCESS: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['VN'] },
  countrySet: ['VN'],
};

const INVITER = '507f1f77bcf86cd799439011';
const FRIEND = '507f1f77bcf86cd799439021';
const NOW = new Date('2026-09-20T02:00:00.000Z');

function chain(result: unknown) {
  const query: Record<string, jest.Mock> = {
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

/** A conversion the payout writer has marked, as the screen reads it. */
const GAVE_UP = {
  _id: 'c1',
  conversion_id: 4419023,
  user_id: FRIEND,
  payout: 200,
  referral_bonus_dispatch_status: 'exhausted',
  updatedAt: NOW,
};

const ROUNDED_AWAY = {
  _id: 'c2',
  conversion_id: 4419024,
  user_id: FRIEND,
  payout: 4,
  referral_bonus_dispatch_status: 'settled',
  referral_bonus_dispatch_outcome: 'zero_bonus',
  updatedAt: NOW,
};

const PAID = {
  _id: 'c3',
  conversion_id: 4419025,
  user_id: FRIEND,
  payout: 900,
  referral_bonus_dispatch_status: 'settled',
  referral_bonus_dispatch_outcome: 'paid',
  updatedAt: NOW,
};

function makeService(
  docs: Record<string, unknown>[],
  over: { fee?: unknown; offers?: unknown[] } = {},
) {
  const users = [
    { _id: FRIEND, username: 'Nopparat W.', referred_by: INVITER },
    { _id: INVITER, username: 'Kanya Sirithorn' },
  ];
  return new ReferralsService(
    { find: jest.fn(() => chain(users)) } as never,
    {
      find: jest.fn(() => chain([])),
      countDocuments: jest.fn(() => chain(0)),
    } as never,
    {
      rewardSettings: jest
        .fn()
        .mockResolvedValue({ inviter_max_conversions: 10 }),
    } as never,
    undefined,
    undefined,
    undefined,
    undefined,
    { find: jest.fn(() => chain(docs)) } as never,
    {
      findOne: jest.fn(() =>
        chain(over.fee ?? { system: 0, referral_bonus_percent: 15 }),
      ),
    } as never,
    undefined,
    { find: jest.fn(() => ({ lean: async () => over.offers ?? [] })) } as never,
  );
}

describe('the unpaid referral ledger', () => {
  it('lists only what is owed, with both names and the amount', async () => {
    /*
     * A paid bonus is not debt. Listing it here would put support back where
     * they started: a screen that cannot answer the question they were asked.
     */
    const result = await makeService([GAVE_UP, ROUNDED_AWAY, PAID]).listUnpaid(
      {},
      HQ_ACCESS,
      NOW,
    );

    expect(result.data).toHaveLength(2);
    expect(result.data[0]).toMatchObject({
      conversion_id: 4419023,
      inviter: { _id: INVITER, username: 'Kanya Sirithorn' },
      friend: { _id: FRIEND, username: 'Nopparat W.' },
      owed: 30,
      reason: 'gave_up',
    });
  });

  it("values a partner-shop bonus on the friend's capped cashback (#2847)", async () => {
    /*
     * Support must see what the payment would pay. At a partner shop with a
     * Max cap of 50, a 2,000 raw purchase at a 30% fee leaves the friend 50,
     * so the inviter is owed 7.50 — not 15% of the uncapped 1,400.
     */
    const result = await makeService(
      [
        {
          ...GAVE_UP,
          offer_id: 9001,
          source: 'involve',
          payout: 2000,
          datetime_conversion: new Date('2026-09-01T00:00:00.000Z'),
        },
      ],
      {
        fee: { system: 30, max_cap: 100000, referral_bonus_percent: 15 },
        offers: [{ offer_id: 9001, source: 'involve', max_cap: 50 }],
      },
    ).listUnpaid({}, HQ_ACCESS, NOW);

    expect(result.data[0]).toMatchObject({ owed: 7.5, reason: 'gave_up' });
  });

  it('keeps the satang on a bonus the payment rounded away', async () => {
    /*
     * The pile nobody could see. A friend who earned ฿4 left their inviter
     * ฿0.60, which used to pay ฿0 and was recorded as correct. Support needs
     * the real figure, not the one that was written down.
     */
    const result = await makeService([ROUNDED_AWAY]).listUnpaid(
      {},
      HQ_ACCESS,
      NOW,
    );

    expect(result.data[0]).toMatchObject({ owed: 0.6, reason: 'rounded_away' });
  });

  it('totals what is owed across everything matching, not just this page', async () => {
    /*
     * Finance opens this to total it. A total of the twenty rows on screen
     * would be wrong in the quiet way that gets believed.
     */
    const result = await makeService([GAVE_UP, ROUNDED_AWAY]).listUnpaid(
      {},
      HQ_ACCESS,
      NOW,
    );

    expect(result.meta.owedTotal).toBe(30.6);
  });

  it('refuses an admin who cannot see Thailand', async () => {
    await expect(
      makeService([GAVE_UP]).listUnpaid({}, VN_ACCESS, NOW),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('given no conversions registered > then it answers empty rather than breaking the page', async () => {
    /*
     * Same rule as the funnel beside it: a missing model means this section
     * shows nothing, never that the Referral page fails to load.
     */
    const bare = new ReferralsService(
      { find: jest.fn(() => chain([])) } as never,
      {
        find: jest.fn(() => chain([])),
        countDocuments: jest.fn(() => chain(0)),
      } as never,
      { rewardSettings: jest.fn().mockResolvedValue({}) } as never,
    );

    await expect(bare.listUnpaid({}, HQ_ACCESS, NOW)).resolves.toMatchObject({
      data: [],
      meta: { total: 0, owedTotal: 0 },
    });
  });
});

describe('the unpaid referral ledger > the split', () => {
  it('splits the total by reason across everything, not the page on screen', async () => {
    /*
     * The split is what decides the reaction. A bonus that gave up is somebody
     * to chase; a bonus rounded away is a repayment to run once. Printing one
     * figure for both would flatten them into a shrug.
     */
    const result = await makeService([GAVE_UP, ROUNDED_AWAY, PAID]).listUnpaid(
      {},
      HQ_ACCESS,
      NOW,
    );

    expect(result.meta.byReason).toEqual({
      gave_up: { owed: 30, count: 1 },
      rounded_away: { owed: 0.6, count: 1 },
    });
  });
});
