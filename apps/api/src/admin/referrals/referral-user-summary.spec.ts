import { ForbiddenException, NotFoundException } from '@nestjs/common';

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
) {
  return new ReferralsService(
    {} as never,
    userModel as never,
    {} as never,
    { find: jest.fn().mockReturnValue(chain(payouts)) } as never,
    {
      rewardSettings: jest
        .fn()
        .mockResolvedValue({ inviter_max_conversions: 10 }),
    } as never,
    { append: jest.fn() } as never,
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
  const find = jest.fn((filter: Record<string, any>) => {
    if (filter?.referred_by) {
      const query = chain(friends);
      friendQueries.push(query);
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
      friends: 2,
    });
  });

  /*
   * The proof that the totals are not the page: the query behind them is never
   * given a skip or a limit. Asserting the arithmetic alone would still pass if
   * someone paged the totals query and the fixture happened to fit on one page.
   */
  it('reads the totals from a query with no page applied', async () => {
    const userModel = userModelFor({
      viewed: { _id: INVITER, market: 'TH', username: 'charlie_lee_3' },
      friends: [{ _id: FRIEND_A, username: 'a' }],
    });
    const service = makeService(userModel);

    await service.getUserSummary(INVITER, { limit: '1' }, HQ_ACCESS);

    const { friendQueries } = userModel;
    const totalsQuery = friendQueries[friendQueries.length - 1];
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

  it('404s a member who does not exist', async () => {
    const userModel = userModelFor({ viewed: null });
    const service = makeService(userModel);

    await expect(
      service.getUserSummary(INVITER, {}, HQ_ACCESS),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});
