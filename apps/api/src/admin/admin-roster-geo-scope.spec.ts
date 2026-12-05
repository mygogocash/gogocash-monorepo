import { AdminService } from './admin.service';
import { MongoAdminAccountsAdapter } from './user-admin/admin-accounts.mongo.adapter';
import type { AdminGeoAccess } from './scope/admin-geo-scope';

const TH_ACCESS: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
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
  };
  query.lean.mockReturnValue(query);
  query.limit.mockReturnValue(query);
  query.select.mockReturnValue(query);
  query.skip.mockReturnValue(query);
  return query;
}

function makeService(userAdminModel: {
  countDocuments?: jest.Mock;
  find?: jest.Mock;
}) {
  return new AdminService(
    // #6402 Part 19: the roster reads go through the accounts port.
    new MongoAdminAccountsAdapter(userAdminModel as never),
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never, // ProgrammeRulesService (#3130 slice D)
  );
}

describe('AdminService leftover admin-account roster geo', () => {
  it('does not query the worldwide admin roster for an empty assignment', async () => {
    const find = jest.fn();
    const service = makeService({ find });

    await expect(
      service.findAll(1, 10, undefined, EMPTY_ACCESS),
    ).resolves.toEqual({
      data: [],
      pagination: { page: 1, limit: 10, total: 0, totalPages: 0 },
    });
    expect(find).not.toHaveBeenCalled();
  });

  it('scopes the roster to HQ, overlapping country teams, and SEA region leads', async () => {
    const findQuery = chain([
      {
        _id: 'th-admin',
        email: 'th@gogocash.co',
        scope: { kind: 'country', countryCodes: ['TH'] },
      },
    ]);
    const find = jest.fn().mockReturnValue(findQuery);
    const countDocuments = jest.fn().mockReturnValue(chain(1));
    const service = makeService({ countDocuments, find });

    const result = await service.findAll(1, 10, undefined, TH_ACCESS);

    expect(find).toHaveBeenCalledWith({
      $or: [
        { 'scope.kind': { $exists: false } },
        { 'scope.kind': { $nin: ['region', 'country'] } },
        {
          'scope.kind': 'country',
          'scope.countryCodes': { $in: ['TH'] },
        },
        {
          'scope.kind': 'region',
          'scope.regionIds': { $in: ['sea'] },
        },
      ],
    });
    expect(result.data).toEqual([
      expect.objectContaining({
        email: 'th@gogocash.co',
        countrySet: ['TH'],
        scope: { kind: 'country', countryCodes: ['TH'] },
      }),
    ]);
  });

  it('combines search with the roster scope via $and', async () => {
    const find = jest.fn().mockReturnValue(chain([]));
    const countDocuments = jest.fn().mockReturnValue(chain(0));
    const service = makeService({ countDocuments, find });

    await service.findAll(1, 10, 'alice', TH_ACCESS);

    expect(find).toHaveBeenCalledWith({
      $and: [
        {
          $or: [
            { username: { $regex: 'alice', $options: 'i' } },
            { email: { $regex: 'alice', $options: 'i' } },
          ],
        },
        {
          $or: [
            { 'scope.kind': { $exists: false } },
            { 'scope.kind': { $nin: ['region', 'country'] } },
            {
              'scope.kind': 'country',
              'scope.countryCodes': { $in: ['TH'] },
            },
            {
              'scope.kind': 'region',
              'scope.regionIds': { $in: ['sea'] },
            },
          ],
        },
      ],
    });
  });
});
