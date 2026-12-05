import { HQ_ACCESS, HQ_SCOPE, SEA_ADMIN_REGION } from './admin-geo-scope';
import { AdminScopeService } from './admin-scope.service';
import { MongoAdminScopeAdapter } from './admin-scope.mongo.adapter';

describe('AdminScopeService', () => {
  function makeService(
    regions: Array<{ slug: string; label: string; countryCodes: string[] }> = [
      SEA_ADMIN_REGION,
    ],
  ) {
    const regionModel = {
      updateOne: jest
        .fn()
        .mockReturnValue({ exec: jest.fn().mockResolvedValue({}) }),
      find: jest.fn().mockReturnValue({
        sort: jest.fn().mockReturnValue({
          lean: jest.fn().mockReturnValue({
            exec: jest.fn().mockResolvedValue(regions),
          }),
        }),
      }),
    };
    const userAdminModel = {
      findById: jest.fn().mockReturnValue({
        lean: jest.fn().mockReturnValue({
          exec: jest.fn().mockResolvedValue({
            scope: { kind: 'country', countryCodes: ['TH'] },
          }),
        }),
      }),
    };
    const service = new AdminScopeService(
      new MongoAdminScopeAdapter(regionModel as never, userAdminModel as never),
    );
    return { service, regionModel, userAdminModel };
  }

  it('seeds the SEA region on boot', async () => {
    const { service, regionModel } = makeService();
    await service.onModuleInit();
    expect(regionModel.updateOne).toHaveBeenCalledWith(
      { slug: 'sea' },
      {
        $setOnInsert: {
          slug: 'sea',
          label: 'Southeast Asia',
          countryCodes: ['TH', 'VN', 'PH', 'LA'],
        },
      },
      { upsert: true },
    );
  });

  it('resolves a request that already carries scope without another user read', async () => {
    const { service, userAdminModel } = makeService();
    const access = await service.resolveFromRequest({
      user: { sub: 'abc', scope: { kind: 'country', countryCodes: ['VN'] } },
    });
    expect(access.countrySet).toEqual(['VN']);
    expect(userAdminModel.findById).not.toHaveBeenCalled();
  });

  it('loads the stored user when the token has no scope field', async () => {
    const { service, userAdminModel } = makeService();
    const access = await service.resolveFromRequest({
      user: { sub: '507f1f77bcf86cd799439011' },
    });
    expect(userAdminModel.findById).toHaveBeenCalled();
    expect(access.countrySet).toEqual(['TH']);
  });

  it('presents HQ on a legacy user with no scope', async () => {
    const { service } = makeService();
    const presented = await service.presentUser({ email: 'hq@gogocash.co' });
    expect(presented).toEqual(
      expect.objectContaining({
        email: 'hq@gogocash.co',
        scope: HQ_SCOPE,
        countrySet: 'all',
      }),
    );
  });

  it('returns HQ when the request has no user', async () => {
    const { service } = makeService();
    await expect(service.resolveFromRequest({})).resolves.toEqual(HQ_ACCESS);
  });
});
