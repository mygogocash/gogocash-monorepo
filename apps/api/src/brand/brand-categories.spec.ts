import {
  BadRequestException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Types } from 'mongoose';
import { ADMIN_V2_UNKNOWN_CATEGORY_MESSAGE } from '@gogocash/contracts';

import { BrandService } from './brand.service';

/*
 * #4365 (BE-26): Create brand takes categories from the category list
 * (`GET /offer/admin/category/list`: active and legacy categories), by name
 * in any case or by id, and stores each as the list names it. An unknown one
 * is refused with "Pick a category from the list." before anything is
 * written. A brand save keeps the categories the brand already has, so the
 * classic form, which sends them all back, still saves a brand with an old
 * free-text category.
 */

const SHOPPING_ID = new Types.ObjectId();
const TRAVEL_ID = new Types.ObjectId();
const ACTIVE_CATEGORIES = [
  { _id: SHOPPING_ID, name: 'Shopping' },
  { _id: TRAVEL_ID, name: 'Travel & Hotels' },
];

function harness(
  options: {
    categories?: Array<{ _id: Types.ObjectId; name: string }> | null;
    stored?: Record<string, unknown>;
  } = {},
) {
  const brandId = new Types.ObjectId();
  const lean = (value: unknown) => ({
    lean: jest.fn().mockResolvedValue(value),
  });
  const brandModel = {
    // Slug availability: nothing holds the slug.
    findOne: jest.fn(() => lean(null)),
    findById: jest.fn(() =>
      lean({ _id: brandId, brand_name: 'Acme', ...(options.stored ?? {}) }),
    ),
    create: jest.fn(async (payload: Record<string, unknown>) => ({
      _id: brandId,
      ...payload,
    })),
    findByIdAndUpdate: jest.fn(
      async (_id: unknown, update: { $set: Record<string, unknown> }) => ({
        _id: brandId,
        brand_name: 'Acme',
        ...update.$set,
      }),
    ),
  };
  const categoryQuery = {
    select: jest.fn().mockReturnThis(),
    maxTimeMS: jest.fn().mockReturnThis(),
    lean: jest.fn().mockReturnThis(),
    exec: jest.fn().mockResolvedValue(ACTIVE_CATEGORIES),
  };
  const categoryModel = { find: jest.fn().mockReturnValue(categoryQuery) };
  const categoryIntegrity = {
    withNormalWrite: jest.fn(({ legacy }: { legacy: () => Promise<unknown> }) =>
      legacy(),
    ),
  };
  const adminActivity = { append: jest.fn().mockResolvedValue(undefined) };
  const offerModel = { updateMany: jest.fn() };
  const unused = {} as never;
  const service = new BrandService(
    brandModel as never,
    offerModel as never,
    unused, // BrandRoute
    unused, // AffiliateProductImport
    unused, // CatalogProduct
    unused, // FeeRate
    unused, // CatalogService
    categoryIntegrity as never,
    unused, // PolicyMediaAssetRegistryService
    unused, // PolicyMediaWriteService
    adminActivity as never,
    unused, // AffiliateProviderRegistry
    unused, // BrandGrouping
    unused, // ProgrammeRulesService
    undefined, // BrandTermsVersion
    options.categories === null ? undefined : (categoryModel as never),
  );
  return { service, brandModel, categoryModel, brandId };
}

const ACTOR = { id: 'admin-1', label: 'ops@gogocash.co' };

describe('Create brand categories come from the category list (#4365)', () => {
  it('stores each category as the list names it, by name in any case or by id', async () => {
    const { service, brandModel, categoryModel } = harness();

    await service.createWithMedia(
      {
        brand_name: 'Acme',
        categories: ['  shopping ', String(TRAVEL_ID)],
      },
      {},
      undefined,
      ACTOR,
    );

    expect(brandModel.create).toHaveBeenCalledTimes(1);
    expect(brandModel.create.mock.calls[0][0]).toMatchObject({
      categories: ['Shopping', 'Travel & Hotels'],
    });
    // Only the categories the admin list shows: active, or legacy rows
    // written before the lifecycle field.
    expect(categoryModel.find).toHaveBeenCalledWith({
      $or: [
        { lifecycle_status: 'active' },
        { lifecycle_status: { $exists: false } },
      ],
    });
  });

  it('drops a repeat and a blank entry', async () => {
    const { service, brandModel } = harness();

    await service.create(
      {
        brand_name: 'Acme',
        categories: ['Shopping', '', 'SHOPPING', String(SHOPPING_ID)],
      },
      undefined,
      ACTOR,
    );

    expect(brandModel.create.mock.calls[0][0]).toMatchObject({
      categories: ['Shopping'],
    });
  });

  it('refuses an unknown category with the list message and writes nothing', async () => {
    const { service, brandModel } = harness();

    const attempt = service.create(
      { brand_name: 'Acme', categories: ['Shopping', 'Gadgets'] },
      undefined,
      ACTOR,
    );

    await expect(attempt).rejects.toThrow(BadRequestException);
    await expect(attempt).rejects.toThrow(ADMIN_V2_UNKNOWN_CATEGORY_MESSAGE);
    expect(brandModel.create).not.toHaveBeenCalled();
  });

  it('does not read the list when no category is sent', async () => {
    const { service, brandModel, categoryModel } = harness();

    await service.create({ brand_name: 'Acme' }, undefined, ACTOR);

    expect(categoryModel.find).not.toHaveBeenCalled();
    expect(brandModel.create).toHaveBeenCalledTimes(1);
  });

  it('fails closed when the category list cannot be read', async () => {
    const { service, brandModel } = harness({ categories: null });

    await expect(
      service.create(
        { brand_name: 'Acme', categories: ['Shopping'] },
        undefined,
        ACTOR,
      ),
    ).rejects.toThrow(ServiceUnavailableException);
    expect(brandModel.create).not.toHaveBeenCalled();
  });

  it('a brand save keeps a category the brand already has, and checks only the new ones', async () => {
    const { service, brandModel, brandId } = harness({
      stored: { categories: ['Old free text'] },
    });

    await service.update(
      String(brandId),
      { categories: ['old free text', 'travel & hotels'] },
      undefined,
      ACTOR,
    );

    const [, update] = brandModel.findByIdAndUpdate.mock.calls[0] as [
      unknown,
      { $set: Record<string, unknown> },
    ];
    expect(update.$set.categories).toEqual([
      'Old free text',
      'Travel & Hotels',
    ]);
  });

  it('a brand save refuses a new unknown category and writes nothing', async () => {
    const { service, brandModel, brandId } = harness({
      stored: { categories: ['Shopping'] },
    });

    await expect(
      service.update(
        String(brandId),
        { categories: ['Shopping', 'Gadgets'] },
        undefined,
        ACTOR,
      ),
    ).rejects.toThrow(ADMIN_V2_UNKNOWN_CATEGORY_MESSAGE);
    expect(brandModel.findByIdAndUpdate).not.toHaveBeenCalled();
  });
});
