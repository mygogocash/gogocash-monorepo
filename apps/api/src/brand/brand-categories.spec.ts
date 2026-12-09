import {
  BadRequestException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Types } from 'mongoose';
import { ADMIN_V2_UNKNOWN_CATEGORY_MESSAGE } from '@gogocash/contracts';

import { BrandService } from './brand.service';
import { BrandCategoryResolver } from './brand-category-resolver';
import { MongoBrandCategoryListAdapter } from './brand-category-list.mongo.adapter';
import { MongoBrandReadAdapter } from './brand-read.mongo.adapter';
import { MongoBrandWriteAdapter } from './brand-write.mongo.adapter';
import { MongoBrandRoutesAdapter } from './brand-routes.mongo.adapter';
import { MongoBrandOpsAdapter } from './brand-ops.mongo.adapter';
import { openTransactionSession } from './testing/open-transaction-session';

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
    /** The category list read rejects (a timeout or a lost connection). */
    categoriesReadFails?: boolean;
  } = {},
) {
  const brandId = new Types.ObjectId();
  const lean = (value: unknown) => {
    const query = {
      session: jest.fn(() => query),
      lean: jest.fn().mockResolvedValue(value),
    };
    return query;
  };
  const brandModel = {
    // Slug availability: nothing holds the slug.
    findOne: jest.fn(() => lean(null)),
    findById: jest.fn(() =>
      lean({ _id: brandId, brand_name: 'Acme', ...(options.stored ?? {}) }),
    ),
    // `create(doc)` on the plain path; `create([doc], { session })` inside
    // the media write's transaction.
    create: jest.fn(async (payload: unknown) =>
      Array.isArray(payload)
        ? payload.map((doc: Record<string, unknown>) => ({ ...doc }))
        : { _id: brandId, ...(payload as Record<string, unknown>) },
    ),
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
    exec: options.categoriesReadFails
      ? jest.fn().mockRejectedValue(new Error('operation exceeded time limit'))
      : jest.fn().mockResolvedValue(ACTIVE_CATEGORIES),
  };
  const categoryModel = { find: jest.fn().mockReturnValue(categoryQuery) };
  const categoryIntegrity = {
    withNormalWrite: jest.fn(({ legacy }: { legacy: () => Promise<unknown> }) =>
      legacy(),
    ),
  };
  const adminActivity = { append: jest.fn().mockResolvedValue(undefined) };
  const offerModel = { updateMany: jest.fn() };
  // The durable media write: uploads the files, then runs `commit` in its
  // transaction with the stored assets.
  const session = openTransactionSession({ id: 'media-write-session' });
  const policyMediaWrite = {
    execute: jest.fn(
      async (input: {
        commit: (assets: unknown, session: unknown) => Promise<unknown>;
      }) =>
        input.commit(
          {
            logo: {
              url: 'https://cdn.example/brands/logo.png',
              key: 'brands/logo.png',
            },
          },
          session,
        ),
    ),
  };
  const unused = {} as never;
  const service = new BrandService(
    unused, // CatalogService
    categoryIntegrity as never,
    unused, // PolicyMediaAssetRegistryService
    policyMediaWrite as never,
    adminActivity as never,
    unused, // AffiliateProviderRegistry
    unused, // ProgrammeRulesService
    // No provider: the service's own resolver has no category model.
    options.categories === null
      ? undefined
      : new BrandCategoryResolver(
          new MongoBrandCategoryListAdapter(categoryModel as never),
        ),
    // #6464 Part 4: the guards read through the port, over the same models.
    new MongoBrandReadAdapter(
      brandModel as never,
      offerModel as never,
      unused, // FeeRate
      unused, // BrandRoute
    ),
    // #6464 Part 5: the brand create and media writes, over the same model.
    new MongoBrandWriteAdapter(brandModel as never),
    // #6464 Part 8: the route write path, over the same models.
    new MongoBrandRoutesAdapter(
      unused, // BrandRoute
      brandModel as never,
      offerModel as never,
    ),
    new MongoBrandOpsAdapter(
      brandModel as never,
      offerModel as never,
      unused, // AffiliateProductImport
      unused, // CatalogProduct
      unused, // FeeRate
      unused, // BrandGrouping
    ),
  );
  return {
    service,
    brandModel,
    categoryModel,
    categoryQuery,
    brandId,
    policyMediaWrite,
  };
}

/** The square logo the classic Create Brand form always sends. */
const LOGO = {
  fieldname: 'logo',
  originalname: 'logo.png',
  mimetype: 'image/png',
  size: 1,
  buffer: Buffer.from('x'),
} as Express.Multer.File;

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

  // Review round 1, finding 2: the classic form always sends a logo, so it
  // always takes the upload branch of createWithMedia.
  it('on the upload path the classic form takes, stores each category as the list names it', async () => {
    const { service, brandModel, policyMediaWrite } = harness();

    await service.createWithMedia(
      {
        brand_name: 'Acme',
        categories: ['  shopping ', String(TRAVEL_ID)],
      },
      { logo: [LOGO] },
      undefined,
      ACTOR,
    );

    expect(policyMediaWrite.execute).toHaveBeenCalledTimes(1);
    expect(brandModel.create).toHaveBeenCalledTimes(1);
    const [docs] = brandModel.create.mock.calls[0] as unknown as [
      Array<Record<string, unknown>>,
    ];
    expect(docs).toHaveLength(1);
    expect(docs[0]).toMatchObject({
      brand_name: 'Acme',
      categories: ['Shopping', 'Travel & Hotels'],
      logo: 'https://cdn.example/brands/logo.png',
    });
  });

  it('on the upload path, refuses an unknown category before any upload or write', async () => {
    const { service, brandModel, policyMediaWrite } = harness();

    const attempt = service.createWithMedia(
      { brand_name: 'Acme', categories: ['Shopping', 'Gadgets'] },
      { logo: [LOGO] },
      undefined,
      ACTOR,
    );

    await expect(attempt).rejects.toThrow(BadRequestException);
    await expect(attempt).rejects.toThrow(ADMIN_V2_UNKNOWN_CATEGORY_MESSAGE);
    expect(policyMediaWrite.execute).not.toHaveBeenCalled();
    expect(brandModel.create).not.toHaveBeenCalled();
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

  // Review round 4, finding L1 (mutant R4-24): the list is read only for a
  // category the brand does not have yet. A save with none to look up never
  // waits on the list, so it still works while the list cannot be read.
  it('creates a brand with an empty category list without reading the list, even while it cannot be read', async () => {
    const { service, brandModel, categoryModel } = harness({
      categoriesReadFails: true,
    });

    await service.create(
      { brand_name: 'Acme', categories: ['', '  '] },
      undefined,
      ACTOR,
    );

    expect(categoryModel.find).not.toHaveBeenCalled();
    expect(brandModel.create).toHaveBeenCalledTimes(1);
    expect(brandModel.create.mock.calls[0][0]).toMatchObject({
      categories: [],
    });
  });

  it('saves a brand that sends back only its own categories without reading the list, even while it cannot be read', async () => {
    const { service, brandModel, categoryModel, brandId } = harness({
      categoriesReadFails: true,
      stored: { categories: ['Old free text', 'Shopping'] },
    });

    await service.update(
      String(brandId),
      { categories: [' old free text', 'SHOPPING'] },
      undefined,
      ACTOR,
    );

    expect(categoryModel.find).not.toHaveBeenCalled();
    const [, update] = brandModel.findByIdAndUpdate.mock.calls[0] as [
      unknown,
      { $set: Record<string, unknown> },
    ];
    expect(update.$set.categories).toEqual(['Old free text', 'Shopping']);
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

  // Review round 2, finding L2: a failed or slow read is the defined 503,
  // not a generic 500.
  it.each([['create'], ['createWithMedia'], ['update']] as const)(
    '%s answers 503 with the category list words when the list read fails, and writes nothing',
    async (path) => {
      const { service, brandModel, categoryModel, brandId, policyMediaWrite } =
        harness({ categoriesReadFails: true });

      const attempt =
        path === 'create'
          ? service.create(
              { brand_name: 'Acme', categories: ['Shopping'] },
              undefined,
              ACTOR,
            )
          : path === 'createWithMedia'
            ? service.createWithMedia(
                { brand_name: 'Acme', categories: ['Shopping'] },
                { logo: [LOGO] },
                undefined,
                ACTOR,
              )
            : service.update(
                String(brandId),
                { categories: ['Shopping'] },
                undefined,
                ACTOR,
              );

      const failure = await attempt.catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(ServiceUnavailableException);
      expect(failure).toMatchObject({
        message: 'The category list cannot be read right now. Try again.',
      });
      expect(categoryModel.find).toHaveBeenCalledTimes(1);
      expect(brandModel.create).not.toHaveBeenCalled();
      expect(brandModel.findByIdAndUpdate).not.toHaveBeenCalled();
      expect(policyMediaWrite.execute).not.toHaveBeenCalled();
    },
  );

  // Review round 3, finding L1 (mutant R3-16): the list read is bounded, so
  // a slow read ends as the 503 above instead of holding the save open.
  it('bounds the category list read to at most 5 seconds, set before it runs', async () => {
    const { service, categoryQuery } = harness();

    await service.create(
      { brand_name: 'Acme', categories: ['Shopping'] },
      undefined,
      ACTOR,
    );

    expect(categoryQuery.maxTimeMS).toHaveBeenCalledTimes(1);
    const [bound] = categoryQuery.maxTimeMS.mock.calls[0] as [number];
    expect(bound).toBeGreaterThan(0);
    expect(bound).toBeLessThanOrEqual(5_000);
    expect(categoryQuery.maxTimeMS.mock.invocationCallOrder[0]).toBeLessThan(
      categoryQuery.exec.mock.invocationCallOrder[0],
    );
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
