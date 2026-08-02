import { CatalogService } from './catalog.service';

function brandListQuery(value: unknown) {
  const query = {
    sort: jest.fn(),
    limit: jest.fn(),
    lean: jest.fn(),
    exec: jest.fn().mockResolvedValue(value),
  };
  query.sort.mockReturnValue(query);
  query.limit.mockReturnValue(query);
  query.lean.mockReturnValue(query);
  return query;
}

describe('CatalogService Brand presentation', () => {
  it('projects admin shop media through the GoGo-owned R2 boundary', async () => {
    const brandModel = {
      find: jest.fn().mockReturnValue(
        brandListQuery([
          {
            _id: 'brand-1',
            brand_name: 'Acme',
            logo: 'https://partner.example/logo.png',
            banner: 'https://partner.example/banner.png',
          },
        ]),
      ),
    };
    const service = new CatalogService(
      {} as never,
      {} as never,
      brandModel as never,
    );

    const shops = await service.listAdminShops();

    expect(shops).toEqual([
      expect.objectContaining({
        _id: 'brand-1',
        logo: '',
        banner: '',
      }),
    ]);
  });

  it('projects the admin shop-update response through the same media boundary', async () => {
    const brandModel = {
      findByIdAndUpdate: jest.fn().mockReturnValue({
        lean: jest.fn().mockReturnValue({
          exec: jest.fn().mockResolvedValue({
            _id: 'brand-1',
            brand_name: 'Acme',
            logo: 'https://partner.example/logo.png',
          }),
        }),
      }),
    };
    const service = new CatalogService(
      {} as never,
      {} as never,
      brandModel as never,
    );

    const shop = await service.updateShop('507f1f77bcf86cd799439011', {
      shop_visible: true,
    });

    expect(shop).toEqual(expect.objectContaining({ _id: 'brand-1', logo: '' }));
  });
});
