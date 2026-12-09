import { Types } from 'mongoose';
import { BrandService } from './brand.service';
import {
  STORED_MAIN_LINK_SETTER,
  adminOnlyBrandFieldsIn,
  storedBrand,
} from 'src/test-support/stored-brand';
import { MongoBrandReadAdapter } from './brand-read.mongo.adapter';
import { MongoBrandWriteAdapter } from './brand-write.mongo.adapter';
import { MongoBrandRoutesAdapter } from './brand-routes.mongo.adapter';
import { MongoBrandOpsAdapter } from './brand-ops.mongo.adapter';

/*
 * GET /brand/resolve/:slug needs no login. Its `brand` half returned the
 * stored Brand with every field spread, including `main_links[].set_by` (the
 * admin who set the main link) and audit timestamps. These tests read the
 * serialised response, as an anonymous caller would.
 */

function leanQuery<T>(value: T) {
  return {
    lean: jest.fn().mockResolvedValue(value),
    select: jest.fn().mockReturnThis(),
    sort: jest.fn().mockReturnThis(),
  };
}

function serviceWith(brand: unknown, offers: unknown[], routes: unknown[]) {
  const brandModel = { findOne: jest.fn().mockReturnValue(leanQuery(brand)) };
  const offerModel = { find: jest.fn().mockReturnValue(leanQuery(offers)) };
  const brandRouteModel = {
    find: jest.fn().mockReturnValue(leanQuery(routes)),
  };
  const unused = {} as never;
  return new BrandService(
    unused,
    unused,
    unused,
    unused,
    unused,
    unused,
    unused, // ProgrammeRulesService (#3130 slice D)
    undefined, // BrandCategoryResolver
    // #6464 Part 4: the guards read through the port, over the same models.
    new MongoBrandReadAdapter(
      brandModel as never,
      offerModel as never,
      unused,
      brandRouteModel as never,
    ),
    // #6464 Part 5: the brand create and media writes, over the same model.
    new MongoBrandWriteAdapter(brandModel as never),
    // #6464 Part 8: the route write path, over the same models.
    new MongoBrandRoutesAdapter(
      brandRouteModel as never,
      brandModel as never,
      offerModel as never,
    ),
    new MongoBrandOpsAdapter(
      brandModel as never,
      offerModel as never,
      unused,
      unused,
      unused,
      unused,
    ),
  );
}

function storedVariant(brandId: Types.ObjectId) {
  return {
    _id: new Types.ObjectId(),
    offer_id: 42,
    brand_id: brandId,
    offer_name: 'Agoda TH',
    tracking_link: 'https://affiliate.example/track',
    countries: 'Thailand',
    countries_iso: ['TH'],
    disabled: false,
    status: 'approved',
    reviewed_by: 'reviewer@gogocash.co',
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-10-01T00:00:00.000Z'),
    __v: 7,
  };
}

describe('GET /brand/resolve/:slug > public Brand shape', () => {
  const originalPublicBaseUrl = process.env.R2_PUBLIC_BASE_URL;
  const originalExtraOrigins = process.env.R2_TRUSTED_EXTRA_ORIGINS;

  beforeEach(() => {
    delete process.env.R2_PUBLIC_BASE_URL;
    delete process.env.R2_TRUSTED_EXTRA_ORIGINS;
  });

  afterEach(() => {
    if (originalPublicBaseUrl === undefined)
      delete process.env.R2_PUBLIC_BASE_URL;
    else process.env.R2_PUBLIC_BASE_URL = originalPublicBaseUrl;
    if (originalExtraOrigins === undefined)
      delete process.env.R2_TRUSTED_EXTRA_ORIGINS;
    else process.env.R2_TRUSTED_EXTRA_ORIGINS = originalExtraOrigins;
  });

  it('resolveVariant > given a legacy Brand with admin-only fields > then the serialised response carries none of them', async () => {
    const brand = storedBrand();
    const variant = storedVariant(brand._id);
    const service = serviceWith(brand, [variant], []);

    const json = JSON.parse(
      JSON.stringify(await service.resolveVariant('agoda', 'TH')),
    );

    expect(adminOnlyBrandFieldsIn(json)).toEqual([]);
    expect(JSON.stringify(json)).not.toContain(STORED_MAIN_LINK_SETTER);
    expect(JSON.stringify(json)).not.toContain('@gogocash.co');
    expect(json.brand).toEqual(
      expect.objectContaining({
        _id: String(brand._id),
        brand_name: 'Agoda',
        brand_slug: 'agoda',
        logo: brand.logo,
        logo_circle: brand.logo_circle,
        banner: brand.banner,
      }),
    );
    expect(json.variant).toEqual(
      expect.objectContaining({
        _id: String(variant._id),
        offer_id: 42,
      }),
    );
    // #3130: the raw partner link carries no member tag, so it never leaves
    // the server; the app starts a tracked activation instead.
    expect(json.variant).not.toHaveProperty('tracking_link');
    expect(JSON.stringify(json)).not.toContain(
      'https://affiliate.example/track',
    );
  });

  it('resolveVariant > given a route-priority Brand with admin-only fields > then the serialised response carries none of them', async () => {
    const brand = storedBrand({ route_mode: 'route-priority' });
    const variant = storedVariant(brand._id);
    const route = {
      _id: new Types.ObjectId(),
      brand_id: brand._id,
      country: 'Thailand',
      integration_id: variant._id,
      enabled: true,
      priority: 1,
    };
    const service = serviceWith(brand, [variant], [route]);

    const json = JSON.parse(
      JSON.stringify(await service.resolveVariant('agoda', 'TH')),
    );

    expect(adminOnlyBrandFieldsIn(json)).toEqual([]);
    expect(JSON.stringify(json)).not.toContain(STORED_MAIN_LINK_SETTER);
    expect(json.brand).toEqual(
      expect.objectContaining({
        _id: String(brand._id),
        brand_name: 'Agoda',
        brand_slug: 'agoda',
        logo: brand.logo,
      }),
    );
    expect(json.variant).toEqual(
      expect.objectContaining({ _id: String(variant._id), offer_id: 42 }),
    );
  });
});
