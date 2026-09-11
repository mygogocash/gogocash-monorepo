import { ForbiddenException } from '@nestjs/common';
import { Types } from 'mongoose';

import {
  ADMIN_GEO_OUT_OF_SCOPE,
  HQ_ACCESS,
  type AdminGeoAccess,
} from '../scope/admin-geo-scope';
import { ReferralsService } from './referrals.service';

const TH_ACCESS: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};

const EMPTY_ACCESS: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: [] },
  countrySet: [],
};

const TH_USER = '507f1f77bcf86cd799439021';
const VN_USER = '507f1f77bcf86cd799439022';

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

function makeService(userModel: {
  countDocuments?: jest.Mock;
  find?: jest.Mock;
  findById?: jest.Mock;
}) {
  return new ReferralsService(
    {} as never,
    userModel as never,
    {} as never,
    // The payout ledger and the reward settings: this file is about geo scope,
    // so both answer with the quiet case (nobody has earned anything, the
    // shipped limit) and leave the assertions to the scope tests.
    { find: jest.fn().mockReturnValue(chain([])) } as never,
    {
      rewardSettings: jest
        .fn()
        .mockResolvedValue({ inviter_max_conversions: 10 }),
    } as never,
    { append: jest.fn() } as never,
  );
}

describe('ReferralsService leftover geo scope', () => {
  it('hides an out-of-scope referrer email on the in-scope list', async () => {
    const list = chain([
      {
        _id: TH_USER,
        createdAt: new Date('2026-06-01T00:00:00.000Z'),
        email: 'th@gogocash.co',
        referral_code: 'TH1',
        referred_by: VN_USER,
        username: 'th',
      },
    ]);
    const referrers = chain([]);
    const find = jest
      .fn()
      .mockReturnValueOnce(list)
      .mockReturnValueOnce(referrers);
    const countDocuments = jest.fn().mockReturnValue(chain(1));
    const service = makeService({ countDocuments, find });

    const result = await service.findAll({ page: '1', limit: '20' }, TH_ACCESS);

    expect(result.data).toEqual([
      expect.objectContaining({
        email: 'th@gogocash.co',
        referred_by: VN_USER,
        referrer_email: '',
        referrer_username: '',
      }),
    ]);
    expect(find).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        _id: { $in: [VN_USER] },
        market: { $in: ['TH', null] },
      }),
    );
  });

  /*
   * The table prints every Earn figure in THB, and a referral bonus is paid in
   * the friend's own conversion currency with no currency stored beside it. A
   * page that reached another market would label dollars as baht and let an
   * export add the two together, so the market clause is pinned here rather
   * than left to a comment.
   */
  it('asks only for Thailand even for an admin who can see every market', async () => {
    const list = chain([]);
    const find = jest.fn().mockReturnValueOnce(list);
    const countDocuments = jest.fn().mockReturnValue(chain(0));
    const service = makeService({ countDocuments, find });

    // HQ, deliberately: a country-scoped admin would put 'TH' in the filter by
    // itself, so only an admin who can see everything proves the clause is the
    // table's own and not a borrowed side effect of their assignment.
    await service.findAll({ page: '1', limit: '20' }, HQ_ACCESS);

    expect(find.mock.calls[0]?.[0]).toEqual(
      expect.objectContaining({ market: 'TH' }),
    );
  });

  it('does not query referrals for an empty country assignment', async () => {
    const find = jest.fn();
    const service = makeService({ find });

    await expect(service.findAll({}, EMPTY_ACCESS)).resolves.toEqual({
      data: [],
      // max_conversions rides on every page, empty ones included: the table
      // prints it as the denominator under each count and would otherwise
      // lose it exactly when an admin has no countries assigned.
      meta: {
        limit: 20,
        max_conversions: 10,
        page: 1,
        total: 0,
        totalPages: 0,
      },
    });
    expect(find).not.toHaveBeenCalled();
  });

  it('scopes referral-tree children to users.market', async () => {
    const findById = jest.fn().mockReturnValue(
      chain({
        _id: TH_USER,
        email: 'root@gogocash.co',
        market: 'TH',
        referral_code: 'ROOT',
        username: 'root',
      }),
    );
    const children = chain([
      {
        _id: new Types.ObjectId().toHexString(),
        email: 'child@gogocash.co',
        username: 'child',
      },
    ]);
    const find = jest.fn().mockReturnValue(children);
    const service = makeService({ find, findById });

    const result = await service.getTree(TH_USER, TH_ACCESS);

    expect(result.referrals).toEqual([
      expect.objectContaining({ email: 'child@gogocash.co' }),
    ]);
    expect(find).toHaveBeenCalledWith(
      expect.objectContaining({
        market: { $in: ['TH', null] },
        referred_by: TH_USER,
      }),
    );
  });

  it('blocks a Vietnam member tree for a Thailand country token', async () => {
    const find = jest.fn();
    const service = makeService({
      find,
      findById: jest.fn().mockReturnValue(
        chain({
          _id: VN_USER,
          email: 'vn@gogocash.co',
          market: 'VN',
        }),
      ),
    });

    await expect(service.getTree(VN_USER, TH_ACCESS)).rejects.toThrow(
      ADMIN_GEO_OUT_OF_SCOPE,
    );
    expect(find).not.toHaveBeenCalled();
  });

  it('blocks an empty assignment from reading a member tree', async () => {
    const find = jest.fn();
    const service = makeService({
      find,
      findById: jest.fn().mockReturnValue(
        chain({
          _id: TH_USER,
          email: 'th@gogocash.co',
          market: 'TH',
        }),
      ),
    });

    await expect(service.getTree(TH_USER, EMPTY_ACCESS)).rejects.toThrow(
      ForbiddenException,
    );
    expect(find).not.toHaveBeenCalled();
  });
});
