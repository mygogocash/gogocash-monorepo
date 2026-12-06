import { MongoBrandReadAdapter } from '../brand/brand-read.mongo.adapter';
import { MongoBrandWriteAdapter } from '../brand/brand-write.mongo.adapter';
import { MongoCatalogBannersAdapter } from './catalog-banners.mongo.adapter';
import { MongoCatalogProductsAdapter } from './catalog-products.mongo.adapter';
import { CatalogService } from './catalog.service';
import {
  internalMediaFieldsIn,
  storedMediaAsset,
} from '../test-support/stored-media-asset';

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
            shop_slug: 'acme',
            logo: 'https://partner.example/logo.png',
            banner: 'https://partner.example/banner.png',
          },
        ]),
      ),
    };
    const service = new CatalogService(
      {} as never,
      {} as never,
      new MongoBrandReadAdapter(
        brandModel as never,
        undefined as never,
        undefined as never,
        undefined as never,
      ),
      new MongoBrandWriteAdapter(brandModel as never),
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

  // Follow-up to #2842: public shop cards spread each stored Brand asset
  // whole, so R2 storage and owner fields (owner_attempt_token included)
  // reached anonymous callers.
  describe('given Brand media assets as stored', () => {
    const logo = 'https://media.gogocash.co/brands/acme.webp';
    const cover = 'https://media.gogocash.co/brand-banners/acme.webp';

    function serviceWithStoredShop() {
      const brandModel = {
        find: jest.fn().mockReturnValue(
          brandListQuery([
            {
              _id: 'brand-1',
              brand_name: 'Acme',
              brand_slug: 'acme',
              shop_slug: 'acme',
              logo,
              logo_asset: storedMediaAsset(logo),
              banner: cover,
              banner_asset: storedMediaAsset(cover),
            },
          ]),
        ),
      };
      const emptyModel = { find: jest.fn(() => brandListQuery([])) };
      return new CatalogService(
        new MongoCatalogBannersAdapter(emptyModel as never),
        new MongoCatalogProductsAdapter(emptyModel as never),
        new MongoBrandReadAdapter(
          brandModel as never,
          undefined as never,
          undefined as never,
          undefined as never,
        ),
        new MongoBrandWriteAdapter(brandModel as never),
      );
    }

    function expectAppFields(shop: unknown) {
      expect(shop).toMatchObject({
        _id: 'brand-1',
        brand_name: 'Acme',
        logo,
        banner: cover,
        logo_asset: { url: logo, content_type: 'image/webp' },
        banner_asset: { url: cover, content_type: 'image/webp' },
      });
    }

    it('GET /catalog/shops > then the serialised list has no storage, owner or token field and keeps the app fields', async () => {
      const shops = await serviceWithStoredShop().listPublishedShops();

      expect(internalMediaFieldsIn(shops)).toEqual([]);
      expectAppFields(shops[0]);
    });

    it('GET /catalog/home > then the serialised shops have no storage, owner or token field and keep the app fields', async () => {
      const home = await serviceWithStoredShop().getHome({});

      expect(internalMediaFieldsIn(home)).toEqual([]);
      expectAppFields(home.shops[0]);
    });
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
      new MongoBrandReadAdapter(
        brandModel as never,
        undefined as never,
        undefined as never,
        undefined as never,
      ),
      new MongoBrandWriteAdapter(brandModel as never),
    );

    const shop = await service.updateShop('507f1f77bcf86cd799439011', {
      shop_visible: true,
    });

    expect(shop).toEqual(expect.objectContaining({ _id: 'brand-1', logo: '' }));
  });
});
