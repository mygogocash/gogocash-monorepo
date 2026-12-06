import {
  ADMIN_V2_CATALOG_PRODUCT_CHANGED_CODE,
  ADMIN_V2_CATALOG_PRODUCT_CHANGED_MESSAGE,
  ADMIN_V2_CATALOG_VARIANT_HELD_MESSAGE,
  type AdminV2CatalogProductStockSave,
} from '@gogocash/contracts';
import { BadRequestException, ConflictException } from '@nestjs/common';
import { Types } from 'mongoose';

import { MongoBrandReadAdapter } from '../brand/brand-read.mongo.adapter';
import { MongoBrandWriteAdapter } from '../brand/brand-write.mongo.adapter';
import { MongoCatalogProductsAdapter } from './catalog-products.mongo.adapter';
import { CatalogService } from './catalog.service';
import type { UpdateCatalogProductDto } from './dto/catalog.dto';

/*
 * #4369: page 69 (Inventory) saves stock through PUT
 * /admin/catalog/products/:id with the updatedAt it read as
 * expected_updated_at (the #4380 contract). A save made against an older
 * version is refused with 409 CATALOG_PRODUCT_CHANGED and the stock as it is
 * now, and the check rides in the write itself, so two saves from one
 * version never both land.
 */

const PRODUCT_ID = new Types.ObjectId('64b7f5f6f1f1f1f1f1f1f101');
const BRAND_ID = new Types.ObjectId('64b7f5f6f1f1f1f1f1f1f1b1');
const LOADED = '2026-10-30T01:00:00.000Z';
const ADMIN = { userId: 'admin-1', email: 'ops@gogocash.co' };

type StoredProduct = {
  _id: Types.ObjectId;
  brand_id: Types.ObjectId;
  title: string;
  inventory_quantity: number;
  reserved_quantity: number;
  variants: Array<{
    sku: string;
    title?: string;
    attributes?: Record<string, string>;
    price_amount?: number;
    currency?: string;
    inventory_quantity: number;
    reserved_quantity: number;
    active: boolean;
    image_url?: string;
  }>;
  createdAt: Date;
  updatedAt: Date;
};

function copyOf(doc: StoredProduct): StoredProduct {
  return {
    ...doc,
    variants: doc.variants.map((variant) => ({ ...variant })),
    createdAt: new Date(doc.createdAt),
    updatedAt: new Date(doc.updatedAt),
  };
}

/**
 * The stored product behind the save, shaped the way Mongoose hands it over:
 * lean documents with Date timestamps, and every update that matches moves
 * updatedAt on (the schema keeps timestamps). A filter's updatedAt is compared
 * as an instant, as Mongoose casts it to a Date. Each exec() reads or writes
 * when it is called, as one MongoDB operation does, and resolves on a later
 * turn, so two saves interleave.
 */
function storedProduct() {
  let doc: StoredProduct = {
    _id: PRODUCT_ID,
    brand_id: BRAND_ID,
    title: 'Tee',
    inventory_quantity: 5,
    reserved_quantity: 2,
    variants: [
      {
        sku: 'TEE-L',
        title: 'Large',
        attributes: { size: 'L' },
        price_amount: 90,
        currency: 'THB',
        inventory_quantity: 3,
        reserved_quantity: 1,
        active: false,
        image_url: 'https://cdn.example/tee-l.png',
      },
      {
        sku: 'TEE-S',
        title: 'Small',
        attributes: { size: 'S' },
        price_amount: 80,
        currency: 'THB',
        inventory_quantity: 2,
        reserved_quantity: 0,
        active: true,
      },
    ],
    createdAt: new Date('2026-10-01T00:00:00.000Z'),
    updatedAt: new Date(LOADED),
  };
  const later = <T>(value: T) =>
    new Promise<T>((resolve) => setImmediate(() => resolve(value)));
  const query = (run: () => StoredProduct | null) => ({
    lean: () => ({ exec: () => later(run()) }),
  });
  const isProduct = (id: unknown) => String(id) === String(doc._id);
  const update = (
    filter: Record<string, unknown>,
    change: Record<string, unknown>,
  ) =>
    query(() => {
      if (!isProduct(filter._id)) return null;
      if (
        filter.updatedAt !== undefined &&
        new Date(filter.updatedAt as string | Date).getTime() !==
          doc.updatedAt.getTime()
      ) {
        return null;
      }
      if (Object.keys(change).join() !== '$set') {
        throw new Error('the fake applies $set only');
      }
      doc = {
        ...copyOf(doc),
        ...(change.$set as Partial<StoredProduct>),
        updatedAt: new Date(doc.updatedAt.getTime() + 1000),
      };
      return copyOf(doc);
    });
  const model = {
    findById: jest.fn((id: unknown) =>
      query(() => (isProduct(id) ? copyOf(doc) : null)),
    ),
    findOneAndUpdate: jest.fn(
      (
        filter: Record<string, unknown>,
        change: Record<string, unknown>,
        _options?: unknown,
      ) => update(filter, change),
    ),
    // Mongoose's shorthand for findOneAndUpdate({ _id: id }, ...).
    findByIdAndUpdate: jest.fn(
      (id: unknown, change: Record<string, unknown>, _options?: unknown) =>
        update({ _id: id }, change),
    ),
  };
  return { model, now: () => copyOf(doc) };
}

function serviceFor() {
  const stored = storedProduct();
  const adminActivity = { append: jest.fn().mockResolvedValue(undefined) };
  const brandModel = {
    findById: jest.fn(() => ({
      lean: () => ({
        exec: () => Promise.resolve({ _id: BRAND_ID, is_global: true }),
      }),
    })),
  };
  const service = new CatalogService(
    {} as never,
    new MongoCatalogProductsAdapter(stored.model as never),
    new MongoBrandReadAdapter(
      brandModel as never,
      undefined as never,
      undefined as never,
      undefined as never,
    ),
    new MongoBrandWriteAdapter(brandModel as never),
    adminActivity as never,
  );
  const save = (body: AdminV2CatalogProductStockSave) =>
    service.updateProduct(
      String(PRODUCT_ID),
      body as UpdateCatalogProductDto,
      ADMIN,
    );
  return { stored, adminActivity, save };
}

describe('CatalogService.updateProduct, stale stock save (#4369)', () => {
  it('two saves from one version > the first lands, the second gets 409 CATALOG_PRODUCT_CHANGED with the stock the first saved', async () => {
    const { stored, adminActivity, save } = serviceFor();

    const first = await save({
      inventory_quantity: 9,
      expected_updated_at: LOADED,
    });
    const second = await save({
      inventory_quantity: 4,
      expected_updated_at: LOADED,
    }).then(
      () => 'landed',
      (error: unknown) => error,
    );

    expect(first.inventory_quantity).toBe(9);
    expect(second).toBeInstanceOf(ConflictException);
    expect((second as ConflictException).getResponse()).toEqual({
      code: ADMIN_V2_CATALOG_PRODUCT_CHANGED_CODE,
      message: ADMIN_V2_CATALOG_PRODUCT_CHANGED_MESSAGE,
      current_stock: {
        inventory_quantity: 9,
        variants: { 'TEE-L': 3, 'TEE-S': 2 },
        updated_at: stored.now().updatedAt.toISOString(),
      },
    });
    expect(stored.now().inventory_quantity).toBe(9);
    // One event for the save that landed, none for the refused one.
    expect(adminActivity.append).toHaveBeenCalledTimes(1);
  });

  it('two saves at once from one version > exactly one lands, and the other is told the stock it saved', async () => {
    const { stored, save } = serviceFor();

    const results = await Promise.allSettled([
      save({ inventory_quantity: 9, expected_updated_at: LOADED }),
      save({ inventory_quantity: 4, expected_updated_at: LOADED }),
    ]);

    const refused = results.filter(
      (result): result is PromiseRejectedResult => result.status === 'rejected',
    );
    expect(
      results.filter((result) => result.status === 'fulfilled'),
    ).toHaveLength(1);
    expect(refused).toHaveLength(1);
    const kept = stored.now().inventory_quantity;
    expect([9, 4]).toContain(kept);
    expect(refused[0].reason).toBeInstanceOf(ConflictException);
    expect(
      (refused[0].reason as ConflictException).getResponse(),
    ).toMatchObject({
      code: ADMIN_V2_CATALOG_PRODUCT_CHANGED_CODE,
      current_stock: { inventory_quantity: kept },
    });
  });

  it('the version rides in the one findOneAndUpdate that saves, and is never stored', async () => {
    const { stored, save } = serviceFor();

    await save({ inventory_quantity: 9, expected_updated_at: LOADED });

    expect(stored.model.findByIdAndUpdate).not.toHaveBeenCalled();
    expect(stored.model.findOneAndUpdate).toHaveBeenCalledTimes(1);
    expect(stored.model.findOneAndUpdate).toHaveBeenCalledWith(
      { _id: PRODUCT_ID, updatedAt: new Date(LOADED) },
      { $set: { updated_by: 'ops@gogocash.co', inventory_quantity: 9 } },
      { returnDocument: 'after' },
    );
  });

  it('a version that is not a date > 400, and nothing is read or written', async () => {
    const { stored, save } = serviceFor();

    await expect(
      save({ inventory_quantity: 9, expected_updated_at: 'yesterday' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(stored.model.findById).not.toHaveBeenCalled();
    expect(stored.now().inventory_quantity).toBe(5);
  });

  it('a save with no version lands as before, even after the version moved, with one catalog.product.updated event', async () => {
    const { stored, adminActivity, save } = serviceFor();
    await save({ inventory_quantity: 9, expected_updated_at: LOADED });
    adminActivity.append.mockClear();

    const saved = await save({ inventory_quantity: 7 });

    expect(saved.inventory_quantity).toBe(7);
    expect(stored.now().inventory_quantity).toBe(7);
    expect(adminActivity.append).toHaveBeenCalledTimes(1);
    expect(adminActivity.append).toHaveBeenCalledWith(
      expect.objectContaining({
        actor_id: 'admin-1',
        actor_label: 'ops@gogocash.co',
        action: 'catalog.product.updated',
        entity_type: 'catalog_product',
        entity_id: String(PRODUCT_ID),
        summary: 'Updated catalog product',
      }),
    );
  });

  it('a null version is 400 and changes nothing (#4369 pins)', async () => {
    const { stored, adminActivity, save } = serviceFor();

    await expect(
      save({
        inventory_quantity: 9,
        expected_updated_at: null,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(stored.model.findById).not.toHaveBeenCalled();
    expect(stored.now().inventory_quantity).toBe(5);
    expect(adminActivity.append).not.toHaveBeenCalled();
  });

  it('a version 1ms older than the stored updatedAt is 409 and changes nothing (#4369 pins)', async () => {
    const { stored, save } = serviceFor();
    const older = new Date(new Date(LOADED).getTime() - 1).toISOString();

    const error = await save({
      inventory_quantity: 9,
      expected_updated_at: older,
    }).then(
      () => 'landed',
      (reason: unknown) => reason,
    );

    expect(error).toBeInstanceOf(ConflictException);
    expect(stored.now().inventory_quantity).toBe(5);
    expect(stored.model.findOneAndUpdate).toHaveBeenCalledWith(
      { _id: PRODUCT_ID, updatedAt: new Date(older) },
      expect.anything(),
      { returnDocument: 'after' },
    );
  });
});

describe('CatalogService.updateProduct, held stock on variant save (#4369 D1)', () => {
  const teeLStock = {
    sku: 'TEE-L',
    price_amount: 100,
    currency: 'THB',
    inventory_quantity: 8,
  } as const;

  function heldBody(error: unknown) {
    expect(error).toBeInstanceOf(ConflictException);
    const body = (error as ConflictException).getResponse();
    if (typeof body === 'string') {
      expect(body).toBe(ADMIN_V2_CATALOG_VARIANT_HELD_MESSAGE);
      return;
    }
    expect(body).toEqual(
      expect.objectContaining({
        message: ADMIN_V2_CATALOG_VARIANT_HELD_MESSAGE,
      }),
    );
    expect((body as { code?: unknown }).code).toBeUndefined();
  }

  it('a save that sends variants keeps each stored size held stock and every field not sent', async () => {
    const { stored, adminActivity, save } = serviceFor();

    const saved = await save({ variants: [{ ...teeLStock }] });
    const teeL = saved.variants.find((variant) => variant.sku === 'TEE-L');

    expect(teeL).toEqual({
      sku: 'TEE-L',
      title: 'Large',
      attributes: { size: 'L' },
      price_amount: 100,
      currency: 'THB',
      inventory_quantity: 8,
      reserved_quantity: 1,
      active: false,
      image_url: 'https://cdn.example/tee-l.png',
    });
    expect(stored.model.findOneAndUpdate).toHaveBeenCalledWith(
      { _id: PRODUCT_ID },
      {
        $set: {
          updated_by: 'ops@gogocash.co',
          variants: [
            {
              sku: 'TEE-L',
              title: 'Large',
              attributes: { size: 'L' },
              price_amount: 100,
              currency: 'THB',
              inventory_quantity: 8,
              reserved_quantity: 1,
              active: false,
              image_url: 'https://cdn.example/tee-l.png',
            },
          ],
        },
      },
      { returnDocument: 'after' },
    );
    expect(adminActivity.append).toHaveBeenCalledTimes(1);
  });

  it('a save that drops TEE-L (reserved 1) answers 409 and changes nothing', async () => {
    const { stored, adminActivity, save } = serviceFor();
    const before = stored.now();

    const error = await save({
      inventory_quantity: 9,
      variants: [
        {
          sku: 'TEE-S',
          price_amount: 90,
          currency: 'THB',
          inventory_quantity: 2,
        },
      ],
    }).then(
      () => 'landed',
      (reason: unknown) => reason,
    );

    heldBody(error);
    expect(stored.now()).toEqual(before);
    expect(stored.model.findOneAndUpdate).not.toHaveBeenCalled();
    expect(adminActivity.append).not.toHaveBeenCalled();
  });

  it('a save that drops TEE-S (reserved 0) keeps TEE-L held stock', async () => {
    const { stored, save } = serviceFor();

    await save({ variants: [{ ...teeLStock }] });

    expect(stored.now().variants).toHaveLength(1);
    expect(stored.now().variants[0]).toMatchObject({
      sku: 'TEE-L',
      reserved_quantity: 1,
      inventory_quantity: 8,
    });
  });

  it('a new size lands with reserved 0; a sent title and active replace the stored ones', async () => {
    const { save } = serviceFor();

    const saved = await save({
      variants: [
        { ...teeLStock, title: 'Large updated' },
        {
          sku: 'TEE-M',
          title: 'Medium',
          price_amount: 95,
          currency: 'THB',
          inventory_quantity: 3,
          active: false,
        },
      ],
    });
    const bySku = Object.fromEntries(
      saved.variants.map((variant) => [variant.sku, variant]),
    );

    expect(bySku['TEE-L']).toMatchObject({
      title: 'Large updated',
      reserved_quantity: 1,
      active: false,
    });
    expect(bySku['TEE-M']).toMatchObject({
      title: 'Medium',
      reserved_quantity: 0,
      active: false,
      inventory_quantity: 3,
    });
  });
});
