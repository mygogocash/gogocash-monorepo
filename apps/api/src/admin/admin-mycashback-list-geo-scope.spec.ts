import { AdminService } from './admin.service';
import { type AdminGeoAccess } from './scope/admin-geo-scope';

const TH_ACCESS: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};

const EMPTY_ACCESS: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: [] },
  countrySet: [],
};

describe('AdminService leftover MyCashback list geo', () => {
  it('returns an empty page for a country token without querying', async () => {
    const service = Object.create(AdminService.prototype) as AdminService;
    const find = jest.fn();
    (service as unknown as Record<string, unknown>)['userMyCashbackModel'] = {
      find,
      countDocuments: jest.fn(),
      aggregate: jest.fn(),
    };

    await expect(
      service.listMyCashbackUsers({ page: 2, limit: 12 }, TH_ACCESS),
    ).resolves.toEqual({
      status: 'success',
      data: [],
      pagination: {
        page: 2,
        limit: 12,
        total: 0,
        totalPages: 0,
      },
    });
    expect(find).not.toHaveBeenCalled();
  });

  it('returns an empty page for an empty country assignment', async () => {
    const service = Object.create(AdminService.prototype) as AdminService;
    const find = jest.fn();
    (service as unknown as Record<string, unknown>)['userMyCashbackModel'] = {
      find,
      countDocuments: jest.fn(),
      aggregate: jest.fn(),
    };

    await expect(
      service.listMyCashbackUsers({}, EMPTY_ACCESS),
    ).resolves.toMatchObject({
      data: [],
      pagination: { total: 0, totalPages: 0 },
    });
    expect(find).not.toHaveBeenCalled();
  });
});
