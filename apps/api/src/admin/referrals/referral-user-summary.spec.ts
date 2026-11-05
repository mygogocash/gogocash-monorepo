import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { Types } from 'mongoose';

import { HQ_ACCESS, type AdminGeoAccess } from '../scope/admin-geo-scope';
import { ReferralsService } from './referrals.service';

/*
 * One member's own referral page: who invited them, and every friend they
 * invited themselves.
 *
 * It answers from the SAME row builder as the Referrals list. A second query
 * shaped by hand is how the two screens would start disagreeing about what one
 * friend earned, so the tests below pin the contract that keeps them joined:
 * the list narrows to one inviter, and the summary is that narrowed list plus a
 * header.
 */

const TH_ACCESS: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};

const INVITER = '507f1f77bcf86cd799439011';
const FRIEND_A = '507f1f77bcf86cd799439021';
const FRIEND_B = '507f1f77bcf86cd799439022';
const FRIEND_C = '507f1f77bcf86cd799439023';
const FRIEND_D = '507f1f77bcf86cd799439024';
const UPLINE = '507f1f77bcf86cd799439031';

function chain(result: unknown) {
  const query = {
    exec: jest.fn().mockResolvedValue(result),
    lean: jest.fn(),
    limit: jest.fn(),
    select: jest.fn(),
    skip: jest.fn(),
    sort: jest.fn(),
  };
  query.lean.mockReturnValue(query);
  query.limit.mockReturnValue(query);
  query.select.mockReturnValue(query);
  query.skip.mockReturnValue(query);
  query.sort.mockReturnValue(query);
  return query;
}

function makeService(
  userModel: Record<string, unknown>,
  payouts: unknown[] = [],
  /** The bonus rows behind the payouts, by payout key (#3484 S2b). */
  bonusRows: unknown[] = [],
) {
  return new ReferralsService(
    userModel as never,
    // A payout with no bonus row is a legacy one, minted before the partner-paid
    // cut-over (L1), so the fixtures that omit a mint date are given one.
    {
      find: jest.fn().mockReturnValue(
        chain(
          payouts.map((row) => ({
            createdAt: new Date('2026-09-01T00:00:00.000Z'),
            ...(row as object),
          })),
        ),
      ),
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
    { find: jest.fn().mockReturnValue(chain(bonusRows)) } as never,
  );
}

/**
 * A user model that answers by WHAT is being asked for rather than by call
 * order: the summary fires several reads at once, and an order-keyed mock would
 * break on any future reordering that changed nothing an operator sees.
 */
function userModelFor({
  viewed,
  friends = [],
  upline = null,
}: {
  viewed: Record<string, unknown> | null;
  friends?: Record<string, unknown>[];
  upline?: Record<string, unknown> | null;
}) {
  const friendQueries: ReturnType<typeof chain>[] = [];
  const friendFilters: Record<string, any>[] = [];
  const find = jest.fn((filter: Record<string, any>) => {
    if (filter?.referred_by) {
      const query = chain(friends);
      friendQueries.push(query);
      friendFilters.push(filter);
      return query;
    }
    if (filter?._id?.$in) return chain(upline ? [upline] : []);
    return chain([]);
  });
  return {
    countDocuments: jest.fn(() => chain(friends.length)),
    find,
    findById: jest.fn((id: unknown) =>
      chain(String(id) === UPLINE ? upline : viewed),
    ),
    // Honours the market clause the way Mongo would, so a test can tell a
    // scoped inviter read from an unscoped one.
    findOne: jest.fn((filter: Record<string, any>) => {
      const markets: unknown[] | undefined = filter?.market?.$in;
      const visible =
        upline &&
        String(filter?._id) === UPLINE &&
        (!markets || markets.includes(upline.market ?? null));
      return chain(visible ? upline : null);
    }),
    friendFilters,
    friendQueries,
  };
}

describe('the Referrals list narrowed to one inviter', () => {
  it('asks only for the friends that one member invited', async () => {
    const userModel = userModelFor({ viewed: null, friends: [] });
    const service = makeService(userModel);

    await service.findAll(
      { page: '1', limit: '20', inviter_id: INVITER },
      HQ_ACCESS,
    );

    expect(userModel.find.mock.calls[0]?.[0]).toEqual(
      expect.objectContaining({ referred_by: INVITER }),
    );
  });

  /*
   * The unfiltered list asks for "anyone who has an inviter". Narrowing has to
   * REPLACE that clause with one inviter, not sit beside it: a leftover
   * `$exists` object would be the value Mongo applied, and the page would come
   * back as the whole table.
   */
  it('replaces the "has any inviter" clause rather than adding to it', async () => {
    const userModel = userModelFor({ viewed: null, friends: [] });
    const service = makeService(userModel);

    await service.findAll(
      { page: '1', limit: '20', inviter_id: INVITER },
      HQ_ACCESS,
    );

    expect(userModel.find.mock.calls[0]?.[0]?.referred_by).toBe(INVITER);
  });

  it('refuses an inviter id that is not an id at all', async () => {
    const service = makeService(userModelFor({ viewed: null }));

    await expect(
      service.findAll({ inviter_id: 'not-an-id' }, HQ_ACCESS),
    ).rejects.toThrow(/not valid/i);
  });
});

describe('one member referral summary', () => {
  it('reports who invited them, their own code, and their friends', async () => {
    const userModel = userModelFor({
      viewed: {
        _id: INVITER,
        market: 'TH',
        referral_code: 'K7M2QX',
        referred_by: UPLINE,
        username: 'charlie_lee_3',
      },
      friends: [
        {
          _id: FRIEND_A,
          createdAt: new Date('2026-09-01T00:00:00.000Z'),
          username: 'alice_smith_1',
        },
        {
          _id: FRIEND_B,
          createdAt: new Date('2026-08-01T00:00:00.000Z'),
          username: 'bob_johnson_2',
        },
      ],
      upline: { _id: UPLINE, username: 'diana_kim_4' },
    });
    const service = makeService(userModel, [
      { bonus_amount: 32, referee_id: FRIEND_A },
      { bonus_amount: 32, referee_id: FRIEND_A },
      { bonus_amount: 64, referee_id: FRIEND_B },
    ]);

    const result = await service.getUserSummary(INVITER, {}, HQ_ACCESS);

    expect(result.user).toEqual(
      expect.objectContaining({
        _id: INVITER,
        referral_code: 'K7M2QX',
        username: 'charlie_lee_3',
      }),
    );
    expect(result.invited_by).toEqual({
      _id: UPLINE,
      username: 'diana_kim_4',
    });
    // `{ data, meta }`, the same envelope as the main list — so the admin can
    // translate both screens with one function and they cannot drift.
    expect(result.meta.max_conversions).toBe(10);
    expect(result.meta.total).toBe(2);
    expect(result.data).toHaveLength(2);
    expect(result.data[0]).toEqual(
      expect.objectContaining({ _id: FRIEND_A, username: 'alice_smith_1' }),
    );
  });

  /*
   * The tiles above the table describe the WHOLE relationship, not the page of
   * it. Summing the page would make the headline figure change as an operator
   * clicked through, which reads as money appearing and disappearing.
   */
  it('totals every friend, not just the ones on this page', async () => {
    const userModel = userModelFor({
      viewed: { _id: INVITER, market: 'TH', username: 'charlie_lee_3' },
      friends: [
        { _id: FRIEND_A, username: 'a' },
        { _id: FRIEND_B, username: 'b' },
      ],
    });
    const service = makeService(userModel, [
      { bonus_amount: 32, referee_id: FRIEND_A },
      { bonus_amount: 32, referee_id: FRIEND_A },
      { bonus_amount: 64, referee_id: FRIEND_B },
    ]);

    const result = await service.getUserSummary(
      INVITER,
      // A page of one, so a totals figure taken from the page could not
      // possibly reach the three payouts below.
      { limit: '1' },
      HQ_ACCESS,
    );

    expect(result.totals).toEqual({
      conversions: 3,
      earned: 128,
      pending: 0,
      friends: 2,
    });
  });

  /*
   * The proof that the totals are not the page: the query behind them is never
   * given a skip or a limit. Asserting the arithmetic alone would still pass if
   * someone paged the totals query and the fixture happened to fit on one page.
   */
  /*
   * #3484 S2b: the totals' earned counts only the bonuses that were paid. A bonus
   * still waiting for the partner is reported beside it as pending.
   */
  it('totals only the paid bonuses as earned, and reports the waiting ones as pending', async () => {
    const userModel = userModelFor({
      viewed: { _id: INVITER, market: 'TH', username: 'charlie_lee_3' },
      friends: [
        { _id: FRIEND_A, username: 'a' },
        { _id: FRIEND_B, username: 'b' },
      ],
    });
    const service = makeService(
      userModel,
      [
        { bonus_amount: 32, referee_id: FRIEND_A, idempotency_key: 'key-paid' },
        {
          bonus_amount: 64,
          referee_id: FRIEND_B,
          idempotency_key: 'key-waiting',
        },
      ],
      [
        {
          referral_bonus_payout_key: 'key-paid',
          conversion_status: 'approved',
        },
        {
          referral_bonus_payout_key: 'key-waiting',
          conversion_status: 'pending',
        },
      ],
    );

    const result = await service.getUserSummary(INVITER, {}, HQ_ACCESS);

    expect(result.totals).toEqual({
      conversions: 2,
      earned: 32,
      pending: 64,
      friends: 2,
    });
  });

  /*
   * #3484 S2b: a voided bonus frees its slot, so it is no part of the conversions
   * total. A waiting one still holds its slot.
   */
  it('counts a voided bonus out of the slots in the totals', async () => {
    const userModel = userModelFor({
      viewed: { _id: INVITER, market: 'TH', username: 'charlie_lee_3' },
      friends: [
        { _id: FRIEND_A, username: 'a' },
        { _id: FRIEND_B, username: 'b' },
      ],
    });
    const service = makeService(
      userModel,
      [
        { bonus_amount: 32, referee_id: FRIEND_A, idempotency_key: 'key-paid' },
        {
          bonus_amount: 64,
          referee_id: FRIEND_B,
          idempotency_key: 'key-voided',
        },
      ],
      [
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
    );

    const result = await service.getUserSummary(INVITER, {}, HQ_ACCESS);

    expect(result.totals).toEqual({
      conversions: 1,
      earned: 32,
      pending: 0,
      friends: 2,
    });
  });

  it('reads the totals from a query with no page applied', async () => {
    const userModel = userModelFor({
      viewed: { _id: INVITER, market: 'TH', username: 'charlie_lee_3' },
      friends: [{ _id: FRIEND_A, username: 'a' }],
    });
    const service = makeService(userModel);

    await service.getUserSummary(INVITER, { limit: '1' }, HQ_ACCESS);

    const { friendQueries } = userModel;
    // The page read is the friend query given a skip; the totals read is the
    // other one. Creation order is not part of the contract: the page read
    // waits for the settings read first, so the totals read can come first.
    const totalsQuery = friendQueries.find(
      (query) => query.skip.mock.calls.length === 0,
    );
    expect(totalsQuery?.limit).not.toHaveBeenCalled();
    expect(totalsQuery?.skip).not.toHaveBeenCalled();
  });

  it('says plainly that nobody invited this member', async () => {
    const userModel = userModelFor({
      viewed: { _id: INVITER, market: 'TH', username: 'charlie_lee_3' },
    });
    const service = makeService(userModel);

    const result = await service.getUserSummary(INVITER, {}, HQ_ACCESS);

    expect(result.invited_by).toBeNull();
  });

  it('refuses a member outside the admin own countries', async () => {
    const userModel = userModelFor({
      viewed: { _id: INVITER, market: 'VN', username: 'someone_else' },
    });
    const service = makeService(userModel);

    await expect(
      service.getUserSummary(INVITER, {}, TH_ACCESS),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  /*
   * The member is in the admin's markets, but the inviter is not. The header
   * must not print a name or an id from a market this admin cannot see.
   */
  it('hides an inviter outside the admin own countries', async () => {
    const userModel = userModelFor({
      viewed: {
        _id: INVITER,
        market: 'TH',
        referred_by: UPLINE,
        username: 'charlie_lee_3',
      },
      upline: { _id: UPLINE, market: 'VN', username: 'diana_kim_4' },
    });
    const service = makeService(userModel);

    const result = await service.getUserSummary(INVITER, {}, TH_ACCESS);

    expect(result.invited_by).toBeNull();
  });

  // #5291: the friends page is read in the caller's own scope, never as head office.
  it('reads the friends page in the admin own scope', async () => {
    const userModel = userModelFor({
      viewed: { _id: INVITER, market: 'TH', username: 'charlie_lee_3' },
    });
    const service = makeService(userModel);
    const findAll = jest.spyOn(service, 'findAll');

    await service.getUserSummary(INVITER, {}, TH_ACCESS);

    expect(findAll).toHaveBeenCalledTimes(1);
    expect(findAll.mock.calls[0][1]).toBe(TH_ACCESS);
  });

  it('shows an inviter inside the admin own countries', async () => {
    const userModel = userModelFor({
      viewed: {
        _id: INVITER,
        market: 'TH',
        referred_by: UPLINE,
        username: 'charlie_lee_3',
      },
      upline: { _id: UPLINE, market: 'TH', username: 'diana_kim_4' },
    });
    const service = makeService(userModel);

    const result = await service.getUserSummary(INVITER, {}, TH_ACCESS);

    expect(result.invited_by).toEqual({
      _id: UPLINE,
      username: 'diana_kim_4',
    });
  });

  it('404s a member who does not exist', async () => {
    const userModel = userModelFor({ viewed: null });
    const service = makeService(userModel);

    await expect(
      service.getUserSummary(INVITER, {}, HQ_ACCESS),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});

/*
 * #4067: the filters board 8A draws above a member's invited friends, and a
 * search that takes a user id. The service answers by handing Mongo a filter,
 * so these pin that filter: the contract that decides which rows come back.
 */
describe('the friends filters on one member page (#4067)', () => {
  const FRIENDS = [
    { _id: FRIEND_A, username: 'alice_smith_1' },
    { _id: FRIEND_B, username: 'bob_johnson_2' },
    { _id: FRIEND_C, username: 'carol_white_3' },
    { _id: FRIEND_D, username: 'dave_brown_4' },
  ];
  // The paying limit is 10 (makeService). A has paid nothing, B twice, C
  // exactly the limit, and D past it (the limit was lowered after he earned).
  const paid = (id: string, times: number) =>
    Array.from({ length: times }, () => ({ bonus_amount: 1, referee_id: id }));
  const PAYOUTS = [
    ...paid(FRIEND_B, 2),
    ...paid(FRIEND_C, 10),
    ...paid(FRIEND_D, 12),
  ];

  /** The page read: the one friends query that was given a skip. */
  function pageFilterOf(userModel: ReturnType<typeof userModelFor>) {
    const index = userModel.friendQueries.findIndex(
      (query) => query.skip.mock.calls.length > 0,
    );
    return userModel.friendFilters[index];
  }

  it('a whole user id in the search also finds that friend by id', async () => {
    const userModel = userModelFor({ viewed: null, friends: FRIENDS });
    const service = makeService(userModel);

    await service.findAll(
      { inviter_id: INVITER, search: ` ${FRIEND_B} ` },
      HQ_ACCESS,
    );

    const filter = pageFilterOf(userModel);
    expect(filter.referred_by).toBe(INVITER);
    expect(filter.$or).toHaveLength(3);
    const byId = filter.$or.find(
      (clause: Record<string, unknown>) => '_id' in clause,
    );
    expect(byId._id).toBeInstanceOf(Types.ObjectId);
    expect(String(byId._id)).toBe(FRIEND_B);
  });

  it('a name search stays a name search: no id clause, nothing refused', async () => {
    const userModel = userModelFor({ viewed: null, friends: FRIENDS });
    const service = makeService(userModel);

    await service.findAll({ inviter_id: INVITER, search: 'alice' }, HQ_ACCESS);
    await service.findAll(
      { inviter_id: INVITER, search: 'z'.repeat(24) },
      HQ_ACCESS,
    );

    expect(userModel.friendFilters).toHaveLength(2);
    for (const filter of userModel.friendFilters) {
      expect(filter.$or).toEqual([
        { email: expect.any(Object) },
        { username: expect.any(Object) },
      ]);
    }
  });

  it('joined from and to are Bangkok calendar days', async () => {
    const userModel = userModelFor({ viewed: null, friends: FRIENDS });
    const service = makeService(userModel);

    await service.findAll(
      {
        inviter_id: INVITER,
        joined_from: '2026-10-01',
        joined_to: '2026-10-31',
      },
      HQ_ACCESS,
    );

    expect(pageFilterOf(userModel).createdAt).toEqual({
      $gte: new Date('2026-09-30T17:00:00.000Z'),
      $lt: new Date('2026-10-31T17:00:00.000Z'),
    });
  });

  it('a start day alone leaves the window open at the end', async () => {
    const userModel = userModelFor({ viewed: null, friends: FRIENDS });
    const service = makeService(userModel);

    await service.findAll(
      { inviter_id: INVITER, joined_from: '2026-10-01' },
      HQ_ACCESS,
    );

    expect(pageFilterOf(userModel).createdAt).toEqual({
      $gte: new Date('2026-09-30T17:00:00.000Z'),
    });
  });

  it('refuses a day that does not exist, and a window that ends before it starts', async () => {
    const service = makeService(
      userModelFor({ viewed: null, friends: FRIENDS }),
    );

    await expect(
      service.findAll(
        { inviter_id: INVITER, joined_from: '2026-02-30' },
        HQ_ACCESS,
      ),
    ).rejects.toThrow(/real calendar days/);
    await expect(
      service.findAll(
        {
          inviter_id: INVITER,
          joined_from: '2026-10-31',
          joined_to: '2026-10-01',
        },
        HQ_ACCESS,
      ),
    ).rejects.toThrow(/start date is after the end date/);
  });

  it.each<[string, string[]]>([
    ['none', [FRIEND_A]],
    ['under_limit', [FRIEND_B]],
    ['at_limit', [FRIEND_C, FRIEND_D]],
  ])(
    'conversions %s keeps the friends whose paid count is in that band',
    async (band, expected) => {
      const userModel = userModelFor({ viewed: null, friends: FRIENDS });
      const service = makeService(userModel, PAYOUTS);

      await service.findAll(
        { inviter_id: INVITER, conversions: band },
        HQ_ACCESS,
      );

      const filter = pageFilterOf(userModel);
      expect(filter).toHaveProperty('_id.$in');
      expect(filter._id.$in.map(String)).toEqual(expected);
      // The pager's total counts the same rows the page lists.
      expect(userModel.countDocuments).toHaveBeenCalledWith(filter);
      // Every candidate, never one page of them, asked without an id clause.
      expect(userModel.friendQueries[0].skip).not.toHaveBeenCalled();
      expect(userModel.friendQueries[0].limit).not.toHaveBeenCalled();
      expect(userModel.friendFilters[0]._id).toBeUndefined();
    },
  );

  /*
   * #3484 S2b: the friend's ten is read from the slots. A voided bonus frees its
   * slot, so a friend whose only purchase was voided is in no band, while a waiting
   * one still holds its slot.
   */
  it("a voided bonus frees the friend's band slot, and a waiting one holds it", async () => {
    const userModel = userModelFor({ viewed: null, friends: FRIENDS });
    const service = makeService(
      userModel,
      [
        {
          bonus_amount: 10,
          referee_id: FRIEND_B,
          idempotency_key: 'key-voided',
        },
        {
          bonus_amount: 10,
          referee_id: FRIEND_C,
          idempotency_key: 'key-waiting',
        },
      ],
      [
        {
          referral_bonus_payout_key: 'key-voided',
          conversion_status: 'rejected',
          referral_bonus_void_reason: 'source_rejected',
        },
        {
          referral_bonus_payout_key: 'key-waiting',
          conversion_status: 'pending',
        },
      ],
    );

    await service.findAll(
      { inviter_id: INVITER, conversions: 'under_limit' },
      HQ_ACCESS,
    );

    expect(pageFilterOf(userModel)._id.$in.map(String)).toEqual([FRIEND_C]);
  });

  it('refuses a band it does not know, and the band without one member', async () => {
    const service = makeService(
      userModelFor({ viewed: null, friends: FRIENDS }),
      PAYOUTS,
    );

    await expect(
      service.findAll({ inviter_id: INVITER, conversions: 'lots' }, HQ_ACCESS),
    ).rejects.toThrow(BadRequestException);
    await expect(
      service.findAll({ conversions: 'none' }, HQ_ACCESS),
    ).rejects.toThrow(BadRequestException);
  });

  it('the member summary passes the filters on and keeps the tiles over every friend', async () => {
    const userModel = userModelFor({
      viewed: { _id: INVITER, market: 'TH', username: 'charlie_lee_3' },
      friends: FRIENDS,
    });
    const service = makeService(userModel, PAYOUTS);

    const result = await service.getUserSummary(
      INVITER,
      { conversions: 'at_limit' },
      HQ_ACCESS,
    );

    expect(pageFilterOf(userModel)._id.$in.map(String)).toEqual([
      FRIEND_C,
      FRIEND_D,
    ]);
    expect(result.totals).toEqual({
      friends: 4,
      conversions: 24,
      earned: 24,
      pending: 0,
    });
    expect(result.meta.max_conversions).toBe(10);
  });
});
